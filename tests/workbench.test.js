import assert from "node:assert/strict";
import test from "node:test";
import { defaults, initialFiles, makeRequest } from "../src/lib/workbench.js";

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
