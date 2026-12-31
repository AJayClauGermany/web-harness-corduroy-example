// Inline the built workbench so the distributed page also opens from disk.
// The model runtime and weights are loaded on demand by the embedded worker.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { firstPolicy } from "../src/lib/reach.js";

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
// The page's policy names each script in it by its digest, so no other one written into the
// page runs. It has to come before them.
const hashes = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(
  // The browser reads a line's end as \n, whichever it was.
  ([, js]) =>
    `'sha256-${createHash("sha256").update(js.replace(/\r\n?/g, "\n")).digest("base64")}'`,
);
const meta = `<meta http-equiv="Content-Security-Policy" content="${firstPolicy(hashes)}" />`;
html = html.replace(/<meta charset="[^"]*"\s*\/?>/, (charset) => charset + "\n    " + meta);
if (!html.includes(meta)) throw new Error("The page has no place for its policy.");
await writeFile(index, html);
