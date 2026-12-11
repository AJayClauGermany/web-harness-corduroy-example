// A browser export has one configuration and tokenizer, plus one or more ONNX
// graph variants. Keep File references so inspecting a model never reads its weights.
const graphs = [
  ["q4f16", "model_q4f16.onnx"],
  ["q4", "model_q4.onnx"],
  ["q8", "model_quantized.onnx"],
  ["int8", "model_int8.onnx"],
  ["uint8", "model_uint8.onnx"],
  ["bnb4", "model_bnb4.onnx"],
  ["q2f16", "model_q2f16.onnx"],
  ["q2", "model_q2.onnx"],
  ["q1f16", "model_q1f16.onnx"],
  ["q1", "model_q1.onnx"],
  ["fp16", "model_fp16.onnx"],
  ["fp32", "model.onnx"],
];
const metadata = [
  "config.json",
  "tokenizer.json",
  "tokenizer_config.json",
  "generation_config.json",
  "special_tokens_map.json",
  "chat_template.jinja",
];
const graphFile = /^model(?:_\w+)?\.onnx(?:_data(?:_\d+)?)?$/;
const required = metadata.slice(0, 3);

export function pickedFiles(files) {
  return Array.from(files, (file) => ({ path: file.webkitRelativePath || file.name, file }));
}

export async function droppedFiles(transfer) {
  // The drop event's data store is only readable synchronously.
  const entries = Array.from(transfer.items || [], (item) => item.webkitGetAsEntry?.());
  if (!entries.some((entry) => entry?.isDirectory)) return pickedFiles(transfer.files);
  const files = [];
  async function visit(entry) {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      files.push({ path: entry.fullPath.slice(1), file });
    } else {
      const reader = entry.createReader();
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        await Promise.all(batch.filter((child) => !child.name.startsWith(".")).map(visit));
      }
    }
  }
  await Promise.all(entries.filter(Boolean).map(visit));
  return files;
}

export async function inspectLocalModel(entries) {
  const configs = entries.filter(({ file }) => file.name === "config.json");
  if (!configs.length)
    throw new Error(
      "Choose the Transformers.js ONNX model folder with config.json, tokenizer files and ONNX weights. A standalone GGUF, safetensors or ONNX file needs a different export or companion files.",
    );
  if (configs.length > 1)
    throw new Error("Choose one model folder containing a single config.json.");
  const root = configs[0].path.slice(0, -"config.json".length);
  const files = new Map();
  for (const { path, file } of entries) {
    if (!path.startsWith(root)) continue;
    let key = path.slice(root.length);
    if (graphFile.test(key)) key = "onnx/" + key;
    if (!metadata.includes(key) && !(key.startsWith("onnx/") && graphFile.test(key.slice(5))))
      continue;
    if (files.has(key)) throw new Error("Duplicate model file: " + key);
    files.set(key, file);
  }
  for (const key of required) {
    if (!files.get(key)?.size) throw new Error("Missing or empty model file: " + key);
  }
  let config;
  try {
    config = JSON.parse(await files.get("config.json").text());
  } catch {
    throw new Error("Could not read config.json as JSON.");
  }
  if (typeof config?.model_type !== "string")
    throw new Error("config.json needs a model_type for Transformers.js.");
  const variants = [];
  const external = config["transformers.js_config"]?.use_external_data_format;
  let missing;
  for (const [dtype, name] of graphs) {
    const path = "onnx/" + name;
    if (!files.get(path)?.size) continue;
    const chunks = Number(
      (typeof external === "object" && external !== null
        ? (external[name] ?? external.model)
        : external) || 0,
    );
    if (!Number.isSafeInteger(chunks) || chunks < 0)
      throw new Error("Invalid external data count for " + name);
    let bytes = files.get(path).size;
    let complete = true;
    for (let i = 0; i < chunks; i++) {
      const part = path + "_data" + (i ? "_" + i : "");
      if (!files.get(part)?.size) {
        missing ??= part;
        complete = false;
        break;
      }
      bytes += files.get(part).size;
    }
    if (complete) variants.push({ dtype, name, bytes });
  }
  if (!variants.length)
    throw new Error(
      missing
        ? "Missing or empty weight file: " + missing
        : "Include a Transformers.js ONNX graph such as onnx/model_q4f16.onnx and its weight files.",
    );
  return {
    files,
    variants,
    name:
      (typeof config._name_or_path === "string" && config._name_or_path.split("/").pop()) ||
      root.split("/").at(-2) ||
      config.model_type,
    architecture: config.model_type,
    contextWindow: config.max_position_embeddings,
    layers: config.num_hidden_layers,
    vocabulary: config.vocab_size,
  };
}

export function mountLocalModel(env, files) {
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.useBrowserCache = false;
  env.localModelPath = "/corduroy-models/";
  const prefix = env.localModelPath + "selected/";
  const runtimeFetch = env.fetch;
  env.fetch = async (input, options) => {
    const path = String(input);
    if (!path.startsWith(prefix)) return runtimeFetch(input, options);
    const file = files.get(path.slice(prefix.length));
    return file
      ? new Response(file, { headers: { "content-length": String(file.size) } })
      : new Response(null, { status: 404 });
  };
}

export function weightSize(bytes) {
  return bytes >= 1e9
    ? (bytes / 1e9).toFixed(2) + " GB"
    : (bytes / 1e6).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " MB";
}
