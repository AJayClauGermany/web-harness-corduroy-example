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
    onCommit,
    signal,
    modelType,
    model = defaultModelName,
    max_turns = defaults.max_turns,
    max_seconds,
    max_output_tokens,
  },
) {
  const deadline = max_seconds === undefined ? Infinity : performance.now() + max_seconds * 1000;
  const history = request.messages.slice(1, -1);
  let input = encode({
    model,
    max_turns,
    // The harness keeps both budgets between model requests and records why a run ended.
    max_seconds,
    max_output_tokens,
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
        else if (kind === 3) {
          onCommit?.(data);
          // Preserve the workspace tool callback for existing embedders.
          if (onEvent) {
            for (const { topic, payload } of data)
              if (topic.startsWith("tool/")) onEvent({ topic, payload });
          }
        } else if (kind === 1) tool = data;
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
    const modelRequest = {
      ...request,
      model: requestedModel,
      messages: [{ role: "system", content: system }, ...history, ...formatted],
      tools,
    };
    // The harness checks the time limit before each request; the browser has the timer
    // that also interrupts a pending provider call at the deadline.
    const result = await generateBeforeDeadline(generate, modelRequest, signal, deadline);
    signal.throwIfAborted();
    if (max_output_tokens !== undefined) {
      if (!Number.isSafeInteger(result.outputTokens) || result.outputTokens < 0)
        throw new Error("The provider must report output token usage for max_output_tokens.");
    }
    const reply = parseCompletion(typeof result === "string" ? result : result.text, modelType);
    for (const call of reply.calls) call.id = String(++callId);
    if (Number.isSafeInteger(result.outputTokens))
      reply.usage = { output_tokens: result.outputTokens };
    input = encode(reply);
    wasm.exports.supply_reply();
  }
}

async function generateBeforeDeadline(generate, request, signal, deadline) {
  if (deadline === Infinity) return generate(request, signal);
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
    const result = await generate(request, modelSignal);
    modelSignal.throwIfAborted();
    if (performance.now() >= deadline) throw new Error("Run time limit reached.");
    return result;
  } finally {
    clearTimeout(timer);
  }
}
