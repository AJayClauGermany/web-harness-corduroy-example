// Where this page can send anything, held by the browser with a Content-Security-Policy.
//
// The built page starts with a policy of its own (`firstPolicy`, put in by
// scripts/standalone.mjs): scripts of this build alone, no pictures or fonts from elsewhere.
// When a session starts, everything the page is made of is loaded, and `closePage` narrows
// what it may connect to down to what the session was set up with. A page can add to its
// policy and never take from it, so nothing that runs here later, in the page or in a worker
// it starts, can open it again. Only a reload does.

/** The versions the model in the tab runs on, and the ONNX runtime each brings. */
export const transformers = { hub: "4.0.0", local: "4.3.2" };
const onnx = ["1.25.0-dev.20260327-722743c0e2", "1.31.0-dev.20260914-8d85527a0"];
const cdn = "https://cdn.jsdelivr.net";
const packages = [
  ...Object.values(transformers).map((version) => `@huggingface/transformers@${version}`),
  ...onnx.map((version) => `onnxruntime-web@${version}`),
].map((name) => `${cdn}/npm/${name}/dist/`);
export const onnxUrl = (version) => `${cdn}/npm/onnxruntime-web@${version}/dist/`;
export const transformersUrl = (version) =>
  `${cdn}/npm/@huggingface/transformers@${version}/dist/transformers.min.js`;

/** What the model in the tab is loaded from: its runtime, and its weights where redirected. */
export const modelHosts = [cdn, "https://huggingface.co", "https://*.hf.co"];

export const alpineMirrors = [
  // Of Alpine's mirrors, those that let a web page read them. apk checks what it gets against
  // Alpine's own keys, so a mirror is not trusted with anything.
  "https://mirror.tux.si/alpine",
  "https://mirror.xtom.com.hk/alpine",
  "https://mirrors.sdu.edu.cn/alpine",
];
/** What the shell's Linux reads packages from. */
export const packageHosts = [
  ...alpineMirrors.map((mirror) => new URL(mirror).origin),
  "https://pypi.org",
  "https://files.pythonhosted.org",
  "https://registry.npmjs.org",
];

// The page's own files, and what it made itself.
const own = ["'self'", "data:", "blob:"];

/** The built page's policy, where `hashes` are of the scripts written in it. */
export function firstPolicy(hashes) {
  return Object.entries({
    "default-src": ["'none'"],
    "script-src": ["'self'", "blob:", "'wasm-unsafe-eval'", ...packages, ...hashes],
    "worker-src": ["'self'", "blob:", "data:"],
    "style-src": ["'unsafe-inline'"],
    "img-src": ["data:", "blob:"],
    "font-src": ["data:"],
    // An agent file may name any API, until the session starts.
    "connect-src": [...own, "https:", "http://localhost:*", "http://127.0.0.1:*"],
    "base-uri": ["'none'"],
    "form-action": ["'none'"],
  })
    .map(([name, sources]) => [name, ...sources].join(" "))
    .join("; ");
}

let open;

/**
 * Let the page connect to the hosts of `urls` and no other from here on. Returns the hosts,
 * or nothing where the page was closed before: the first time is the one that counts.
 */
export function closePage(urls, page = document) {
  if (open) return undefined;
  const origins = [...new Set(urls.map((url) => (url.includes("*") ? url : new URL(url).origin)))];
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = ["connect-src", ...own, ...origins].join(" ");
  page.head.append(policy);
  open = origins;
  return origins.map((origin) => origin.replace(/^https:\/\//, ""));
}

/** Whether the page may still connect to `url`. */
export const reaches = (url) => !open || open.includes(new URL(url).origin);

/** Say why a request to `url` would fail, where the page was closed to it. */
export function mustReach(url) {
  if (reaches(url)) return;
  throw new Error(
    `This page was closed to ${new URL(url).host} when the session started. Reload it to use that host.`,
  );
}
