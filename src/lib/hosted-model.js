// A model behind an API in the chat-completions shape, reached with the page's own fetch:
// OpenRouter, or any endpoint that lets a web page call it.

const retries = 3;
const retryable = (status) => status === 408 || status === 429 || status >= 500;

/** The endpoint `base_url` names: whole, or without its last part, as the native harness reads it. */
export function endpoint(baseUrl) {
  const base = baseUrl.replace(/\/+$/, "");
  return base.endsWith("/chat/completions") ? base : base + "/chat/completions";
}

/**
 * Ask a hosted model, and again where it was busy or the connection broke: `body` is the
 * request, `key()` gives its key. `live.piece(text, type)` shows the answer as it comes, and
 * `live.retry(error)` says the request is made again, which voids what was shown. The reply
 * is in the chat-completions shape, whole.
 */
export async function askHosted({
  url,
  key,
  headers,
  body,
  signal,
  live,
  fetch = globalThis.fetch,
  pause = wait,
}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await once({ url, key, headers, body, signal, live, fetch });
    } catch (error) {
      signal.throwIfAborted();
      if (!error.again || attempt === retries) throw error;
      live.retry(error);
      await pause(error.after ?? 1000 * 2 ** (attempt + 1), signal);
    }
  }
}

async function once({ url, key, headers, body, signal, live, fetch }) {
  const secret = key();
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret && { authorization: "Bearer " + secret }),
        ...headers,
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (cause) {
    signal.throwIfAborted();
    const why = `Could not reach ${new URL(url).host}. It may be down, or not let a web page call it.`;
    throw Object.assign(new Error(why, { cause }), { again: true });
  }
  if (!response.ok) {
    // What is said of a refusal is recorded, so a key that is repeated in it is taken out.
    const all = await response.text();
    const said = secret ? all.replaceAll(secret, "[key]") : all;
    throw refused(response.status, parsed(said)?.error, said, response.headers.get("retry-after"));
  }
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    const reply = parsed(await response.text());
    if (reply?.error) throw refused(reply.error.code, reply.error);
    if (!reply?.choices?.[0]?.message) throw new Error("The model's reply holds no message.");
    return reply;
  }
  return streamed(response.body, live);
}

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** What an API that refused said, with what the person can do about it. */
function refused(status, error, said = "", after = null) {
  // A gateway puts the reason of the provider behind it in `metadata.raw`.
  const raw = error?.metadata?.raw;
  const detail = [error?.message, typeof raw === "string" && raw !== error?.message && raw]
    .filter(Boolean)
    .join(" · ");
  const advice = {
    401: "The API key was refused. Connect again under Credentials.",
    402: "The account has too little credit for this request.",
    429: "The model is rate limited.",
  }[status];
  const text = [advice, detail || said.slice(0, 300)].filter(Boolean).join(" ");
  const seconds = Number(after);
  return Object.assign(new Error(`${text || "The API refused the request."} (${status})`), {
    status,
    // A wait of more than a minute is the person's to decide on.
    again: retryable(status) && !(seconds > 60),
    after: after !== null && seconds >= 0 ? seconds * 1000 : undefined,
  });
}

/** The reply a stream of server-sent events adds up to. */
export async function streamed(stream, live) {
  const reply = { choices: [{ message: { role: "assistant", content: "" } }] };
  const [choice] = reply.choices;
  const { message } = choice;
  const calls = [];
  const take = (chunk) => {
    if (chunk.error) throw Object.assign(refused(chunk.error.code, chunk.error), { again: true });
    if (chunk.usage) reply.usage = chunk.usage;
    if (chunk.model) reply.model = chunk.model;
    if (chunk.provider) reply.provider = chunk.provider;
    const [{ delta = {}, finish_reason } = {}] = chunk.choices ?? [];
    if (finish_reason) choice.finish_reason = finish_reason;
    const thought = delta.reasoning ?? delta.reasoning_content;
    if (thought) {
      message.reasoning = (message.reasoning ?? "") + thought;
      live.piece(thought, "thinking");
    }
    for (const block of delta.reasoning_details ?? [])
      addBlock((message.reasoning_details ??= []), block);
    if (delta.content) {
      message.content += delta.content;
      live.piece(delta.content, "text");
    }
    for (const part of delta.tool_calls ?? []) {
      const call = (calls[part.index ?? calls.length] ??= {
        type: "function",
        function: { name: "", arguments: "" },
      });
      if (part.id) call.id = part.id;
      call.function.name += part.function?.name ?? "";
      call.function.arguments += part.function?.arguments ?? "";
    }
  };
  let rest = "";
  let done = false;
  const lines = (text) => {
    const all = (rest + text).split(/\r?\n/);
    rest = all.pop();
    for (const line of all) {
      // Lines that begin with a colon only keep the connection open.
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") done = true;
      else if (data) take(JSON.parse(data));
    }
  };
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  try {
    for (let read; !(read = await reader.read()).done;) lines(read.value);
    lines("\n");
  } finally {
    reader.cancel().catch(() => {});
  }
  // A connection that closed early looks like an answer that ended: only an end says which.
  if (!done && !choice.finish_reason)
    throw Object.assign(new Error("The model's answer broke off."), { again: true });
  const made = calls.filter(Boolean);
  if (made.length) message.tool_calls = made;
  return reply;
}

// Pieces of one block of reasoning come one after another, and are sent back as one block.
function addBlock(blocks, piece) {
  const last = blocks.at(-1);
  if (
    last &&
    last.type === piece.type &&
    last.index === piece.index &&
    !(last.id && piece.id && last.id !== piece.id)
  ) {
    for (const [name, value] of Object.entries(piece)) {
      if (["text", "summary", "data"].includes(name) && typeof last[name] === "string")
        last[name] += value ?? "";
      else if (value !== null && value !== undefined) last[name] = value;
    }
  } else blocks.push({ ...piece });
}

/**
 * `messages` with reasoning kept only in the run under way. A model needs its own back while
 * it works through its tool calls; that of earlier runs, perhaps another model's, is only
 * more to read.
 */
export function withoutOldReasoning(messages) {
  const from = messages.findLastIndex((message) => message.role === "user");
  return messages.map((message, index) => {
    if (index > from || message.role !== "assistant") return message;
    const { reasoning_content: _, reasoning_details: __, ...rest } = message;
    return rest;
  });
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}
