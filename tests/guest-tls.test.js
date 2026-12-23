import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import tls from "node:tls";
import { promisify } from "node:util";
import { guestAuthority, TlsServer } from "../src/lib/guest-tls.js";

const run = promisify(execFile);
const authority = await guestAuthority();

/** A TCP server that speaks TLS as the page does to the guest, and answers with `reply`. */
async function serve(reply, certify = authority.certify) {
  const errors = [];
  const server = createServer((socket) => {
    const secure = new TlsServer({
      certify,
      send: (bytes) => socket.writable && socket.write(bytes),
      onData: (bytes) => reply(bytes, secure),
      onEnd: (error) => {
        if (error) errors.push(error.message);
        socket.end();
      },
    });
    socket.on("data", (bytes) => secure.receive(new Uint8Array(bytes)));
    socket.on("error", () => {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: server.address().port, errors, close: () => server.close() };
}
const connect = (port, more) =>
  new Promise((resolve, reject) => {
    const options = { port, host: "127.0.0.1", servername: "api.test", ca: authority.pem, ...more };
    const socket = tls.connect(options, () => resolve(socket));
    socket.once("error", reject);
  });

test("a client that trusts the guest's authority is answered, either way of agreeing keys", async () => {
  const { port, errors, close } = await serve((bytes, secure) => secure.write(bytes));
  for (const ecdhCurve of ["X25519", "P-256"]) {
    const socket = await connect(port, { ecdhCurve, ALPNProtocols: ["h2", "http/1.1"] });
    assert.deepEqual([socket.authorized, socket.alpnProtocol], [true, "http/1.1"]);
    // More than one record either way.
    const sent = Buffer.alloc(100_000, "corduroy ");
    socket.write(sent);
    const back = [];
    let size = 0;
    for await (const chunk of socket) {
      back.push(chunk);
      if ((size += chunk.length) === sent.length) break;
    }
    assert.ok(Buffer.concat(back).equals(sent));
  }
  close();
  assert.deepEqual(errors, []);
});

test("nobody else trusts it, and a name it does not serve is refused", async () => {
  const { port, close } = await serve(
    () => {},
    async (name) => {
      if (name !== "api.test") throw new Error("no");
      return authority.certify(name);
    },
  );
  await assert.rejects(connect(port, { ca: undefined }), /self.signed|unable to/i);
  await assert.rejects(connect(port, { servername: "other.test" }), /alert/);
  await assert.rejects(connect(port, { maxVersion: "TLSv1.2" }), /alert/);
  close();
});

test("curl and openssl's strictest check take the certificate, and openssl may renew keys", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "guest-tls-"));
  t.after(() => rm(dir, { recursive: true }));
  const ca = join(dir, "ca.pem");
  await writeFile(ca, authority.pem);
  const { port, errors, close } = await serve((bytes, secure) => {
    const said = new TextDecoder().decode(bytes);
    secure.write(new TextEncoder().encode("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n" + said));
    if (!said.startsWith("wait")) secure.end();
  });
  t.after(close);
  const url = `https://api.test:${port}/x`;
  const args = ["-sS", "--noproxy", "*", "--resolve", `api.test:${port}:127.0.0.1`, "--cacert", ca];
  const { stdout } = await run("curl", [...args, url]);
  assert.match(stdout, /^GET \/x HTTP\/1.1/);

  const asked =
    "s_client -servername api.test -verify_hostname api.test -x509_strict -verify_return_error";
  const client = run("openssl", [
    ...asked.split(" "),
    "-connect",
    "127.0.0.1:" + port,
    "-CAfile",
    ca,
  ]);
  client.child.stdin.write("wait\n");
  setTimeout(() => client.child.stdin.write("K\n"), 300);
  setTimeout(() => client.child.stdin.write("after\n"), 600);
  const { stdout: said, stderr } = await client;
  assert.match(said, /Verify return code: 0/);
  assert.match(stderr, /KEYUPDATE/);
  assert.match(said, /\nafter/);
  assert.deepEqual(errors, []);
});
