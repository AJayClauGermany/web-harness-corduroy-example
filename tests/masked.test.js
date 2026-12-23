import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { guestGateway, Requests } from "../src/lib/guest-gateway.js";
import { agentOptions, startCorduroy, workbenchAgent } from "../src/lib/harness.js";
import { remask, remasking, standIn, unmask, variable } from "../src/lib/masked.js";
import { defaults } from "../src/lib/workbench.js";

await startCorduroy(
  await readFile(new URL("../src/lib/corduroy/corduroy_web_bg.wasm", import.meta.url)),
);
const run = promisify(execFile);
const bytes = (text) => new TextEncoder().encode(text);

/** Corduroy's own secrets: `api` for api.test, `other` for other.test. */
function secrets() {
  const agent = workbenchAgent({
    options: agentOptions(defaults),
    turn: () => undefined,
    execute() {},
    store: { commit() {} },
  });
  const masked = [];
  for (const name of ["api", "other"]) {
    const hosts = [name + ".test"];
    agent.secret(name, () => "real-" + name, hosts);
    masked.push({ name, hosts, standIn: standIn(name) });
  }
  const reveal = async (name, url) => agent.secretFor(name, url);
  return { masked, reveal, api: masked[0].standIn, other: masked[1].standIn };
}

test("a secret's variable is named as programs look for it", () => {
  assert.deepEqual(["openrouter", "github_token", "my-key"].map(variable), [
    "OPENROUTER_API_KEY",
    "GITHUB_TOKEN",
    "MY_KEY",
  ]);
});

test("a value goes only into a credential's header, to a host Corduroy lets it go to", async () => {
  const { masked, reveal, api, other } = secrets();
  const at = "https://api.test/v1";
  const send = async (headers, url = at) =>
    Object.fromEntries((await unmask({ url, headers }, masked, reveal)).headers);
  assert.deepEqual(
    await send([
      ["authorization", "Bearer " + api],
      ["accept", "*/*"],
    ]),
    {
      authorization: "Bearer real-api",
      accept: "*/*",
    },
  );
  assert.deepEqual(await send([["x-api-key", api]]), { "x-api-key": "real-api" });
  // git and curl -u send it packed.
  assert.deepEqual(await send([["authorization", "Basic " + btoa("me:" + api)]]), {
    authorization: "Basic " + btoa("me:real-api"),
  });
  const bearer = [["authorization", "Bearer " + api]];
  await assert.rejects(send(bearer, "https://other.test/"), /`api` does not name `other.test`/);
  await assert.rejects(send(bearer, "http://api.test/"), /HTTPS alone/);
  await assert.rejects(send(bearer, "https://api.test:8443/"), /without port 8443/);
  await assert.rejects(send([["authorization", api + " " + other]]), /`other` does not name/);
  // Where others could read it.
  await assert.rejects(send([["x-title", api]]), /`x-title` is not one/);
  await assert.rejects(send([], at + "?key=" + api), /never in an address/);
  await assert.rejects(send([], at + "?key=" + api.replace("masked-", "masked%2D")), /never in an/);
});

test("a value that comes back is masked again, wherever the answer is cut", async () => {
  const used = [{ value: "real-api", standIn: "MASKED" }];
  const said = "real-real-api, real-ap and real-api";
  const expected = "real-MASKED, real-ap and MASKED";
  assert.equal(remask(said, used), expected);
  for (let size = 1; size <= said.length; size++) {
    const stream = new ReadableStream({
      start(controller) {
        for (let at = 0; at < said.length; at += size)
          controller.enqueue(bytes(said.slice(at, at + size)));
        controller.close();
      },
    });
    assert.equal(await new Response(stream.pipeThrough(remasking(used))).text(), expected);
  }
  // What cannot be the start of a value is not held back.
  const { readable, writable } = remasking(used);
  writable.getWriter().write(bytes("data: 1\n\nrea"));
  const { value } = await readable.getReader().read();
  assert.equal(new TextDecoder().decode(value), "data: 1\n\n");
});

test("requests are read whole, however they arrive, and one of unsure length is refused", () => {
  const two =
    "POST /a HTTP/1.1\r\nHost: api.test\r\nTransfer-Encoding: chunked\r\n\r\n" +
    "5;x=1\r\nhello\r\n6\r\n there\r\n0\r\n\r\n" +
    "POST /b HTTP/1.1\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc";
  for (const size of [1, 7, 1000]) {
    const requests = new Requests();
    const read = [];
    for (let at = 0; at < two.length; at += size) {
      requests.push(bytes(two.slice(at, at + size)));
      for (let request; (request = requests.next());)
        read.push([request.target, new TextDecoder().decode(request.body), request.close]);
    }
    assert.deepEqual(read, [
      ["/a", "hello there", false],
      ["/b", "abc", true],
    ]);
  }
  const refused = (text) => () => {
    const requests = new Requests();
    requests.push(bytes(text + "\r\n\r\n"));
    requests.next();
  };
  const post = "POST / HTTP/1.1\r\n";
  assert.throws(refused(post + "Content-Length: 3\r\nTransfer-Encoding: chunked"), /length/);
  assert.throws(refused(post + "Content-Length: 3\r\nContent-Length: 4"), /length/);
  assert.throws(refused(post + "Content-Length : 3"), /header/);
  assert.throws(refused("PRI * HTTP/2.0"), /not an HTTP\/1.1 request/);
});

