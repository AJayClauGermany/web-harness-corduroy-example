import init, { Agent } from "./corduroy/corduroy_web.js";
import { callStart, callEnd, parseCompletion } from "./model-protocol.js";
import { toolsFor } from "./workspace-tools.js";
import { withoutOldReasoning } from "./hosted-model.js";
import { contextLimits } from "./workbench.js";
import { WORKBENCH } from "./session-journal.js";

// Corduroy's own build for a web page (corduroy-web, built by scripts/corduroy-web.sh): the
// core and the loop, bound as `Agent`. The workbench hands it what a browser has (the model
// in its worker, the workspace's tools, the clock, the journal file) and reads back events.
export { Agent };

/** The extension the workspace's tools are of: each call waits for `workspace/<call id>`. */
export const WORKSPACE = "workspace";

export { WORKBENCH };

let started;

/** Load Corduroy's WebAssembly once: `wasm` is its bytes, a URL or a response. */
export function startCorduroy(wasm) {
  started ??= init({ module_or_path: wasm }).catch((error) => {
    started = undefined;
    throw error;
  });
  return started;
}

/**
 * The workspace's four tools as an extension's, each done by `execute(call)` as an errand:
 * one call at a time, in the order the model asked. Corduroy holds each result to its budget
 * and records a refusal as a failed call. `shell` is the session's (`linux`, or Just Bash),
 * and `masked` lists the secrets it holds stand-ins for.
 */
export function workspaceExtension(execute, { shell, masked, resultTokens = 1024 } = {}) {
  return {
    tools: toolsFor(shell, masked).map(({ name, description, parameters }) => ({
      name,
      description,
      inputSchema: parameters,
      readOnly: name === "read",
      // Reading twice is reading once: after the agent is opened again over its events, a
      // read still waiting is made again; any other call fails, and the model is told.
      replaySafe: name === "read",
      resultTokens,
      keep: "head",
      errand: true,
      run: async (input) => reported(await execute({ name, arguments: input })),
    })),
  };
}

/**
 * What a workspace tool returned, as the agent takes it. A shell command's exit status is
 * what its work came to, not whether the call failed: `grep` finding nothing exits 1. So
 * the call succeeds, its text is the command's JSON as before, and the exit status is
 * recorded beside it as `returned` (a prototype of the harness's, X42), where a reader
 * finds it without parsing the text.
 */
export function reported(result) {
  if (result === null || typeof result !== "object" || !("exitCode" in result)) return result;
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    returned: { code: result.exitCode },
  };
}

/**
 * The agent's budgets from the agent file's settings: `max_turns`, and where they are set,
 * `max_seconds` (kept between model requests by the web page's clock) and `max_output_tokens`.
 */
export function agentOptions({ max_turns, max_seconds, max_output_tokens }) {
  const most = 2 ** 32 - 1;
  const whole = (name, value) => {
    if (!Number.isInteger(value) || value < 0 || value > most)
      throw new Error(`${name} must be a whole number from 0 to ${most}.`);
    return value;
  };
  if (max_seconds !== undefined && !(Number.isFinite(max_seconds) && max_seconds >= 0))
    throw new Error("max_seconds must be a number of seconds, 0 or more.");
  return {
    maxTurns: whole("max_turns", max_turns),
    ...(max_seconds !== undefined && { maxSeconds: max_seconds }),
    ...(max_output_tokens !== undefined && {
      maxOutputTokens: whole("max_output_tokens", max_output_tokens),
    }),
  };
}

/**
 * The workbench's agent: Corduroy over `events` (none for a new one), committing to `store`,
 * with the browser's model as its provider, the workbench's prompt and the workspace's tools.
 * `turn()` gives what the turn under way asks (see `workbenchProvider`) and its `system`.
 */
export function workbenchAgent({ options, turn, execute, events, store, tools }) {
  const agent = new Agent({ ...options, provider: workbenchProvider(turn), events, store });
  agent.extension(WORKBENCH, { prompt: () => turn()?.system });
  agent.extension(WORKSPACE, workspaceExtension(execute, tools));
  return agent;
}

/** The messages since the `turns`th last person's message: what the small model is shown. */
export function recent(messages, turns = contextLimits.turns) {
  let start = messages.length;
  for (let seen = 0; start > 0 && seen < turns;) if (messages[--start].role === "user") seen++;
  return messages.slice(start);
}

/** A message in the chat-completions shape, in the form the selected model's template takes. */
function formatted(message, modelType) {
  if (message.role === "tool") return { role: "tool", content: message.content };
  const calls = (message.tool_calls ?? []).map(({ function: fn }) => ({
    name: fn.name,
    arguments: JSON.parse(fn.arguments || "{}"),
  }));
  const content = message.content ?? "";
  if (!calls.length) return { role: message.role, content };
  if (modelType === "lfm3")
    return {
      role: message.role,
      content,
      tool_calls: calls.map((fn) => ({ type: "function", function: fn })),
    };
  return { role: message.role, content: callStart + JSON.stringify(calls) + callEnd + content };
}

