import { callStart, callEnd, parseCompletion } from "./model-protocol.js";
import { workspaceTools } from "./workspace-tools.js";
import { defaults, defaultModelName } from "./workbench.js";

const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
const decoder = new TextDecoder();

// One instance owns one Rust run. The browser supplies the clock, model and
// four in-memory tools. No WASI filesystem, socket or process imports exist.
export async function runHarness(
  module,
  request,
  {
    generate,
    execute,
    onEvent,
    signal,
    modelType,
    model = defaultModelName,
    max_turns = defaults.max_turns,
  },
) {
  const history = request.messages.slice(1, -1);
  let input = encode({
    model,
    max_turns,
    system: request.messages[0].content,
    prompt: request.messages.at(-1).content,
    tools: workspaceTools,
  });
  let pending;
  let tool;
  let outcome;
  let callId = 0;
  const wasm = await WebAssembly.instantiate(module, {
    browser: {
      now_ms: Date.now,
      input_length: () => input.length,
      copy_input: (ptr, len) => new Uint8Array(wasm.exports.memory.buffer, ptr, len).set(input),
      notify(kind, ptr, len) {
        const data = JSON.parse(
          decoder.decode(new Uint8Array(wasm.exports.memory.buffer, ptr, len)),
        );
        if (kind === 0) pending = data;
        else if (kind === 2) outcome = data;
        else if (kind === 3) onEvent?.(data);
        else if (kind === 1) tool = data;
        else throw new Error("Unknown harness callback.");
      },
    },
  });
  signal.throwIfAborted();
  wasm.exports.start();
  while (true) {
    signal.throwIfAborted();
    wasm.exports.step();
    if (outcome) {
      if (outcome.error) throw new Error(outcome.error);
      return outcome.answer;
    }
    if (tool) {
      try {
        input = encode({ output: await execute(tool) });
      } catch (error) {
        input = encode({ error: error.message });
      }
      signal.throwIfAborted();
      tool = undefined;
      wasm.exports.supply_reply();
      continue;
    }
    if (!pending) throw new Error("Harness suspended without a model request.");
    const { model: requestedModel, system, messages, tools } = pending;
    pending = undefined;
    const formatted = messages.map(({ role, content, calls }) => {
      if (!calls?.length) return { role, content };
      if (modelType === "lfm3") {
        return {
          role,
          content,
          tool_calls: calls.map((fn) => ({ type: "function", function: fn })),
        };
      }
      return { role, content: callStart + JSON.stringify(calls) + callEnd + content };
    });
    const raw = await generate({
      ...request,
      model: requestedModel,
      messages: [{ role: "system", content: system }, ...history, ...formatted],
      tools,
    });
    signal.throwIfAborted();
    const reply = parseCompletion(raw, modelType);
    for (const call of reply.calls) call.id = String(++callId);
    input = encode(reply);
    wasm.exports.supply_reply();
  }
}
