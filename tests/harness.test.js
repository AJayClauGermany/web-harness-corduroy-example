import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runHarness } from "../src/lib/harness.js";
import { parseCompletion, visiblePrefix, callStart, callEnd } from "../src/lib/model-protocol.js";
import { executeTool } from "../src/lib/workspace-tools.js";
import { defaults, initialFiles, makeRequest } from "../src/lib/workbench.js";

const module = await WebAssembly.compile(
  await readFile(new URL("../src/lib/wasm/corduroy.wasm", import.meta.url)),
);
const request = makeRequest([{ role: "user", content: "Update the notes" }], null, defaults);
const wrapped = (calls) => callStart + calls + callEnd;

test("the advertised Bash example gives a model the same listing as a direct call", async () => {
  const files = initialFiles();
  const listing = executeTool(files, { name: "bash", arguments: { command: "ls" } });
  const example = wrapped('[bash(command="ls")]');
  const answer = await runHarness(module, request, {
    signal: new AbortController().signal,
    execute: (call) => executeTool(files, call),
    generate: ({ messages }) => {
      if (messages.at(-1).role === "tool") {
        assert.equal(messages.at(-1).content, listing);
        return "Listed the workspace.";
      }
      assert.ok(messages[0].content.includes(example));
      return example;
    },
  });
  assert.equal(answer, "Listed the workspace.");
});

test("compiled Corduroy dispatches four tools, journals them and returns their results to the model", async () => {
  const files = initialFiles();
  const calls = [
    'write(path="note.txt", content="one")',
    "edit(path='note.txt', oldText='one', newText='two')",
    'bash(command="echo three >> note.txt")',
    'read(path="note.txt")',
  ];
  const results = [];
  const events = [];
  const answer = await runHarness(module, request, {
    signal: new AbortController().signal,
    execute: (call) => executeTool(files, call),
    onEvent: (e) => events.push(e.topic),
    generate: ({ messages, tools }) => {
      assert.deepEqual(tools.map((t) => t.name).sort(), ["bash", "edit", "read", "write"]);
      if (messages.at(-1).role === "tool") results.push(messages.at(-1).content);
      return calls.length ? wrapped("[" + calls.shift() + "]") : "Done.";
    },
  });
  assert.equal(answer, "Done.");
  assert.equal(results.length, 4);
  assert.equal(results.at(-1), "twothree\n");
  assert.equal(files.at(-1).text, results.at(-1));
  assert.equal(events.filter((e) => e === "tool/start").length, 4);
  assert.equal(events.filter((e) => e === "tool/result").length, 4);
});

test("tool errors return to the model and repeated calls hit Corduroy's turn limit", async () => {
  let requests = 0;
  await assert.rejects(
    runHarness(module, request, {
      signal: new AbortController().signal,
      execute: (call) => executeTool([], call),
      generate: ({ messages }) => {
        if (requests++) assert.match(messages.at(-1).content, /inside \/workspace/);
        return wrapped('[read(path="../outside")]');
      },
    }),
    /turn limit/,
  );
  assert.equal(requests, 6);
});

test("aborting a pending model request prevents tool side effects", async () => {
  const controller = new AbortController();
  let executed = false;
  await assert.rejects(
    runHarness(module, request, {
      signal: controller.signal,
      execute: () => {
        executed = true;
      },
      generate: () => {
        controller.abort();
        return wrapped('[write(path="x", content="x")]');
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(executed, false);
});

test("streamed protocol markers, literal arguments and partial calls", () => {
  assert.equal(visiblePrefix("hello <|tool_"), "hello ");
  assert.equal(visiblePrefix("hello " + wrapped("[]")), "hello ");
  const call = { name: "read", arguments: { path: "notes.md" } };
  assert.deepEqual(parseCompletion(wrapped(JSON.stringify([call]))).calls, [call]);
  assert.equal(
    parseCompletion(wrapped("[write(path='a', content='it\\'s, ok')]")).calls[0].arguments.content,
    "it's, ok",
  );
  assert.throws(() => parseCompletion(callStart + '[read(path="file")]'), /Incomplete/);
  assert.throws(() => parseCompletion(wrapped("[read(path=other())]")), /Malformed/);
});

test("shell and file tools share one confined workspace with literal replacements", () => {
  const files = [];
  const run = (command) => executeTool(files, { name: "bash", arguments: { command } });
  run("echo 'a | b' > 'my file'");
  run("echo ok >> 'my file'");
  assert.equal(run("cat 'my file' | wc -l"), "2\n");
  assert.equal(run("wc -w < '/workspace/my file'"), "4\n");
  executeTool(files, {
    name: "edit",
    arguments: { path: "my file", oldText: "ok", newText: "$&" },
  });
  assert.match(files[0].text, /\$&/);
  for (const command of [
    "cat /etc/hosts",
    "echo bad > ../escape",
    "curl example.org",
    "echo bad; ls",
    "cat $(pwd)",
    "cat 'unfinished",
  ])
    assert.throws(() => run(command));
  assert.equal(files.length, 1);
});