/** The model's text, read back as a reply in the chat-completions shape. */
function reply(result, modelType) {
  const text = typeof result === "string" ? result : result.text;
  const { text: content, calls } = parseCompletion(text, modelType);
  const message = { role: "assistant", content };
  if (calls.length)
    message.tool_calls = calls.map(({ name, arguments: input }) => ({
      type: "function",
      function: { name, arguments: JSON.stringify(input) },
    }));
  const tokens = result?.outputTokens;
  return {
    choices: [{ message, finish_reason: calls.length ? "tool_calls" : "stop" }],
    ...(Number.isSafeInteger(tokens) && { usage: { completion_tokens: tokens } }),
  };
}

const noUsage = "The provider must report output token usage for max_output_tokens.";

/**
 * The browser's model as Corduroy's provider. `turn()` gives what the turn under way asks of
 * it: `generate(request, signal, live)`, the `modelType`, the `settings` of the request
 * (temperature, budgets, planning prompt), the stop `signal`, the run's `deadline` (from
 * `performance.now()`) and whether each reply must say what it cost (`usage`).
 * A model behind an API has `ask(request, signal, live)` in place of `generate`: it is given
 * Corduroy's request as it is, the whole conversation with it, and gives the reply back in
 * the same chat-completions shape.
 * `live.piece(text)` shows text as it is written, and `live.retry(error)` says the request
 * is made again: Corduroy records it and voids what was shown.
 */
export function workbenchProvider(turn) {
  return {
    async complete(request, onPiece, onRetry) {
      const { ask, generate, modelType, settings, signal, deadline = Infinity, usage } = turn();
      const live = {
        piece: (text, type = "text") => onPiece?.({ type, text }),
        retry: (error) => onRetry?.(error),
      };
      if (ask) {
        const whole = { ...request, messages: withoutOldReasoning(request.messages) };
        const said = await beforeDeadline((stop) => ask(whole, stop, live), signal, deadline);
        if (usage && !Number.isSafeInteger(said.usage?.completion_tokens)) throw new Error(noUsage);
        return said;
      }
      const [first, ...rest] = request.messages;
      const system = first?.role === "system" ? [first] : [];
      const conversation = first?.role === "system" ? rest : request.messages;
      const asked = {
        ...settings,
        model: request.model,
        messages: [...system, ...recent(conversation).map((m) => formatted(m, modelType))],
        tools: (request.tools ?? []).map((tool) => tool.function),
      };
      const result = await beforeDeadline(
        (modelSignal) => generate(asked, modelSignal, live),
        signal,
        deadline,
      );
      if (usage && !Number.isSafeInteger(result?.outputTokens)) throw new Error(noUsage);
      return reply(result, modelType);
    },
  };
}

/**
 * Run `prompt` in the agent's main session, stopping it when `signal` aborts: the answer, or
 * an error that says why there is none.
 */
export async function runTurn(agent, prompt, signal, limits = {}) {
  const stop = () => {
    try {
      agent.stop();
    } catch {
      // No run to stop yet: the abort is seen below.
    }
  };
  signal.throwIfAborted();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const outcome = await agent.run(prompt).catch((error) => {
      signal.throwIfAborted();
      throw error;
    });
    signal.throwIfAborted();
    return answerOf(outcome, limits);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** The answer of a run's outcome, or an error that says why it has none. */
export function answerOf(outcome, { max_turns, max_output_tokens } = {}) {
  switch (outcome.status) {
    case "finished":
    case "cut-off":
      return outcome.answer;
    case "turn-limit":
      throw new Error(
        `Turn limit reached (${max_turns}). Change Max model turns per run in Configuration.`,
      );
    case "time-limit":
      throw new Error("Run time limit reached.");
    case "output-limit":
      throw new Error(`Run output limit reached (${max_output_tokens} tokens).`);
    case "failed":
      throw new Error(outcome.reason);
    case "stopped":
      throw new DOMException("Generation stopped.", "AbortError");
    default:
      throw new Error(`The run ended as ${outcome.status}: ${outcome.text ?? ""}`.trim());
  }
}

// The harness checks the time limit before each request; the web page has the timer that
// also cuts a model request still pending at the deadline.
async function beforeDeadline(generate, signal, deadline) {
  if (deadline === Infinity) return generate(signal);
  const timeout = new AbortController();
  let timer;
  const check = () => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) timeout.abort(new Error("Run time limit reached."));
    else timer = setTimeout(check, Math.min(Math.ceil(remaining), 2147483647));
  };
  check();
  try {
    const modelSignal = AbortSignal.any([signal, timeout.signal]);
    modelSignal.throwIfAborted();
    const result = await generate(modelSignal);
    modelSignal.throwIfAborted();
    if (performance.now() >= deadline) throw new Error("Run time limit reached.");
    return result;
  } finally {
    clearTimeout(timer);
  }
}
