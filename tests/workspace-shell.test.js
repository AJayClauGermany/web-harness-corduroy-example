import assert from "node:assert/strict";
import test from "node:test";
import { Workspace } from "../src/lib/workspace-tools.js";
import { initialFiles } from "../src/lib/workbench.js";

test("file tools and the editor work before the first shell command or after a failed download", async () => {
  const workspace = new Workspace([], async () => {
    throw new Error("offline");
  });
  await workspace.write("notes/message.txt", "hello");
  await assert.rejects(workspace.shell("ls"), /offline/);
  await workspace.execute({
    name: "edit",
    arguments: { path: "notes/message.txt", oldText: "hello", newText: "$&" },
  });
  assert.equal(
    await workspace.execute({ name: "read", arguments: { path: "notes/message.txt" } }),
    "$&",
  );
  assert.deepEqual(workspace.files, [{ name: "notes/message.txt", text: "$&" }]);
  await assert.rejects(workspace.write("../bad", ""), /inside \/workspace/);
});

test("cancelling a shell download prevents command execution", async () => {
  const controller = new AbortController();
  const workspace = new Workspace([], async () => {
    controller.abort();
    return class {
      constructor() {
        assert.fail("cancelled shell started");
      }
    };
  });
  await assert.rejects(workspace.shell("ls", controller.signal), { name: "AbortError" });
});

test("the adapter publishes changed nested files and returns both streams on a nonzero exit", async () => {
  const files = initialFiles();
  const controller = new AbortController();
  const workspace = new Workspace(
    files,
    async () =>
      class {
        constructor(options) {
          assert.equal(options.cwd, "/workspace");
          assert.equal(options.files["/workspace/README.md"], files[0].text);
        }
        fs = {
          mkdir: async () => {},
          exists: async () => true,
          lstat: async () => ({ isDirectory: true }),
          readdirWithFileTypes: async (path) =>
            path === "/workspace/"
              ? [
                  { name: "report", isDirectory: true },
                  { name: "loop", isSymbolicLink: true },
                ]
              : [{ name: "result.txt", isFile: true }],
          readFile: async (path) => {
            assert.equal(path, "/workspace/report/result.txt");
            return "partial";
          },
        };
        async exec(command, options) {
          assert.equal(command, "ls -la");
          assert.equal(options.signal, controller.signal);
          return { exitCode: 1, stdout: "partial", stderr: "failed", env: { HOME: "/" } };
        }
      },
  );
  const output = await workspace.execute(
    { name: "bash", arguments: { command: "ls-la" } },
    controller.signal,
  );
  assert.deepEqual(JSON.parse(output), { exitCode: 1, stdout: "partial", stderr: "failed" });
  assert.deepEqual(files, [{ name: "report/result.txt", text: "partial" }]);
});

// Run against the matching browser distribution when installed locally.
const modulePath = process.env.JUST_BASH_MODULE ?? "just-bash/browser";
let Bash;
try {
  ({ Bash } = await import(modulePath));
} catch (error) {
  if (
    process.env.JUST_BASH_MODULE ||
    error.code !== "ERR_MODULE_NOT_FOUND" ||
    !error.message.includes("package 'just-bash'")
  )
    throw error;
}

test(
  "Just Bash commands and file tools share a session filesystem",
  { skip: !Bash && "requires a local Just Bash browser distribution" },
  async () => {
    const workspace = new Workspace(initialFiles(), async () => Bash);
    await workspace.write("before.txt", "before first shell");
    assert.match((await workspace.shell("ls -la")).stdout, /before\.txt/);
    assert.match((await workspace.shell("ls-la")).stdout, /README\.md/);
    const tools = await workspace.execute({
      name: "bash",
      arguments: {
        command:
          "mkdir -p report && grep -i corduroy README.md | head -n 1 > report/result.txt && cat report/result.txt",
      },
    });
    const { exitCode, stdout, stderr } = JSON.parse(tools);
    assert.equal(exitCode, 0);
    assert.equal(stderr, "");
    assert.match(stdout, /Corduroy/);
    assert.equal(await workspace.read("report/result.txt"), stdout);
    assert.ok(workspace.files.some((f) => f.name === "report/result.txt" && f.text === stdout));
    await workspace.write("report/result.txt", "updated");
    const failure = await workspace.shell("cat report/result.txt missing");
    assert.notEqual(failure.exitCode, 0);
    assert.equal(failure.stdout, "updated");
    assert.match(failure.stderr, /missing/);
    assert.notEqual((await workspace.shell("command -v curl")).exitCode, 0);
    await workspace.shell("rm -rf /workspace/*");
    assert.equal(workspace.files.length, 0);
    const next = new Workspace(initialFiles(), async () => Bash);
    assert.match((await next.shell("ls")).stdout, /README\.md/);
  },
);
