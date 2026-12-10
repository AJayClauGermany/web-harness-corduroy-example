import { callStart, callEnd, parseCompletion } from "./model-protocol.js";
import { workspaceTools } from "./workspace-tools.js";

const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
const decoder = new TextDecoder();

// One instance owns one Rust run. The browser supplies the clock, model and
// four in-memory tools. No WASI filesystem, socket or process imports exist.
export async function runHarness(module, request, { generate, execute, onEvent, signal }) {
  const history = request.messages.slice(1, -1);
  let input = encode({
    system: request.messages[0].content,
    prompt: request.messages.at(-1).content,
    tools: workspaceTools,
  });
  let pending;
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
        else if (kind === 1) {
          signal.throwIfAborted();
          try {
            input = encode({ output: execute(data) });
          } catch (error) {
            input = encode({ error: error.message });
          }
        } else throw new Error("Unknown harness callback.");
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
    if (!pending) throw new Error("Harness suspended without a model request.");
    const { system, messages, tools } = pending;
    pending = undefined;
    const formatted = messages.map(({ role, content, calls }) => ({
      role,
      content: calls?.length ? callStart + JSON.stringify(calls) + callEnd + content : content,
    }));
    const raw = await generate({
      ...request,
      messages: [{ role: "system", content: system }, ...history, ...formatted],
      tools,
    });
    signal.throwIfAborted();
    const reply = parseCompletion(raw);
    for (const call of reply.calls) call.id = String(++callId);
    input = encode(reply);
    wasm.exports.supply_reply();
  }
}
