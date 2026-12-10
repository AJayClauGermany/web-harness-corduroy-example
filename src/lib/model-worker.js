import { generateWithPlanning } from "./model-planning.js";

const modelId = "onnx-community/LFM2.5-350M-ONNX";
const revision = "5bb751bafef7d2aec15bd0db1a2f179d7a7f7397";
const library =
  "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.0.0/dist/transformers.min.js";
let runtime;
let model;
let tokenizer;
let device;

async function load(preference) {
  if (model) return device;
  runtime = await import(/* @vite-ignore */ library);
  runtime.env.allowLocalModels = false;
  runtime.env.backends.onnx.wasm.numThreads = 1;
  const options = {
    revision,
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
  async function initialize(backend) {
    model = await runtime.AutoModelForCausalLM.from_pretrained(modelId, {
      ...options,
      device: backend,
      dtype: "q4",
    });
    device = backend;
  }
  if (preference === "auto") {
    try {
      if (await navigator.gpu?.requestAdapter()) {
        await initialize("webgpu");
        return device;
      }
    } catch {
      self.postMessage({
        type: "progress",
        label: "Switching to browser CPU…",
        progress: 0,
      });
    }
  }
  await initialize("wasm");
  return device;
}

async function generate({ messages, tools, temperature, max_tokens }, stream) {
  const inputs = tokenizer.apply_chat_template(messages, {
    tools,
    add_generation_prompt: true,
    tokenize: true,
    return_dict: true,
  });
  const inputTokens = inputs.input_ids.dims[1];
  self.postMessage({
    type: "model.input",
    phase: stream ? "Action" : "Planning",
    inputTokens,
    outputLimit: max_tokens,
    messageCount: messages.length,
    toolCount: tools.length,
    contextWindow: model.config?.max_position_embeddings,
  });
  const streamer = stream
    ? new runtime.TextStreamer(tokenizer, {
        skip_prompt: true,
        skip_special_tokens: false,
        callback_function: (text) => self.postMessage({ type: "delta", text }),
      })
    : undefined;
  const output = await model.generate({
    ...inputs,
    streamer,
    max_new_tokens: max_tokens,
    do_sample: temperature > 0,
    ...(temperature > 0 && { temperature, top_k: 50 }),
    repetition_penalty: 1.05,
  });
  const generated = output.slice(null, [inputTokens, null]);
  self.postMessage({ type: "model.output", outputTokens: output.dims[1] - inputTokens });
  return tokenizer.batch_decode(generated, { skip_special_tokens: false })[0];
}

self.onmessage = async ({ data }) => {
  try {
    const value =
      data.type === "load"
        ? await load(data.preference)
        : await generateWithPlanning(data.request, generate, (type) => self.postMessage({ type }));
    self.postMessage({ type: "done", value });
  } catch (cause) {
    self.postMessage({
      type: "error",
      message: cause?.message || String(cause),
    });
  }
};
