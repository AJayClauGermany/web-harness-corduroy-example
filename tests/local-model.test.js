import assert from "node:assert/strict";
import test from "node:test";
import {
  inspectLocalModel,
  mountLocalModel,
  pickedFiles,
  droppedFiles,
} from "../src/lib/local-model.js";

const config = {
  model_type: "lfm3",
  max_position_embeddings: 262144,
  "transformers.js_config": { use_external_data_format: { "model_q4f16.onnx": 1 } },
};
const paths = [
  "config.json",
  "tokenizer_config.json",
  "tokenizer.json",
  "onnx/model_q4f16.onnx",
  "onnx/model_q4f16.onnx_data",
];
const files = paths.map(
  (path) =>
    new File([path === "config.json" ? JSON.stringify(config) : path], path.split("/").pop()),
);

test("folder and loose files resolve to session-only model assets and report the selected weights", async () => {
  const folder = files.map((file, i) => ({ path: "LFM3/" + paths[i], file }));
  const model = await inspectLocalModel(folder);
  assert.equal(model.name, "LFM3");
  assert.equal(model.contextWindow, 262144);
  assert.equal(model.variants[0].bytes, files[3].size + files[4].size);
  const loose = await inspectLocalModel(pickedFiles(files));
  assert.deepEqual([...loose.files.keys()], paths);
  const env = { fetch: () => assert.fail("unexpected network request") };
  mountLocalModel(env, structuredClone(model.files));
  assert.equal(env.allowRemoteModels, false);
  const prefix = env.localModelPath + "selected/";
  for (const [i, path] of paths.entries()) {
    const response = await env.fetch(prefix + path);
    assert.equal(Number(response.headers.get("content-length")), files[i].size);
    assert.equal(await response.text(), await files[i].text());
  }
  assert.equal((await env.fetch(prefix + "missing.json")).status, 404);
  await assert.rejects(inspectLocalModel(folder.slice(0, -1)), /model_q4f16.onnx_data/);
  await assert.rejects(inspectLocalModel(pickedFiles([new File(["test"], "model.gguf")])), /GGUF/);
});

test("folder drops read every directory batch and preserve ONNX paths", async () => {
  const entry = (file, i) => ({
    name: file.name,
    isFile: true,
    fullPath: "/LFM3/" + paths[i],
    file: (resolve) => resolve(file),
  });
  const dir = (batches) => ({
    name: "onnx",
    isDirectory: true,
    createReader: () => ({ readEntries: (resolve) => resolve(batches.shift() ?? []) }),
  });
  const rootFiles = files.slice(0, 3).map(entry);
  const root = dir([rootFiles, [dir([[entry(files[3], 3)], [entry(files[4], 4)]])]]);
  const entries = await droppedFiles({ items: [{ webkitGetAsEntry: () => root }] });
  assert.deepEqual(
    entries.map((item) => item.path),
    paths.map((p) => "LFM3/" + p),
  );
  assert.equal((await inspectLocalModel(entries)).architecture, "lfm3");
});

test("only complete variants are offered, including multi-part weights", async () => {
  const entry = (name) => new File([name], name);
  const multiConfig = new File(
    [
      JSON.stringify({
        ...config,
        "transformers.js_config": {
          use_external_data_format: { "model_fp16.onnx": 2, "model_q4f16.onnx": 1 },
        },
      }),
    ],
    "config.json",
  );
  const inputs = [
    multiConfig,
    ...files.slice(1),
    entry("model_fp16.onnx"),
    entry("model_fp16.onnx_data"),
  ];
  const partial = await inspectLocalModel(pickedFiles(inputs));
  assert.deepEqual(
    partial.variants.map((v) => v.dtype),
    ["q4f16"],
  );
  const complete = await inspectLocalModel(
    pickedFiles([...inputs, entry("model_fp16.onnx_data_1")]),
  );
  assert.deepEqual(
    complete.variants.map((v) => v.dtype),
    ["q4f16", "fp16"],
  );
});
