import { outputBudget } from "./output-budget.js";
import { generateWithPlanning } from "./model-planning.js";
import { mountLocalModel } from "./local-model.js";
import { onnxUrl, transformers, transformersUrl } from "./reach.js";

const defaultModelId = "onnx-community/LFM2.5-350M-ONNX";
const revision = "5bb751bafef7d2aec15bd0db1a2f179d7a7f7397";

let runtime;
let model;
let tokenizer;
let device;

async function load({ preference, local }) {
  if (model) return device;
  const library = transformersUrl(local ? transformers.local : transformers.hub);
  const modelId = local ? "selected" : defaultModelId;
  runtime = await import(/* @vite-ignore */ library);
  if (local) mountLocalModel(runtime.env, local.files);
  else runtime.env.allowLocalModels = false;
  const { onnx } = runtime.env.backends;
  onnx.wasm.numThreads = 1;
  const gpu =
    preference === "auto" && (await navigator.gpu?.requestAdapter().catch(() => undefined));
  // The build of ONNX Runtime that Transformers.js takes in most browsers is the one for
  // WebGPU. It lacks operators on the CPU, such as the default model's GatherBlockQuantized,
  // which the plain build has.
  if (!gpu) {
    const plain = onnxUrl(onnx.versions.web) + "ort-wasm-simd-threaded";
    onnx.wasm.wasmPaths = { mjs: plain + ".mjs", wasm: plain + ".wasm" };
  }
  const options = {
    ...(local ? { local_files_only: true } : { revision }),
    progress_callback(event) {
      if (event.status === "progress")
        self.postMessage({
          type: "progress",
          label: event.file,
          progress: event.progress / 100,
        });
    },
  };
  tokenizer = await runtime.AutoTokenizer.from_pretrained(modelId, options);
  if (local && !tokenizer.chat_template) {
    const template = local.files.get("chat_template.jinja");
    if (!template)
      throw new Error("Include chat_template.jinja or a chat_template in tokenizer_config.json.");
    tokenizer.chat_template = await template.text();
  }
  async function initialize(backend) {
    model = await runtime.AutoModelForCausalLM.from_pretrained(modelId, {
      ...options,
      device: backend,
      dtype: local?.dtype ?? "q4",
    });
    device = backend;
  }
  try {
    await initialize(gpu ? "webgpu" : "wasm");
  } catch (cause) {
    // A worker holds one build of the runtime, so the CPU is for another worker to try.
    throw gpu ? Object.assign(new Error(cause?.message, { cause }), { code: "webgpu" }) : cause;
  }
  return device;
}

async function generate(request, action) {
  const { messages, tools, temperature } = request;
  const lfm3 = model.config.model_type === "lfm3";
  const prompt = tokenizer.apply_chat_template(messages, {
    tools,
    ...(lfm3 && { enable_thinking: action }),
    add_generation_prompt: true,
    tokenize: false,
  });
  // The streamer skips prompt tokens. Inspect the same rendered prompt we tokenize.
  const thinkingPrefill = action && lfm3 && prompt.trimEnd().endsWith("<think>");
  const inputs = tokenizer(prompt, { add_special_tokens: false, return_tensor: true });
  const inputTokens = inputs.input_ids.dims[1];
  const { contextWindow, outputLimit } = outputBudget(request, model, inputTokens, !action);
  self.postMessage({
    type: "model.input",
    phase: action ? "Action" : "Planning",
    thinkingPrefill,
    inputTokens,
    outputLimit,
    messageCount: messages.length,
    toolCount: tools.length,
    contextWindow,
  });
  const streamer =
    action && request.stream !== false
      ? new runtime.TextStreamer(tokenizer, {
          skip_prompt: true,
          skip_special_tokens: false,
          callback_function: (text) => self.postMessage({ type: "delta", text }),
        })
      : undefined;
  const output = await model.generate({
    ...inputs,
    streamer,
    max_new_tokens: outputLimit,
    ...(temperature !== undefined && { do_sample: temperature > 0 }),
    ...(temperature > 0 && { temperature, top_k: 50 }),
    repetition_penalty: 1.05,
  });
  const generated = output.slice(null, [inputTokens, null]);
  self.postMessage({ type: "model.output", outputTokens: output.dims[1] - inputTokens });
  const completion = tokenizer.batch_decode(generated, { skip_special_tokens: false })[0];
  // Restore the assistant prefix for protocol parsing and subsequent tool-turn history.
  return thinkingPrefill ? "<think>" + completion : completion;
}

self.onmessage = async ({ data }) => {
  try {
    const value =
      data.type === "load"
        ? await load(data)
        : await generateWithPlanning(data.request, generate, (type, plan) =>
            self.postMessage({ type, plan }),
          );
    self.postMessage({ type: "done", value });
  } catch (cause) {
    self.postMessage({
      type: "error",
      code: cause?.code,
      message: cause?.message || String(cause),
    });
  }
};
