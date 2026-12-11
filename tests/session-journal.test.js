import assert from "node:assert/strict";
import test from "node:test";
import { nativeJournalCommit, journalLine, logHeader } from "../src/lib/session-journal.js";
import { Workspace } from "../src/lib/workspace-tools.js";

test("the JSONL stream stores startup and every individual browser event", () => {
  const events = [
    {
      id: 1,
      source: "harness",
      name: "process/start",
      payload: '{"program":"corduroy-workbench"}',
    },
    { id: 2, source: "model", name: "stream.delta", detail: "line one\nline two", stage: 3 },
    { id: 3, source: "model", name: "stream.delta", detail: "next" },
  ];
  const text =
    logHeader + events.map((event) => journalLine(event, "demo", 1000 + event.id)).join("");
  const [version, ...commits] = text.trimEnd().split("\n").map(JSON.parse);
  assert.deepEqual(version, { "corduroy-log": 4 });
  assert.equal(commits.length, 3);
  assert.deepEqual(commits[0], [
    {
      id: 1,
      time: 1001,
      session: null,
      source: "harness",
      cause: null,
      topic: "process/start",
      payload: { program: "corduroy-workbench" },
    },
  ]);
  assert.equal(commits[1][0].payload.detail, "line one\nline two");
  assert.equal(commits[2][0].topic, "workbench/stream/delta");
  assert.equal(commits[2][0].session, "demo");
});

test("native commits retain batch boundaries, sources and causal links across intervening browser events", () => {
  const ids = new Map();
  const base = { time: 1000, session: "main", source: "harness", cause: null, payload: "{}" };
  const start = nativeJournalCommit([{ ...base, id: 1, topic: "run/start" }], ids, 6, 1000);
  assert.equal(start[0].id, 6);
  const batch = nativeJournalCommit(
    [
      { ...base, id: 2, cause: 1, topic: "tool/start" },
      {
        ...base,
        id: 3,
        cause: 2,
        source: "environment",
        topic: "tool/result",
        payload: '{"output":"done"}',
      },
    ],
    ids,
    10,
    1001,
  );
  assert.deepEqual(
    batch.map(({ id, cause }) => [id, cause]),
    [
      [10, 6],
      [11, 10],
    ],
  );
  assert.equal(batch[1].source, "environment");
  assert.deepEqual(batch[1].payload, { output: "done" });
  assert.equal(batch[1].session, "main");
});

test("the editor, file tools and shell share the live journal across refreshes and moves", async () => {
  const journal = { name: ".corduroy/log.jsonl", text: logHeader };
  const files = [{ name: "README.md", text: "notes" }, journal];
  const contents = new Map();
  const dirs = new Set(["/workspace"]);
  const fs = {
    mkdir: async (path) => dirs.add(path),
    exists: async (path) => contents.has(path) || dirs.has(path),
    lstat: async (path) => {
      if (!contents.has(path) && !dirs.has(path)) throw new Error("ENOENT");
      return { isFile: contents.has(path), isDirectory: dirs.has(path) };
    },
    rm: async (path) => contents.delete(path),
    readFile: async (path) => contents.get(path),
    writeFile: async (path, text) => contents.set(path, text),
    readdirWithFileTypes: async (path) =>
      [...contents.keys(), ...dirs]
        .filter(
          (name) =>
            name.startsWith(path) && name !== path && !name.slice(path.length).includes("/"),
        )
        .map((name) => ({
          name: name.slice(path.length),
          isFile: contents.has(name),
          isDirectory: dirs.has(name),
        })),
  };
  const workspace = new Workspace(
    files,
    async () =>
      class {
        constructor({ files }) {
          for (const [path, text] of Object.entries(files)) contents.set(path, text);
        }
        fs = fs;
        async exec(command) {
          const path = "/workspace/" + journal.name;
          const stdout = contents.get(path);
          if (command === "tamper") contents.set(path, "changed");
          return { exitCode: 0, stdout, stderr: "" };
        }
      },
    undefined,
    journal,
  );
  assert.equal((await workspace.shell("read")).stdout, logHeader);
  journal.text += journalLine(
    { id: 1, source: "files", name: "file.open", detail: "notes" },
    "demo",
    1000,
  );
  assert.equal((await workspace.shell("read")).stdout, journal.text);
  workspace.checkJournalPath("logs/new.jsonl");
  journal.name = "logs/new.jsonl";
  assert.equal((await workspace.shell("read")).stdout, journal.text);
  assert.equal(contents.has("/workspace/.corduroy/log.jsonl"), false);
  assert.throws(() => workspace.checkJournalPath("README.md"), /conflicts/);
  assert.throws(() => workspace.checkJournalPath("README.md/log"), /conflicts/);
  assert.throws(() => workspace.checkJournalPath("logs"), /conflicts/);
  await assert.rejects(
    workspace.execute({ name: "write", arguments: { path: journal.name, content: "overwrite" } }),
    /append-only/,
  );
  await assert.rejects(workspace.shell("tamper"), /append-only/);
  assert.equal((await workspace.shell("read")).stdout, journal.text);
  assert.equal(files.at(-1), journal);
  assert.equal(await workspace.read(journal.name), journal.text);
});
