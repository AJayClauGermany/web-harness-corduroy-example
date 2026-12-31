import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { defaultModelName, readAgentFile, setAgentScalar } from "../src/lib/agent-file.js";
import { agentOptions, runTurn, startCorduroy, workbenchAgent } from "../src/lib/harness.js";
import { askHosted, endpoint, streamed, withoutOldReasoning } from "../src/lib/hosted-model.js";
import { Keys } from "../src/lib/keys.js";
import { agentModels, gateways, kilo, openRouter, price, usable } from "../src/lib/gateways.js";
import { finishSignIn, signInUrl } from "../src/lib/openrouter.js";
import { defaults } from "../src/lib/workbench.js";

await startCorduroy(
  await readFile(new URL("../src/lib/corduroy/corduroy_web_bg.wasm", import.meta.url)),
);

const data = (...chunks) =>
  chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join("");
const delta = (value, finish_reason) => ({ choices: [{ delta: value, finish_reason }] });
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
/** `text` in pieces of `size` bytes, which fall anywhere in a line or a character. */
const inPieces = (text, size = 7) => {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let at = 0; at < bytes.length; at += size)
        controller.enqueue(bytes.slice(at, at + size));
      controller.close();
    },
  });
};
const heard = () => {
  const pieces = [];
  const retries = [];
  return {
    pieces,
    retries,
    piece: (text, type) => pieces.push([type, text]),
    retry: (error) => retries.push(error.message),
  };
};
const memory = () => {
  const kept = new Map();
  return {
    kept,
    getItem: (name) => kept.get(name) ?? null,
    setItem: (name, value) => kept.set(name, String(value)),
    removeItem: (name) => kept.delete(name),
  };
};

test("a stream adds up to one reply, wherever it is cut", async () => {
  const live = heard();
  const reply = await streamed(
    inPieces(
      ": waiting\n\n" +
        data(
          delta({
            reasoning: "Hm",
            reasoning_details: [{ type: "reasoning.text", index: 0, text: "Hm" }],
          }),
          delta({
            reasoning_details: [{ type: "reasoning.text", index: 0, text: "m", signature: "s" }],
          }),
          delta({ content: "Héllo" }),
          delta({
            tool_calls: [{ index: 0, id: "a", function: { name: "bash", arguments: '{"com' } }],
          }),
          delta({
            tool_calls: [{ index: 1, id: "b", function: { name: "read", arguments: "{}" } }],
          }),
          delta({ tool_calls: [{ index: 0, function: { arguments: 'mand":"ls"}' } }] }),
          delta({}, "tool_calls"),
          { choices: [], usage: { completion_tokens: 9, cost: 0.001 } },
        ) +
        "data: [DONE]\n\n",
    ),
    live,
  );
  const [{ message, finish_reason }] = reply.choices;
  assert.equal(finish_reason, "tool_calls");
  assert.equal(message.content, "Héllo");
  assert.deepEqual(message.reasoning_details, [
    { type: "reasoning.text", index: 0, text: "Hmm", signature: "s" },
  ]);
  assert.deepEqual(
    message.tool_calls.map((call) => [call.id, call.function.name, call.function.arguments]),
    [
      ["a", "bash", '{"command":"ls"}'],
      ["b", "read", "{}"],
    ],
  );
  assert.equal(reply.usage.cost, 0.001);
  assert.deepEqual(live.pieces, [
    ["thinking", "Hm"],
    ["text", "Héllo"],
  ]);
});

test("a stream that ends without an end is asked again, not taken for an answer", async () => {
  await assert.rejects(streamed(inPieces(data(delta({ content: "Half" }))), heard()), {
    message: "The model's answer broke off.",
    again: true,
  });
});

test("a busy model is asked again and told of; a refusal is not", async () => {
  const live = heard();
  const waits = [];
  const answers = [
    json({ error: { message: "slow down" } }, 429, { "retry-after": "3" }),
    json({ error: { message: "Provider returned error", metadata: { raw: "overloaded" } } }, 503),
    json({ choices: [{ message: { content: "ok" } }] }),
  ];
  const asked = [];
  const ask = (more) =>
    askHosted({
      url: endpoint("https://api.test/v1/"),
      key: () => "k",
      body: { model: "m" },
      signal: new AbortController().signal,
      live,
      pause: async (ms) => waits.push(ms),
      fetch: async (url, { headers }) => {
        asked.push([url, headers.authorization]);
        return answers.shift();
      },
      ...more,
    });
  assert.equal((await ask()).choices[0].message.content, "ok");
  assert.deepEqual(asked[0], ["https://api.test/v1/chat/completions", "Bearer k"]);
  assert.deepEqual(waits, [3000, 4000]);
  assert.match(live.retries[0], /rate limited.*slow down \(429\)/);
  assert.match(live.retries[1], /overloaded \(503\)/);

  let times = 0;
  const refuse = (status, headers) => async () => {
    times++;
    return json({ error: { message: "no" } }, status, headers);
  };
  await assert.rejects(ask({ fetch: refuse(401) }), /API key was refused.*\(401\)/);
  await assert.rejects(ask({ fetch: refuse(402) }), /too little credit/);
  // Nor is one that says to come back in an hour.
  await assert.rejects(ask({ fetch: refuse(429, { "retry-after": "3600" }) }), /\(429\)/);
  assert.equal(times, 3);
});

