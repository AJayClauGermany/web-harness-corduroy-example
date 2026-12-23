import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Agent, startCorduroy } from "../src/lib/harness.js";
import { journalCommit, logEvent, logHeader, recordWorkbench } from "../src/lib/session-journal.js";
import { Workspace } from "../src/lib/workspace-tools.js";

await startCorduroy(
  await readFile(new URL("../src/lib/corduroy/corduroy_web_bg.wasm", import.meta.url)),
);

/** An agent whose commits are written to a journal's text, as the session's are. */
function journaled() {
  const journal = { text: logHeader };
  const agent = new Agent({
    provider: { complete: () => Promise.reject(new Error("no model here")) },
    store: { commit: (batch) => (journal.text += journalCommit(batch)) },
  });
  return { agent, journal };
}

test("the workbench's own events are the workbench extension's, one commit a line", () => {
  const { agent, journal } = journaled();
  recordWorkbench(agent, "harness", "process.start", "Opened the journal.", {
    payload: '{"program":"corduroy-workbench"}',
  });
  recordWorkbench(agent, "files", "file.open", "line one\nline two", { stage: 1 });

  const [version, opened, backends, ...commits] = journal.text
    .trimEnd()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(version, { "corduroy-log": 4 });
  // The agent starts its main session as it opens: Corduroy's own first commit.
  assert.deepEqual(
    opened.map((event) => event.topic),
    ["session/start"],
  );
  // Then the plugin that gives it its secrets, plugged in beside the loop.
  assert.deepEqual(
    backends.map(({ topic, payload }) => [topic, payload.plugin]),
    [["plugin/activated", "corduroy-backends"]],
  );
  assert.equal(commits.length, 2);
  const [started] = commits[0];
  assert.equal(started.id, 3);
  assert.equal(started.source, "plugin:workbench");
  assert.equal(started.topic, "workbench/process/start");
  assert.equal(started.session, null);
  assert.deepEqual(started.payload, {
    panel: "harness",
    name: "process.start",
    detail: "Opened the journal.",
    payload: '{"program":"corduroy-workbench"}',
  });
  assert.equal(commits[1][0].payload.detail, "line one\nline two");
  assert.deepEqual([...opened, ...backends, ...commits.flat()], agent.events());
});

test("the session log shows the workbench's events as recorded and Corduroy's by topic", () => {
  const { agent } = journaled();
  recordWorkbench(agent, "model", "model.load", "Loading.", { stage: 2 });
  agent.record("plugin:other", [{ topic: "other/said", payload: { text: "hi" } }]);
  const [own, other] = agent.events().slice(-2);

  const mine = logEvent(own, 7, own.time - 1500);
  assert.equal(mine.own, true);
  assert.deepEqual(mine.shown, {
    id: 7,
    time: 1500,
    source: "model",
    name: "model.load",
    detail: "Loading.",
    stage: 2,
    payload: undefined,
  });
  const theirs = logEvent(other, 8, 0);
  assert.equal(theirs.own, false);
  assert.equal(theirs.shown.name, "other/said");
  assert.equal(theirs.shown.source, "harness");
  assert.deepEqual(JSON.parse(theirs.shown.payload), { text: "hi" });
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
  journal.text += journalCommit([{ id: 1, topic: "workbench/file/open", payload: {} }]);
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
