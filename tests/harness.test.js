import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  agentOptions,
  recent,
  reported,
  runTurn,
  startCorduroy,
  workbenchAgent,
} from "../src/lib/harness.js";
import { generateWithPlanning } from "../src/lib/model-planning.js";
import { parseCompletion, visiblePrefix, callStart, callEnd } from "../src/lib/model-protocol.js";
import { journalCommit, logHeader } from "../src/lib/session-journal.js";
import { Workspace } from "../src/lib/workspace-tools.js";
import { defaults, initialFiles, makeRequest } from "../src/lib/workbench.js";

await startCorduroy(
  await readFile(new URL("../src/lib/corduroy/corduroy_web_bg.wasm", import.meta.url)),
);
const wrapped = (calls) => callStart + calls + callEnd;
const later = () => new Promise((resolve) => setTimeout(resolve, 1));

/**
 * The workbench's agent over a scripted model: `generate(request, signal, live)` answers each
 * request as the browser's worker would, and `execute(call)` does each tool call.
 */
function workbench({
  generate,
  execute = () => assert.fail("no tool call expected"),
  settings = defaults,
  file = null,
  modelType,
  model,
  events,
}) {
  const controller = new AbortController();
  const request = makeRequest(file, settings, modelType);
  const { max_seconds, max_output_tokens } = settings;
  const turn = {
    ...request,
    modelType,
    signal: controller.signal,
    deadline: max_seconds === undefined ? Infinity : performance.now() + max_seconds * 1000,
    usage: max_output_tokens !== undefined,
    generate: async (asked, signal, live) => generate(asked, signal, live),
  };
  const commits = [];
  const agent = workbenchAgent({
    options: { ...agentOptions(settings), ...(model && { model }) },
    turn: () => turn,
    execute,
    events,
    store: { commit: (batch) => commits.push(batch) },
  });
  const run = (prompt) => runTurn(agent, prompt, controller.signal, settings);
  return { agent, controller, commits, run };
}

const payloads = (agent, topic) =>
  agent
    .events()
    .filter((event) => event.topic === topic)
    .map((event) => event.payload);

test("a private planning pass precedes a write and stays out of the tool-result conversation", async () => {
  const files = initialFiles();
  const workspace = new Workspace(files);
  const prompt = "Create hello.txt containing hello.";
  const draft = "Write hello to hello.txt.";
  const passes = [];
  const reports = [];
  const { run } = workbench({
    file: files[1],
    settings: { ...defaults, planBeforeActing: true },
    execute: (call) => workspace.execute(call),
    generate: (input) =>
      generateWithPlanning(
        input,
        (pass, stream) => {
          passes.push(stream);
          if (!stream) {
            assert.deepEqual(pass.tools, []);
            assert.ok(pass.messages[0].content.includes(files[1].text));
            assert.deepEqual(pass.messages.at(-1), { role: "user", content: prompt });
            assert.equal(pass.max_tokens, undefined);
            return draft + "<|im_end|>";
          }
          if (pass.messages.at(-1).role === "tool") {
            assert.ok(!JSON.stringify(pass.messages).includes(draft));
            return "Created hello.txt.";
          }
          assert.ok(pass.messages.some((m) => m.role === "assistant" && m.content.includes(draft)));
          assert.equal(pass.max_tokens, defaults.maxTokens);
          assert.equal(pass.tools.length, 4);
          return wrapped('[write(path="hello.txt", content="hello")]');
        },
        (type) => reports.push(type),
      ),
  });

  assert.equal(await run(prompt), "Created hello.txt.");
  assert.deepEqual(passes, [false, true, true]);
  assert.deepEqual(reports, ["plan.start", "plan.complete"]);
  assert.equal(files.at(-1).text, "hello");
});

test("planning is opt-in and a draft tool call cannot become an action", async () => {
  assert.equal(makeRequest(null, defaults).settings.planningPrompt, undefined);
  const unsafeDraft = wrapped('[write(path="draft.txt", content="draft")]');
  for (const enabled of [false, true]) {
    const passes = [];
    const { system, settings } = makeRequest(initialFiles()[0], {
      ...defaults,
      attachFile: false,
      planBeforeActing: enabled,
      maxTokens: 64,
    });
    const input = {
      ...settings,
      messages: [
        { role: "system", content: system },
        { role: "user", content: "Say hello" },
      ],
    };
    const output = await generateWithPlanning(
      input,
      (pass, stream) => {
        passes.push(stream);
        if (!stream) {
          assert.ok(!pass.messages[0].content.includes("Selected workspace file"));
          assert.equal(pass.max_tokens, 64);
          return unsafeDraft;
        }
        assert.deepEqual(pass.messages, input.messages);
        return "Hello.";
      },
      () => {},
    );
    assert.equal(output, "Hello.");
    assert.deepEqual(passes, enabled ? [false, true] : [true]);
  }
});

