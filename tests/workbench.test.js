import assert from "node:assert/strict";
import test from "node:test";
import { defaults, initialFiles, makeRequest } from "../src/lib/workbench.js";
import { readOllamaStream } from "../src/lib/provider.js";

test("context follows the selected file, configuration and successful chat history", () => {
  const file = initialFiles()[1];
  const history = [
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

function streamPieces(text, size) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
}

test("streaming handles split UTF-8, partial JSON lines and the final record", async () => {
  const body = streamPieces(
    '{"message":{"content":"café"}}\n{"message":{"content":"!"},"done":true}',
    2,
  );
  assert.deepEqual(await Array.fromAsync(readOllamaStream(body)), ["café", "!"]);
});
test("a broken or rejected stream cannot look like a completed turn", async () => {
  await assert.rejects(
    Array.fromAsync(readOllamaStream(streamPieces('{"error":"model unavailable"}\n', 8))),
    /unavailable/,
  );
  await assert.rejects(
    Array.fromAsync(readOllamaStream(streamPieces('{"message":{"content":"partial"}}\n', 8))),
    /before completion/,
  );
});
