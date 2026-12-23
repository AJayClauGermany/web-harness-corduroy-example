// Put the Linux the workbench runs in public/linux/, for Vite to serve and to copy into
// dist/: unkernel's kernel and SDK (the pinned npm package) and the Alpine image of the same
// release, checked against its digest. The page fetches them from its own origin, when a
// session first needs a shell.
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";

const image = {
  // The image belongs to a release of unkernel: change both together, with the digest from
  // that release's distros.json.
  version: "0.3.0-261211-8c60aa6",
  sha256: "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc",
};
const out = new URL("../public/linux/", import.meta.url);
const unkernel = new URL("../node_modules/unkernel/", import.meta.url);
const { version } = JSON.parse(await readFile(new URL("package.json", unkernel), "utf8"));
if (version !== image.version)
  throw new Error(`scripts/linux.mjs has the image of unkernel ${image.version}, not ${version}.`);

await mkdir(new URL("_chunks/", out), { recursive: true });
for (const file of [
  "dist/web.mjs",
  "dist/_chunks/core.mjs",
  "dist/_chunks/client.mjs",
  "dist/unkernel.wasm",
  "LICENSE",
  "LICENSE-MIT",
  "THIRD-PARTY.md",
])
  await cp(new URL(file, unkernel), new URL(file.replace(/^dist\//, ""), out));

const target = new URL("alpine.erofs", out);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const kept = await readFile(target).catch(() => null);
if (!kept || digest(kept) !== image.sha256) {
  const url = `https://github.com/pithings/unkernel/releases/download/v${version}/alpine.erofs`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (digest(bytes) !== image.sha256) throw new Error(`${url} is not the image expected.`);
  await writeFile(target, bytes);
}
console.log(`public/linux/: unkernel ${version} and its Alpine image.`);