/** The gateway, with TCP in place of the guest's network, and curl as the program in it. */
async function guest(t, fetch) {
  const kit = secrets();
  const { pem, backend } = await guestGateway({ ...kit, masked: () => kit.masked, fetch });
  const dir = await mkdtemp(join(tmpdir(), "gateway-"));
  const ca = join(dir, "ca.pem");
  await writeFile(ca, pem);
  const ports = {};
  const servers = [80, 443].map((port) =>
    createServer((socket) => {
      const connection = backend.connect(
        { host: "api.test", port },
        {
          onConnect() {},
          onData: (data) => socket.write(data),
          onEnd: () => socket.end(),
          onDrain() {},
          onClose() {},
        },
      );
      socket.on("data", (data) => connection.write(new Uint8Array(data)));
      socket.on("end", () => connection.end());
      socket.on("error", () => connection.destroy());
    }),
  );
  for (const [i, server] of servers.entries()) {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    ports[[80, 443][i]] = server.address().port;
  }
  t.after(() => {
    for (const server of servers) server.close();
    return rm(dir, { recursive: true });
  });
  const curl = async (...args) => {
    const input = args[0]?.input === undefined ? "" : args.shift().input;
    const to = [80, 443].flatMap((port) =>
      ["--connect-to", `::${port}:127.0.0.1:${ports[port]}`].map((part) =>
        part.replace(/^::(\d+):/, `api.test:$1:`),
      ),
    );
    const asked = run("curl", ["-sS", "--noproxy", "*", "--cacert", ca, ...to, ...args]);
    asked.child.stdin.end(input);
    return (await asked).stdout;
  };
  return { ...kit, backend, curl };
}

test("curl sends a stand-in, the server gets the value, and curl never sees it", async (t) => {
  const seen = [];
  const { api, curl, backend } = await guest(
    t,
    async (url, { headers, body, method, redirect }) => {
      const sent = Object.fromEntries(headers);
      seen.push({ url, method, redirect, sent, body: body && new TextDecoder().decode(body) });
      if (url.endsWith("/moved")) return { type: "opaqueredirect" };
      return new Response("you sent " + sent.authorization, {
        headers: { "x-echo": sent.authorization ?? "" },
      });
    },
  );
  const bearer = ["-H", "Authorization: Bearer " + api];
  const large = JSON.stringify({ text: "x".repeat(300_000), stays: api });
  const answer = await curl(
    { input: large },
    "-i",
    ...bearer,
    "-H",
    "Expect: 100-continue",
    "--data-binary",
    "@-",
    "https://api.test/v1?q=1",
  );
  assert.match(answer, /^HTTP\/1.1 100 Continue/);
  assert.match(answer, new RegExp("x-echo: Bearer " + api));
  assert.match(answer, new RegExp("you sent Bearer " + api));
  assert.ok(!answer.includes("real-api"));
  assert.deepEqual(
    [seen[0].url, seen[0].method, seen[0].redirect, seen[0].sent.authorization],
    ["https://api.test/v1?q=1", "POST", "manual", "Bearer real-api"],
  );
  assert.equal(seen[0].body, large, "a stand-in in the body stays one");
  assert.equal(seen[0].sent["user-agent"], undefined);

  // Two on one connection, then what is not sent at all.
  const both = await curl(...bearer, "https://api.test/1", "https://api.test/2");
  assert.equal(both.split("you sent").length, 3);
  const before = seen.length;
  assert.match(await curl(...bearer, "http://api.test/"), /Not sent: .*HTTPS alone/);
  assert.match(await curl("-H", "X-Title: " + api, "https://api.test/"), /Not sent: .*x-title/);
  assert.match(await curl("https://api.test/?key=" + api), /Not sent: .*never in an address/);
  assert.equal(seen.length, before);
  assert.match(await curl(...bearer, "https://api.test/moved"), /redirect/);

  await assert.rejects(backend.lookup("example.com"), { code: "ENOTFOUND" });
  await assert.rejects(backend.lookup("api.test.example.com"), { code: "ENOTFOUND" });
  assert.deepEqual(await backend.lookup("API.test"), ["203.0.113.1"]);
});

test("nothing answers for a host no masked secret names", async () => {
  const { reveal, masked } = secrets();
  let list = masked;
  const { backend } = await guestGateway({ masked: () => list, reveal });
  const outcome = (host, port) =>
    new Promise((resolve) =>
      backend.connect(
        { host, port },
        {
          onConnect: () => resolve("open"),
          onEnd() {},
          onData() {},
          onClose: (error) => resolve(error?.code),
        },
      ),
    );
  const [address] = await backend.lookup("api.test");
  assert.equal(await outcome(address, 443), "open");
  assert.equal(await outcome(address, 22), "ECONNREFUSED");
  assert.equal(await outcome("93.184.216.34", 443), "ECONNREFUSED");
  // Taken back while the guest runs.
  list = [];
  assert.equal(await outcome(address, 443), "ECONNREFUSED");
});
