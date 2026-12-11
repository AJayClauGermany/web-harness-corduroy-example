import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { ChatTurn } from "../src/lib/chat-turn.js";
import { runHarness } from "../src/lib/harness.js";
import { nativeJournalCommit } from "../src/lib/session-journal.js";
import { callStart, callEnd } from "../src/lib/model-protocol.js";
import { defaults, makeRequest } from "../src/lib/workbench.js";

test("streaming previews reconcile with native replies and repeated tool calls update in place", async () => {
  const module = await WebAssembly.compile(
    await readFile(new URL("../src/lib/wasm/corduroy.wasm", import.meta.url)),
  );
  const parts = [];
  const turn = new ChatTurn(parts);
  const ids = new Map();
  let id = 0;
  let request = 0;
  const record = (name, detail) => turn.workbench({ id: ++id, name, detail });
  const answer = await runHarness(
    module,
    makeRequest([{ role: "user", content: "Read two files." }], null, defaults),
    {
      signal: new AbortController().signal,
      onCommit(batch) {
        const commit = nativeJournalCommit(batch, ids, id + 1, Date.now());
        id += batch.length;
        for (const event of commit) turn.native(event);
      },
      generate() {
        record("request.send", "Model request");
        if (request++ === 0) {
          record("stream.delta", "Checking. <|tool_");
          assert.equal(parts.at(-1).content, "Checking. ");
          return "Checking. " + callStart + '[read(path="one"),read(path="two")]' + callEnd;
        }
        return "Finished."; // Streaming can be disabled for the final response.
      },
      execute({ arguments: { path } }) {
        const calls = parts.filter((part) => part.kind === "tool");
        assert.deepEqual(
          calls.map((part) => part.input.path),
          ["one", "two"],
        );
        if (path === "one") {
          assert.deepEqual(
            calls.map((part) => part.status),
            ["Running", "Running"],
          );
          return "Tool failed: literal file contents";
        }
        assert.deepEqual(
          calls.map((part) => part.status),
          ["Done", "Running"],
        );
        record("tool.error", "File missing");
        throw new Error("File missing");
      },
    },
  );
  assert.equal(answer, "Finished.");
  assert.deepEqual(
    parts.map((part) => part.kind),
    ["model", "text", "tool", "tool", "model", "text"],
  );
  assert.deepEqual(
    parts.filter((part) => part.kind === "text").map((part) => part.content),
    ["Checking.", "Finished."],
  );
  assert.equal(parts[2].output, "Tool failed: literal file contents");
  assert.equal(parts[2].status, "Done");
  assert.equal(parts[3].output, "Tool failed: File missing");
  assert.equal(parts[3].status, "Failed");
  for (const part of parts.filter((item) => item.kind !== "text")) assert.ok(part.endId > part.id);
});

test("planning, fallback and cancellation settle only pending blocks and preserve completed steps", () => {
  const parts = [];
  const turn = new ChatTurn(parts);
  let id = 0;
  const record = (name, payload) => turn.workbench({ id: ++id, name, payload });
  record("request.send");
  record("plan.start");
  assert.equal(parts[1].status, "Thinking");
  record("plan.complete", "Read the file and check its contents.");
  assert.equal(parts[1].detail, "Read the file and check its contents.");
  record("runtime.fallback");
  assert.deepEqual(
    parts.map((part) => part.status),
    ["Retried", "Done", "Done"],
  );
  record("request.send");
  record("plan.start");
  record("turn.stop");
  assert.deepEqual(
    parts.map((part) => part.status),
    ["Retried", "Done", "Done", "Stopped", "Stopped", "Stopped"],
  );
});

test("a closing-only thinking marker reclassifies the streamed prefix before a tool call", () => {
  const parts = [];
  const turn = new ChatTurn(parts, "lfm3");
  turn.workbench({ id: 1, name: "request.send" });
  const delta = (id, detail) => turn.workbench({ id, name: "stream.delta", detail });
  delta(2, "Check the file.");
  const original = parts[1];
  delta(3, "</thi");
  assert.equal(original.content, "Check the file.");
  delta(4, "nk><tool_call>");
  assert.equal(parts[1], original);
  assert.equal(original.kind, "reasoning");
  assert.equal(original.status, "Done");
  assert.equal(original.endId, 4);
  turn.native({
    id: 5,
    topic: "message",
    source: "agent",
    payload: { parts: [{ type: "text", text: "Check the file.</think>" }] },
  });
  turn.native({
    id: 6,
    topic: "tool/call",
    payload: { tool: "read", input: { path: "notes.md" } },
  });
  assert.deepEqual(
    parts.map((p) => p.kind),
    ["model", "reasoning", "tool"],
  );
  assert.equal(parts[1].content, "Check the file.");
});