test("a step's asynchronous tools are done one at a time, in the order the model asked", async () => {
  const workspace = new Workspace(initialFiles());
  const calls = [];
  const listing = JSON.stringify({ exitCode: 0, stdout: "note.txt\n", stderr: "" });
  let requests = 0;
  const { agent, run } = workbench({
    settings: { ...defaults, max_turns: 2 },
    execute: async (call) => {
      await later();
      calls.push(call.name);
      if (call.name === "bash") {
        assert.equal(call.arguments.command, "ls -la");
        assert.equal(await workspace.read("note.txt"), "two");
        return listing;
      }
      return workspace.execute(call);
    },
    generate: ({ messages }) => {
      if (++requests === 1)
        return wrapped(
          '[write(path="note.txt", content="one"), edit(path="note.txt", oldText="one", newText="two"), bash(command="ls -la"), read(path="note.txt")]',
        );
      assert.deepEqual(
        messages.filter((message) => message.role === "tool").map((m) => m.content),
        ["Saved /workspace/note.txt", "Saved /workspace/note.txt", listing, "two"],
      );
      return "Done.";
    },
  });

  assert.equal(await run("Update the notes"), "Done.");
  assert.equal(requests, 2);
  assert.deepEqual(calls, ["write", "edit", "bash", "read"]);
  assert.equal(payloads(agent, "tool/start").length, 4);
  assert.equal(payloads(agent, "tool/result").length, 4);
});

test("tool errors return to the model and repeated calls hit Corduroy's turn limit", async () => {
  let requests = 0;
  const { run } = workbench({
    execute: (call) => new Workspace([]).execute(call),
    generate: ({ messages }) => {
      if (requests++) assert.match(messages.at(-1).content, /inside \/workspace/);
      return wrapped('[read(path="../outside")]');
    },
  });

  await assert.rejects(run("Read outside"), /Turn limit reached/);
  assert.equal(requests, defaults.max_turns);
});

test("a refused tool call reaches the model and the journal as a failure, not a success", async () => {
  const { agent, run } = workbench({
    execute: () => {
      throw new Error("The active session journal is append-only: .corduroy/log.jsonl");
    },
    generate: ({ messages }) =>
      messages.at(-1).role === "tool"
        ? "Could not write it."
        : wrapped('[write(path=".corduroy/log.jsonl", content="x")]'),
  });

  assert.equal(await run("Tamper with the journal"), "Could not write it.");
  const results = payloads(agent, "tool/result");
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].output, "The active session journal is append-only: .corduroy/log.jsonl");
});

