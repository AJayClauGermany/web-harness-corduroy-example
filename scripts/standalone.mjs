// Inline the built workbench so the distributed page also opens from disk.
// The model runtime and weights are loaded on demand by the embedded worker.
import { readFile, writeFile } from "node:fs/promises";

const dist = new URL("../dist/", import.meta.url);
const index = new URL("index.html", dist);
let html = await readFile(index, "utf8");
for (const [element, src] of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g)) {
  const js = await readFile(new URL(src.replace(/^\//, ""), dist), "utf8");
  html = html.replace(
    element,
    () => '<script type="module">' + js.replace(/<\/script/gi, "<\\/script") + "</script>",
  );
}
for (const [element, href] of html.matchAll(
  /<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g,
)) {
  const css = await readFile(new URL(href.replace(/^\//, ""), dist), "utf8");
  html = html.replace(element, () => "<style>" + css + "</style>");
}
await writeFile(index, html);