test("thinking blocks span chunks, settle on close, and preserve the answer and literal code", () => {
  const parts = [];
  const turn = new ChatTurn(parts, "lfm3");
  turn.workbench({ id: 1, name: "request.send" });
  const delta = (id, detail) => turn.workbench({ id, name: "stream.delta", detail });
  delta(2, "<thi");
  assert.equal(parts.length, 1);
  delta(3, "nk>Compare");
  const thinking = parts[1];
  assert.equal(thinking.status, "Thinking");
  delta(4, " the files.</th");
  assert.equal(thinking.content, "Compare the files.");
  delta(5, "ink>Done.");
  assert.equal(thinking.status, "Done");
  assert.equal(parts[2].content, "Done.");
  const commit = (id, text) =>
    turn.native({
      id,
      topic: "message",
      source: "agent",
      payload: { parts: [{ type: "text", text }] },
    });
  commit(6, "<think>Compare the files.</think>Done.");
  assert.deepEqual(
    parts.slice(1).map((p) => p.kind),
    ["reasoning", "text"],
  );

  turn.workbench({ id: 7, name: "request.send" });
  commit(8, "Second pass.</think>Here is the literal `</think>`.");
  assert.deepEqual(
    parts.slice(-2).map((p) => p.content),
    ["Second pass.", "Here is the literal `</think>`."],
  );
  assert.equal(parts.at(-1).kind, "text");
  turn.workbench({ id: 9, name: "request.send" });
  delta(10, "<think>Still working.");
  turn.workbench({ id: 11, name: "turn.stop", detail: "Generation stopped." });
  assert.equal(parts.at(-2).status, "Stopped");
});

test("a prompt-prefilled LFM3 turn shows thinking before output, then a normal tool preamble", async () => {
  const module = await WebAssembly.compile(
    await readFile(new URL("../src/lib/wasm/corduroy.wasm", import.meta.url)),
  );
  const parts = [];
  const turn = new ChatTurn(parts, "lfm3");
  const ids = new Map();
  let id = 0;
  const record = (name, detail) => turn.workbench({ id: ++id, name, detail });
  const call = (path) =>
    "<tool_call><function=read><parameter=path>" + path + "</parameter></function></tool_call>";
  const reasoning = "Consider " + call("example") + ".";
  const calls = [];
  const answer = await runHarness(
    module,
    makeRequest([{ role: "user", content: "Read the notes." }], null, defaults, "lfm3"),
    {
      signal: new AbortController().signal,
      modelType: "lfm3",
      onCommit(batch) {
        const commit = nativeJournalCommit(batch, ids, id + 1, Date.now());
        id += batch.length;
        for (const event of commit) turn.native(event);
      },
      generate(request) {
        record("request.send");
        record("reasoning.start");
        const block = parts.at(-1);
        assert.deepEqual([block.kind, block.status, block.content], ["reasoning", "Thinking", ""]);
        if (request.messages.at(-1).role === "tool") {
          assert.ok(request.messages.at(-2).content.startsWith("<think>"));
          // No streamed deltas, and an empty thinking span before the answer.
          return "<think></think>Finished.";
        }
        record("stream.delta", reasoning + "</thi");
        assert.equal(block.content, reasoning);
        record("stream.delta", "nk>I'll check the file. " + call("notes.md"));
        assert.equal(block.status, "Done");
        assert.equal(parts.at(-1).kind, "text");
        assert.equal(parts.at(-1).content, "I'll check the file. ");
        return "<think>" + reasoning + "</think>I'll check the file. " + call("notes.md");
      },
      execute(tool) {
        calls.push(tool.arguments.path);
        return "Notes.";
      },
    },
  );
  assert.equal(answer, "<think></think>Finished.");
  assert.deepEqual(calls, ["notes.md"]);
  assert.deepEqual(
    parts.map((p) => p.kind),
    ["model", "reasoning", "text", "tool", "model", "text"],
  );
  assert.equal(parts.at(-1).content, "Finished.");
});
