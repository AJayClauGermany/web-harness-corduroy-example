import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  defaultModelName,
  readAgentFile,
  setAgentModel,
  setAgentScalar,
} from "../src/lib/agent-file.js";
import { outputBudget } from "../src/lib/output-budget.js";
import { makeRequest } from "../src/lib/workbench.js";
import { Workspace } from "../src/lib/workspace-tools.js";

const initial = await readFile(new URL("../src/lib/corduroy.toml", import.meta.url), "utf8");
const read = (text) => readAgentFile(text, defaultModelName);

test("the initialized TOML, provider controls and model request share their settings", () => {
  assert.equal(read(initial).max_turns, 50);
  assert.equal(read(initial).maxTokens, undefined);
  const large = setAgentScalar(initial, "max_tokens", 12288);
  assert.match(large, /^max_tokens = 12288 +#/m);
  const config = read(setAgentScalar(large, "temperature", 0));
  const request = makeRequest([{ role: "user", content: "hello" }], null, config);
  assert.equal(request.temperature, 0);
  assert.equal(request.max_tokens, 12288);
  assert.match(request.messages[0].content, /in \/workspace/);
  assert.equal(read(setAgentScalar(large, "max_tokens", undefined)).maxTokens, undefined);
  assert.equal(read(initial.replace("max_turns = 50", "")).max_turns, 25);
});

test("edits follow the named provider and model and preserve comments and multiline text", () => {
  const source = `system = """Read carefully.
max_tokens = 52
"""
provider = "local"
model = "LFM2.5-350M"
[providers.spare]
kind = "browser"
max_tokens = 52
[providers.local]
kind = "browser"
max_tokens = 52 # my limit
[providers.local.models."LFM2.5-350M"]
output_tokens = 512
context_tokens = 4096
`;
  const updated = setAgentScalar(source, "max_tokens", 2048);
  assert.equal(updated, source.replace("52 # my limit", "2048 # my limit"));
  assert.equal(read(updated).output_tokens, 512);
  assert.equal(read(updated).context_tokens, 4096);
  const next = setAgentModel(updated, defaultModelName, 'Imported "ONNX"');
  const selected = readAgentFile(next, 'Imported "ONNX"');
  assert.equal(selected.output_tokens, undefined);
  assert.equal(selected.maxTokens, 2048);
  assert.equal(
    readAgentFile(setAgentModel(initial, defaultModelName, "LFM3"), "LFM3").max_turns,
    50,
  );
});

test("invalid, misspelled and native-only active settings are rejected", () => {
  for (const invalid of [
    'max_seconds = "30"',
    "max_output_tokens = -1",
    'logg = "log.jsonl"',
    "[mcp.example]\nurl = 'http://localhost'",
  ])
    assert.throws(() => read(invalid + "\n" + initial));
  for (const invalid of [
    "max_tokens = 0",
    "max_tokens = 3.5",
    "max_token = 512",
    'thinking = "medium"',
    "temperature = nan",
  ])
    assert.throws(() => read(initial + "\n" + invalid));
  assert.throws(() => read(initial.replace('kind = "browser"', 'kind = "ollama"')), /kind/);
  assert.throws(() =>
    read(initial.replace("temperature = 0.1", "temperature = 0.2\ntemperature = 0.3")),
  );
});

test("automatic and explicit output budgets use the formatted prompt and the loaded model", () => {
  const model = { config: { max_position_embeddings: 32768 } };
  const limit = (request, input = 500, planning = false) =>
    outputBudget(request, model, input, planning).outputLimit;
  assert.equal(limit({}), 8192);
  assert.equal(limit({ context_tokens: 2048 }), 1024);
  assert.equal(outputBudget({}, {}, 300).outputLimit, 4096);
  model.generation_config = { max_new_tokens: 3000 };
  assert.equal(limit({}), 3000);
  assert.equal(limit({ output_tokens: 3200 }), 3200);
  assert.equal(limit({ max_tokens: 12000, output_tokens: 3200 }), 12000);
  assert.equal(limit({ max_tokens: 12000, context_tokens: 64000 }, 32500), 268);
  assert.equal(limit({ context_tokens: 2048 }, 2000), 48);
  assert.equal(limit({}, 500, true), 96);
  assert.equal(limit({ output_tokens: 32 }, 500, true), 32);
  assert.throws(() => limit({}, 32768), { code: "context_full" });
});

test("shell refresh, controls and file edits keep a single validated agent file", async () => {
  const file = { name: "corduroy.toml", text: initial };
  const files = [file];
  const data = new Map();
  const path = "/workspace/corduroy.toml";
  const workspace = new Workspace(
    files,
    async () =>
      class {
        fs = {
          mkdir: async () => {},
          lstat: async (name) => ({ isFile: data.has(name), isDirectory: name === "/workspace" }),
          exists: async () => true,
          writeFile: async (name, text) => data.set(name, text),
          readFile: async (name) => data.get(name),
          readdirWithFileTypes: async () => [{ name: file.name, isFile: true }],
        };
        async exec(command) {
          if (command === "change")
            data.set(path, setAgentScalar(data.get(path), "max_tokens", 8192));
          if (command === "invalid") data.set(path, "malformed");
          return { stdout: data.get(path), stderr: "", exitCode: 0 };
        }
      },
    {
      file,
      apply(text) {
        read(text);
        file.text = text;
      },
    },
  );
  await workspace.shell("change");
  assert.equal(read(file.text).maxTokens, 8192);
  assert.equal(files[0], file);
  await assert.rejects(workspace.shell("invalid"));
  assert.equal(data.get(path), file.text);
  await workspace.write(file.name, initial);
  assert.equal((await workspace.shell("cat")).stdout, initial);
  await assert.rejects(
    workspace.execute({ name: "write", arguments: { path: file.name, content: initial } }),
    /user/,
  );
  await assert.rejects(
    workspace.execute({ name: "bash", arguments: { command: "change" } }),
    /managed/,
  );
  assert.equal(await workspace.read(file.name), initial);
  assert.equal(data.get(path), initial);
});

test("structured edits address run, provider, named model and workbench fields", () => {
  const edits = [
    [["system"], "First line\nSecond # line"],
    [["log"], "{workspace}/logs/run.jsonl"],
    [["max_seconds"], 0],
    [["max_output_tokens"], 32000],
    [["providers", "other.provider", "kind"], "browser"],
    [["provider"], "other.provider"],
    [["providers", "other.provider", "streaming"], false],
    [["providers", "other.provider", "models", defaultModelName, "context_tokens"], 32768],
    [["providers", "other.provider", "models", defaultModelName, "output_tokens"], 8192],
    [["workbench", "runtime"], "wasm"],
    [["workbench", "plan_before_acting"], true],
    [["workbench", "attach_file"], false],
    [["workbench", "require_token"], true],
    [["workbench", "weight_variant"], "q4"],
  ];
  let text = initial;
  for (const [path, value] of edits) text = setAgentScalar(text, path, value);
  const config = read(text);
  for (const [path, value] of edits)
    assert.equal(
      path.reduce((obj, key) => obj[key], config.document),
      value,
    );
  assert.equal(config.logFilename, "logs/run.jsonl");
  assert.equal(config.streaming, false);
  assert.equal(config.attachFile, false);
  assert.equal(config.planBeforeActing, true);
  assert.equal(config.requireToken, true);
  assert.equal(config.max_seconds, 0);
  assert.equal(config.max_output_tokens, 32000);
  assert.equal(config.output_tokens, 8192);
  assert.equal(config.runtime, "wasm");
  assert.ok(text.includes("# Native Corduroy options"));
  text = setAgentScalar(
    text,
    ["providers", "other.provider", "models", defaultModelName, "context_tokens"],
    undefined,
  );
  assert.equal(read(text).context_tokens, undefined);
  assert.equal(read(text).output_tokens, 8192);
});

test("controls update multiline, inline and dotted TOML while preserving other assignments", () => {
  const source = `system = """Line one
line two # prompt""" # system note
provider = 'main'
model = 'LFM2.5-350M'
providers = { main = { kind = "browser", streaming = true } } # all providers
# retain this comment
workbench.attach_file = false
`;
  let text = setAgentScalar(source, ["system"], "Line A\nLine B");
  text = setAgentScalar(text, ["providers", "main", "streaming"], false);
  text = setAgentScalar(
    text,
    ["providers", "main", "models", defaultModelName, "output_tokens"],
    6000,
  );
  text = setAgentScalar(text, ["workbench", "attach_file"], undefined);
  const config = read(text);
  assert.equal(config.system, "Line A\nLine B");
  assert.equal(config.streaming, false);
  assert.equal(config.output_tokens, 6000);
  assert.equal(config.attachFile, true);
  assert.ok(text.includes("# system note"));
  assert.ok(text.includes("# all providers"));
  assert.ok(text.includes("# retain this comment"));
});

test("older files inherit the session journal and browser settings", () => {
  const source = `provider = "main"
model = "LFM2.5-350M"
[providers.main]
kind = "browser"`;
  const settings = read(source);
  assert.equal(settings.logFilename, ".corduroy/log.jsonl");
  assert.equal(settings.runtime, "auto");
  assert.equal(settings.attachFile, true);
  assert.equal(settings.planBeforeActing, false);
  for (const value of ['"../outside"', '"/other/file"', '"/workspace/"', '""', "true"])
    assert.throws(() => read("log = " + value + "\n" + source), /log|workspace/);
  assert.throws(() => read(source + '\n[workbench]\nattach_file = "true"'), /true or false/);
});
