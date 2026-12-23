import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Linux, linuxProblem, linuxShell, untar } from "../src/lib/linux.js";

test("a page says why it cannot run Linux", () => {
  const able = { location: { protocol: "https:" }, WebAssembly: { Suspending() {} } };
  assert.equal(linuxProblem(able), "");
  assert.match(linuxProblem({ ...able, location: { protocol: "file:" } }), /over HTTP/);
  assert.match(linuxProblem({ ...able, WebAssembly: {} }), /JSPI/);
});

test("an archive is read back by name, long names and empty files with it", () => {
  const dir = mkdtempSync(join(tmpdir(), "untar-"));
  try {
    const long = "d".repeat(90) + "/" + "f".repeat(120);
    mkdirSync(join(dir, "d".repeat(90)));
    writeFileSync(join(dir, long), "long");
    writeFileSync(join(dir, "empty"), "");
    writeFileSync(join(dir, "é"), "x".repeat(513));
    const files = untar(
      execFileSync("tar", ["--format=gnu", "-cf", "-", long, "empty", "é"], { cwd: dir }),
    );
    const text = (name) => new TextDecoder().decode(files.get(name));
    assert.deepEqual([...files.keys()], [long, "empty", "é"]);
    assert.deepEqual([text(long), text("empty"), text("é").length], ["long", "", 513]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

/** A guest played by `answer(message)`; a command it gives nothing for goes on running. */
function guest(answer) {
  const sent = [];
  const worker = {
    postMessage(message) {
      sent.push(message);
      const value =
        message.type === "boot"
          ? { shell: "bash" }
          : answer(message, (value) => say(message.id, value));
      if (value) say(message.id, value);
    },
    terminate() {},
  };
  const say = (id, value) => queueMicrotask(() => worker.onmessage({ data: { id, value } }));
  return { sent, worker, say };
}
const done = { stdout: "", stderr: "", exitCode: 0 };

test("a stopped or overlong command keeps what it wrote and says why it ended", async () => {
  let running;
  const { sent, worker, say } = guest((message) => {
    if (message.type === "end") {
      say(message.of, { stdout: "so far\n", stderr: "", exitCode: 137, ended: "stop" });
      return undefined;
    }
    if (!message.limit) return done;
    if (message.args[1] === "slow") return { ...done, exitCode: 137, ended: "limit" };
    running();
    return undefined;
  });
  const Shell = linuxShell(new Linux({ base: "/linux/", worker }));
  const shell = new Shell({ files: { "/workspace/a": "text" } });
  assert.match((await shell.exec("slow")).stderr, /^Stopped after 120 seconds/);
  assert.equal(sent.find((message) => message.input === "text").args.at(-1), "/workspace/a");

  const controller = new AbortController();
  const started = new Promise((resolve) => (running = resolve));
  const result = shell.exec("forever", { signal: controller.signal });
  await started;
  controller.abort();
  assert.deepEqual(await result, {
    stdout: "so far\n",
    stderr: "Stopped, with everything it had started.",
    exitCode: 130,
  });
});

test("a guest that stops fails what was waiting on it, and whatever is asked next", async () => {
  const { worker } = guest(() => undefined);
  let lost;
  const linux = new Linux({ base: "/", worker, onLost: (why) => (lost = why) });
  await linux.ready;
  const waiting = linux.run({ file: "sh", args: [] });
  worker.onmessage({ data: { type: "exited", reason: "panic" } });
  await assert.rejects(waiting, /Linux stopped. panic/);
  await assert.rejects(linux.run({ file: "sh", args: [] }), /Linux stopped/);
  assert.equal(lost, "Linux stopped. panic");
});