test("stopping a request ends the wait before the next one", async () => {
  const controller = new AbortController();
  const asking = askHosted({
    url: "https://api.test/v1/chat/completions",
    key: () => "",
    body: {},
    signal: controller.signal,
    live: { piece() {}, retry: () => setTimeout(() => controller.abort()) },
    fetch: async () => json({}, 500),
  });
  await assert.rejects(asking, { name: "AbortError" });
});

test("reasoning goes back within a run and not after it", () => {
  const thought = { role: "assistant", content: "", reasoning_details: [{ text: "t" }] };
  const user = { role: "user", content: "go" };
  assert.deepEqual(withoutOldReasoning([user, thought, user, thought]), [
    user,
    { role: "assistant", content: "" },
    user,
    thought,
  ]);
});

test("a hosted model is sent Corduroy's request with its calls answered by id", async () => {
  const requests = [];
  const replies = [
    {
      content: "",
      tool_calls: [
        {
          id: "c9",
          type: "function",
          function: { name: "bash", arguments: '{"command":"false"}' },
        },
      ],
      reasoning_details: [{ type: "reasoning.encrypted", data: "x" }],
    },
    { content: "It failed." },
  ];
  const controller = new AbortController();
  const agent = workbenchAgent({
    options: { ...agentOptions(defaults), model: "maker/model" },
    turn: () => ({
      system: "Be brief.",
      signal: controller.signal,
      ask: async (request) => {
        requests.push(request);
        return { choices: [{ message: replies.shift() }], usage: { completion_tokens: 3 } };
      },
    }),
    execute: async () => ({ exitCode: 1, stdout: "", stderr: "" }),
    store: { commit() {} },
    tools: { shell: "Alpine Linux", resultTokens: 8192 },
  });
  assert.equal(await runTurn(agent, "Try", controller.signal, defaults), "It failed.");
  assert.equal(requests[0].model, "maker/model");
  assert.equal(requests[0].messages[0].role, "system");
  const [call, result] = requests[1].messages.slice(-2);
  assert.deepEqual(call.reasoning_details, [{ type: "reasoning.encrypted", data: "x" }]);
  assert.equal(result.tool_call_id, "c9");
  const recorded = agent.events().find((event) => event.topic === "tool/result").payload;
  assert.equal(recorded.returned.code, 1, "the command's exit status is in the journal");
});

test("the agent file takes a hosted provider, and never a key", async () => {
  const initial = await readFile(new URL("../src/lib/corduroy.toml", import.meta.url), "utf8");
  const read = (text) => readAgentFile(text, defaultModelName);
  assert.equal(read(initial).hosted, undefined);
  const hosted = initial
    .replace('provider = "main"', 'provider = "openrouter"')
    .replace('model = "LFM2.5-350M"', 'model = "maker/model"');
  const { baseUrl, secret } = read(hosted).hosted;
  assert.deepEqual([baseUrl, secret], ["https://openrouter.ai/api/v1", "openrouter"]);
  const address = (to) => hosted.replace("https://openrouter.ai/api/v1", to);
  read(address("http://localhost:11434/v1"));
  assert.throws(() => read(address("http://example.org/v1")), /must use HTTPS/);
  assert.throws(
    () => read(hosted.replace(/^\[secrets.openrouter\].*$/m, '$&\nvalue = "sk"')),
    /secrets.openrouter.value is unsupported/,
  );
  assert.throws(
    () => read(initial.replace("bash git python3", "bash; reboot")),
    /packages must be/,
  );
});

test("a key is handed out for its own host alone, and is forgotten when asked", () => {
  const tab = memory();
  const browser = memory();
  const keys = new Keys({ tab, browser });
  keys.set("openrouter", "sk-first", "openrouter.ai", true);
  assert.equal(tab.kept.size, 0);
  const agent = workbenchAgent({
    options: agentOptions(defaults),
    turn: () => undefined,
    execute() {},
    store: { commit() {} },
  });
  keys.register(agent, "openrouter");
  assert.equal(
    agent.secretFor("openrouter", "https://openrouter.ai/api/v1/chat/completions"),
    "sk-first",
  );
  assert.throws(() => agent.secretFor("openrouter", "https://elsewhere.test/v1"));
  assert.throws(() => agent.secretFor("openrouter", "http://openrouter.ai/api/v1"));
  // One kept for the tab takes the remembered one's place.
  keys.set("openrouter", "sk-second", "openrouter.ai");
  assert.deepEqual([browser.kept.size, keys.entry("openrouter").value], [0, "sk-second"]);
  keys.remove("openrouter");
  assert.equal(keys.entry("openrouter"), undefined);
  assert.ok(!JSON.stringify(agent.events()).includes("sk-"));
});