test("a long tool result is cut by Corduroy to the tool's budget before the model sees it", async () => {
  const long = "line of the log\n".repeat(1000);
  let shown;
  const { run } = workbench({
    execute: async () => long,
    generate: ({ messages }) => {
      if (messages.at(-1).role !== "tool") return wrapped('[read(path="notes.md")]');
      shown = messages.at(-1).content;
      return "Read it.";
    },
  });

  await run("Read the notes");
  assert.ok(shown.length < long.length, "the whole result reached the model");
  assert.match(shown, /\[cut: the first \d+ of 16000 bytes/);
});

test("Corduroy applies the configured budget to a single run, including its final answer", async () => {
  for (const max_turns of [0, 2, 7]) {
    let requests = 0;
    let executions = 0;
    const { run } = workbench({
      settings: { ...defaults, max_turns },
      model: "LFM3-1.7B",
      generate: (input) => {
        assert.equal(input.model, "LFM3-1.7B");
        assert.equal(Object.hasOwn(input, "max_turns"), false);
        requests++;
        return requests === 7 ? "Finished." : wrapped('[bash(command="pwd")]');
      },
      execute: async (call) => {
        executions++;
        assert.equal(call.arguments.command, "pwd");
        return "/workspace";
      },
    });
    const result = run("Where am I?");
    if (max_turns === 7) assert.equal(await result, "Finished.");
    else await assert.rejects(result, new RegExp(`Turn limit reached \\(${max_turns}\\)`));
    assert.equal(requests, max_turns);
    assert.equal(executions, Math.min(max_turns, 6));
  }
});

test("the agent's budgets must be whole numbers Corduroy can hold", () => {
  for (const max_turns of [-1, 1.5, 2 ** 32, null])
    assert.throws(
      () => agentOptions({ ...defaults, max_turns }),
      /max_turns must be a whole number/,
    );
  assert.throws(() => agentOptions({ ...defaults, max_seconds: -1 }), /max_seconds/);
  assert.deepEqual(agentOptions({ max_turns: 3, max_seconds: 1.5, max_output_tokens: 0 }), {
    maxTurns: 3,
    maxSeconds: 1.5,
    maxOutputTokens: 0,
  });
});

test("aborting a pending model request prevents tool side effects", async () => {
  let executed = false;
  const { controller, run } = workbench({
    execute: async () => {
      executed = true;
    },
    generate: () => {
      controller.abort();
      return wrapped('[write(path="x", content="x")]');
    },
  });

  await assert.rejects(run("Write x"), { name: "AbortError" });
  assert.equal(executed, false);
});

test("stopping during the first async tool prevents later tools and model requests", async () => {
  const calls = [];
  let requests = 0;
  const { agent, controller, run } = workbench({
    generate: () => {
      requests++;
      return wrapped('[bash(command="ls"),write(path="later",content="x")]');
    },
    execute: async (call) => {
      calls.push(call.name);
      await Promise.resolve();
      controller.abort();
      return "stopped";
    },
  });

  await assert.rejects(run("List, then write"), { name: "AbortError" });
  assert.deepEqual(calls, ["bash"]);
  assert.equal(requests, 1);
  assert.equal(payloads(agent, "run/end").at(-1).status, "stopped");
});

test("streamed protocol markers, literal arguments and partial calls", () => {
  assert.equal(visiblePrefix("hello <|tool_"), "hello ");
  assert.equal(visiblePrefix("hello " + wrapped("[]")), "hello ");
  const call = { name: "read", arguments: { path: "notes.md" } };
  assert.deepEqual(parseCompletion(wrapped(JSON.stringify([call]))).calls, [call]);
  assert.equal(
    parseCompletion(wrapped("[write(path='a', content='it\\'s, ok')]")).calls[0].arguments.content,
    "it's, ok",
  );
  assert.throws(() => parseCompletion(callStart + '[read(path="file")]'), /Incomplete/);
  assert.throws(() => parseCompletion(wrapped("[read(path=other())]")), /Malformed/);
});

test("LFM3 tool calls round trip through Corduroy and the selected model's message format", async () => {
  const files = initialFiles();
  const workspace = new Workspace(files);
  const tool =
    "<tool_call>\n<function=write>\n<parameter=path>\nhi.txt\n</parameter>\n<parameter=content>\nHi!\nHello!\n</parameter>\n</function>\n</tool_call>";
  assert.doesNotMatch(makeRequest(null, defaults, "lfm3").system, /tool_call_start/);
  assert.equal(visiblePrefix("One moment.<tool_ca", "lfm3"), "One moment.");
  assert.throws(() => parseCompletion("<think>Still working. " + tool, "lfm3"), /Incomplete/);
  assert.throws(() => parseCompletion(tool.replace("</tool_call>", ""), "lfm3"), /Incomplete/);
  const { run } = workbench({
    modelType: "lfm3",
    execute: (call) => workspace.execute(call),
    generate: async ({ messages }) => {
      if (messages.at(-1).role === "user") return tool + "<|im_end|>";
      assert.deepEqual(messages.at(-2).tool_calls, [
        {
          type: "function",
          function: { name: "write", arguments: { path: "hi.txt", content: "Hi!\nHello!" } },
        },
      ]);
      assert.equal(messages.at(-1).role, "tool");
      return "Done.<|im_end|>";
    },
  });

  assert.equal(await run("Write a greeting"), "Done.");
  assert.equal(files.at(-1).text, "Hi!\nHello!");
});

test("run output budget counts completed requests and allows their tool results", async () => {
  for (const [max_output_tokens, wanted] of [
    [0, 0],
    [5, 2],
  ]) {
    let requests = 0;
    let executions = 0;
    const { run } = workbench({
      settings: { ...defaults, max_output_tokens },
      generate() {
        requests++;
        return { text: wrapped('[read(path="notes.md")]'), outputTokens: 4 };
      },
      async execute() {
        executions++;
        return "notes";
      },
    });
    await assert.rejects(run("Read"), /output limit/);
    assert.equal(requests, wanted);
    assert.equal(executions, wanted);
  }
});

test("run time budget stops before generation or cuts a pending provider request", async () => {
  const never = () => assert.fail("budget expired");
  await assert.rejects(
    workbench({ settings: { ...defaults, max_seconds: 0 }, generate: never }).run("Hi"),
    /time limit/,
  );
  const pending = (_, signal) =>
    new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  await assert.rejects(
    workbench({ settings: { ...defaults, max_seconds: 0.05 }, generate: pending }).run("Hi"),
    /time limit/,
  );
});

test("the conversation is Corduroy's: a second turn sees the first from the journal", async () => {
  const seen = [];
  const replies = ["First answer.", "Second answer."];
  const { run, commits, agent } = workbench({
    generate: ({ messages }) => {
      seen.push(messages.map((m) => m.role + ":" + m.content));
      return replies.shift();
    },
  });

  await run("one");
  await run("two");
  assert.deepEqual(seen[1].slice(1), ["user:one", "assistant:First answer.", "user:two"]);
  // The journal is the stream's commits, one line each, under the log's header.
  const text = logHeader + commits.map(journalCommit).join("");
  const [header, ...lines] = text.trimEnd().split("\n").map(JSON.parse);
  assert.deepEqual(header, { "corduroy-log": 4 });
  assert.deepEqual(lines.flat(), agent.events());
  assert.ok(lines.some((batch) => batch.length > 1));
});

test("the small model is shown the last turns, whole: each from the person's message", () => {
  const turn = (n) => [
    { role: "user", content: `ask ${n}` },
    { role: "assistant", content: "", tool_calls: [] },
    { role: "tool", content: `result ${n}` },
    { role: "assistant", content: `answer ${n}` },
  ];
  const messages = [1, 2, 3, 4].flatMap(turn);
  const shown = recent(messages, 3);
  assert.equal(shown[0].content, "ask 2");
  assert.equal(shown.length, 12);
  assert.deepEqual(recent(turn(1), 3), turn(1));
});

test("an agent opened again over its events goes on with the same conversation", async () => {
  const first = workbench({ generate: () => "First answer." });
  await first.run("one");
  const events = first.agent.events();
  first.agent.free();
  let seen;
  const again = workbench({
    events,
    settings: { ...defaults, max_turns: 3 },
    generate: ({ messages }) => {
      seen = messages.map((m) => m.content);
      return "Second answer.";
    },
  });

  assert.equal(await again.run("two"), "Second answer.");
  assert.deepEqual(seen.slice(1), ["one", "First answer.", "two"]);
  assert.equal(again.agent.events()[0].id, 1);
  assert.equal(again.agent.events().at(-1).id, again.agent.events().length);
});

test("what the model writes is shown live, and a retry on another device is recorded", async () => {
  const shown = [];
  const { agent, run } = workbench({
    generate: async (_, __, live) => {
      live.piece("lost");
      live.retry(new Error("WebGPU generation failed."));
      live.piece("Hello");
      await later();
      return "Hello";
    },
  });
  agent.watch(null, (piece) => shown.push(piece.type === "text" ? piece.text : piece.type));

  assert.equal(await run("Hi"), "Hello");
  await later();
  assert.deepEqual(shown, ["lost", "restarted", "Hello"]);
  assert.match(payloads(agent, "model/retry")[0].reason, /WebGPU generation failed/);
  assert.equal(payloads(agent, "workbench/stream/delta").length, 0);
});

test("a shell command's exit status is reported beside its result, and the call succeeds", () => {
  const ran = { exitCode: 1, stdout: "", stderr: "no match" };
  assert.deepEqual(reported(ran), {
    content: [{ type: "text", text: JSON.stringify(ran) }],
    returned: { code: 1 },
  });
  // Anything but a command's result is the tool's result as it is.
  assert.equal(reported("# Notes"), "# Notes");
  assert.equal(reported(null), null);
});
