import assert from "node:assert/strict";
import test from "node:test";
import {
  defaults,
  initialFiles,
  makeRequest,
  panelNeighbors,
  panels,
} from "../src/lib/workbench.js";

test("expanded views follow the board columns and stop at edges and the reserved slot", () => {
  function destinations(id, columns) {
    const panel = panels.find((entry) => entry.id === id);
    return Object.fromEntries(
      panelNeighbors(panel, columns).map(({ direction, target }) => [direction, target?.id]),
    );
  }
  assert.equal(destinations("viewer", 3).down, "files");
  assert.equal(destinations("files", 3).right, "harness");
  assert.deepEqual(destinations("harness", 3), {
    left: "files",
    up: "chat",
    down: "model",
    right: "vault",
  });
  assert.equal(destinations("log", 3).right, undefined);
  assert.equal(destinations("files", 3).left, undefined);
  assert.equal(destinations("vault", 3).down, undefined);
  assert.equal(destinations("model", 3).right, undefined);
  assert.equal(destinations("viewer", 2).down, "log");
  assert.equal(destinations("viewer", 1).down, "chat");
  assert.equal(destinations("viewer", 1).right, undefined);
});

test("context follows the selected file, configuration and successful chat history", () => {
  const file = initialFiles()[1];
  const history = [
    { role: "shell", command: "!ls", content: "local diagnostics" },
    { role: "user", content: "aborted earlier turn", failed: true },
    { role: "assistant", content: "partial output", failed: true },
    { role: "user", content: "Summarize my file." },
  ];
  const request = makeRequest(history, file, { ...defaults, maxTokens: 64, temperature: 0 });
  assert.match(request.messages[0].content, /notes\.md/);
  assert.ok(request.messages[0].content.includes(file.text));
  assert.deepEqual(request.messages.slice(1), history.slice(-1));
  assert.equal(request.max_tokens, 64);
  assert.equal(request.temperature, 0);
  const withoutFile = makeRequest(history, file, { ...defaults, attachFile: false });
  assert.ok(!withoutFile.messages[0].content.includes(file.text));
});