test("signing in proves the return is this page's own", async () => {
  const storage = memory();
  const sent = new URL(await signInUrl("https://me.test/lab/?x=1#y", storage, { remember: true }));
  const asked = Object.fromEntries(sent.searchParams);
  assert.equal(asked.callback_url, "https://me.test/lab/");
  const back = (state) => `https://me.test/lab/?code=c&state=${state}`;
  const kept = new Map(storage.kept);
  const exchange = async (_, { body }) => {
    const { code_verifier } = JSON.parse(body);
    const proof = createHash("sha256").update(code_verifier).digest("base64url");
    return proof === asked.code_challenge ? json({ key: "sk" }) : json({}, 403);
  };
  assert.equal(await finishSignIn("https://me.test/lab/", storage, exchange), undefined);
  await assert.rejects(finishSignIn(back("other"), storage, exchange), /not started here/);
  // A return is taken once: the proof is gone after it.
  assert.equal(await finishSignIn(back(asked.state), storage, exchange), undefined);
  for (const [name, value] of kept) storage.setItem(name, value);
  assert.deepEqual(await finishSignIn(back(asked.state), storage, exchange), {
    key: "sk",
    remember: true,
  });
});

test("the catalogue is cut to models that can be an agent, with their prices", () => {
  const model = (id, more) => ({
    id,
    supported_parameters: ["tools"],
    architecture: { output_modalities: ["text"] },
    pricing: { prompt: "0.00000006", completion: "0.0000002" },
    ...more,
  });
  const models = agentModels([
    model("a/one", { created: 1 }),
    model("a/two", { created: 2, pricing: { prompt: "0", completion: "0" } }),
    model("a/plain", { supported_parameters: [] }),
    model("a/picture", { architecture: { output_modalities: ["image"] } }),
    model("a/one:batch"),
  ]);
  assert.deepEqual(
    models.map((item) => [item.id, price(item)]),
    [
      ["a/two", "Free"],
      ["a/one", "$0.06 in · $0.2 out per M"],
    ],
  );
  assert.equal(price({ prompt: -1e6, completion: -1e6 }), "Price varies");
});

test("a gateway with free models offers them without a key, and all of them with one", () => {
  const model = (id, isFree, output) => ({
    id,
    isFree,
    supported_parameters: ["tools"],
    architecture: { output_modalities: ["text"] },
    pricing: { prompt: "0", completion: "0" },
    top_provider: { max_completion_tokens: output },
  });
  // One that costs nothing may still ask for an account, and a limit of 0 is none said.
  const models = agentModels([model("a/open", true, 9), model("a/account", false, 0)]);
  assert.deepEqual(
    models.map((item) => item.output),
    [9, undefined],
  );
  const ids = (gateway, hasKey) => usable(models, gateway, hasKey).map((item) => item.id);
  assert.deepEqual(ids(kilo, false), ["a/open"]);
  assert.deepEqual(ids(kilo, true), ["a/open", "a/account"]);
  assert.deepEqual(ids(openRouter, false), ["a/open", "a/account"]);
});

test("the initial agent file has an entry for every gateway, as the start screen uses it", async () => {
  const initial = await readFile(new URL("../src/lib/corduroy.toml", import.meta.url), "utf8");
  for (const { provider, secret, api, host, freeWithoutKey } of gateways) {
    assert.equal(new URL(api).hostname, host);
    let text = setAgentScalar(initial, ["provider"], provider);
    text = setAgentScalar(text, ["model"], "maker/model");
    const { hosted, secrets } = readAgentFile(text, defaultModelName);
    assert.equal(hosted.baseUrl, api);
    assert.equal(hosted.secret, freeWithoutKey ? undefined : secret);
    assert.ok(secrets.includes(secret));
    // A key is named and left out again in place, beside its comment.
    const named = setAgentScalar(text, ["providers", provider, "secret"], secret);
    assert.equal(readAgentFile(named, defaultModelName).hosted.secret, secret);
    assert.equal(named.split("\n").length, text.split("\n").length);
  }
});

test("an address may be whole, as the native harness takes it", () => {
  const whole = "https://api.test/v1beta/openai/chat/completions";
  assert.equal(endpoint(whole), whole);
});
