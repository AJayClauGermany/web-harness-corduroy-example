import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("chat renders streamed and committed Markdown while keeping tool output literal", async () => {
  const server = await createServer({ server: { middlewareMode: true, ws: false, watch: null } });
  try {
    const { render } = await server.ssrLoadModule("svelte/server");
    const { default: ChatParts } = await server.ssrLoadModule("/src/lib/ChatParts.svelte");
    const text = { id: 1, kind: "text", content: "## Files\n\n- **README" };
    const parts = [text];
    const chat = (pending = false) =>
      render(ChatParts, { props: { parts, pending } }).body.replace(/<!--.*?-->/gs, "");

    assert.match(chat(true), /<strong\b[^>]*>README</);
    assert.doesNotMatch(chat(), /<strong\b/);
    text.content += "**\n- `notes.md`\n\n~~~js\nconst n = 1;\nconst m = 2;";
    assert.match(chat(true), /<pre[^>]*><code[^>]*>const n = 1;\nconst m = 2;<\/code>/);
    text.content += "\n~~~\n\n| File | Size |\n| --- | --- |\n| notes | 2 |";
    const final = chat();
    for (const tag of ["h2", "ul", "li", "strong", "code", "pre", "table"]) {
      assert.match(final, new RegExp("<" + tag + "\\b"));
    }

    parts.push({ id: 2, kind: "reasoning", status: "Done", content: "Check *both*." });
    parts.push({
      id: 3,
      kind: "tool",
      title: "read",
      input: { path: "notes.md" },
      output: "**literal**",
    });
    assert.match(chat(), /<em\b[^>]*>both</);
    assert.match(chat(), /<pre[^>]*>\*\*literal\*\*<\/pre>/);
    text.content =
      "<b>literal HTML</b> [docs](https://example.org/) [unsafe](javascript:void(0)) ![image](https://example.org/image.png)";
    const links = chat();
    assert.match(links, /href="https:\/\/example\.org\//);
    assert.doesNotMatch(links, /<b>literal HTML|href="javascript:|<img\b/);
  } finally {
    await server.close();
  }
});
