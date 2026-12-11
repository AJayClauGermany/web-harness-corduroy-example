import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runHarness } from "../src/lib/harness.js";
import { generateWithPlanning } from "../src/lib/model-planning.js";
import { parseCompletion, visiblePrefix, callStart, callEnd } from "../src/lib/model-protocol.js";
import { Workspace } from "../src/lib/workspace-tools.js";
import { defaults, initialFiles, makeRequest } from "../src/lib/workbench.js";

const module = await WebAssembly.compile(
  await readFile(new URL("../src/lib/wasm/corduroy.wasm", import.meta.url)),
);
const request = makeRequest([{ role: "user", content: "Update the notes" }], null, defaults);
const wrapped = (calls) => callStart + calls + callEnd;

test("a private planning pass precedes a write and stays out of the tool-result conversation", async () => {
  const files = initialFiles();
  const workspace = new Workspace(files);
  const user = { role: "user", content: "Create hello.txt containing hello." };
  const planned = makeRequest([user], files[1], { ...defaults, planBeforeActing: true });
  const draft = "Write hello to hello.txt.";
  const passes = [];
  const events = [];
  const answer = await runHarness(module, planned, {
    signal: new AbortController().signal,
    execute: (call) => workspace.execute(call),
    generate: (input) =>
      generateWithPlanning(
        input,
        (pass, stream) => {
          passes.push(stream);
          if (!stream) {
            assert.deepEqual(pass.tools, []);
            assert.ok(pass.messages[0].content.includes(files[1].text));
            assert.deepEqual(pass.messages.at(-1), user);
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
        (type) => events.push(type),
      ),
  });
  assert.deepEqual(passes, [false, true, true]);
  assert.deepEqual(events, ["plan.start", "plan.complete"]);
  assert.equal(files.at(-1).text, "hello");
  assert.equal(answer, "Created hello.txt.");
});

test("planning is opt-in and a draft tool call cannot become an action", async () => {
  assert.equal(request.planningPrompt, undefined);
  const unsafeDraft = wrapped('[write(path="draft.txt", content="draft")]');
  for (const enabled of [false, true]) {
    const passes = [];
    const input = makeRequest([{ role: "user", content: "Say hello" }], initialFiles()[0], {
      ...defaults,
      attachFile: false,
      planBeforeActing: enabled,
      maxTokens: 64,
    });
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

test("Corduroy waits for a batch of asynchronous tools in order within one model turn", async () => {
  const workspace = new Workspace(initialFiles());
  const events = [];
  const calls = [];
  const listing = JSON.stringify({ exitCode: 0, stdout: "note.txt\n", stderr: "" });
  let requests = 0;
  const answer = await runHarness(module, request, {
    signal: new AbortController().signal,
    max_turns: 2,
    execute: async (call) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      calls.push(call.name);
      if (call.name === "bash") {
        assert.equal(call.arguments.command, "ls -la");
        assert.equal(await workspace.read("note.txt"), "two");
        return listing;
      }
      return workspace.execute(call);
    },
    onEvent: (event) => events.push(event.topic),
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
  assert.equal(answer, "Done.");
  assert.equal(requests, 2);
  assert.deepEqual(calls, ["write", "edit", "bash", "read"]);
  assert.equal(events.filter((e) => e === "tool/start").length, 4);
  assert.equal(events.filter((e) => e === "tool/result").length, 4);
});

test("tool errors return to the model and repeated calls hit Corduroy's turn limit", async () => {
  let requests = 0;
  await assert.rejects(
    runHarness(module, request, {
      signal: new AbortController().signal,
      execute: (call) => new Workspace([]).execute(call),
      generate: ({ messages }) => {
        if (requests++) assert.match(messages.at(-1).content, /inside \/workspace/);
        return wrapped('[read(path="../outside")]');
      },
    }),
    /turn limit/,
  );
  assert.equal(requests, defaults.max_turns);
});

test("a refused tool call reaches the model and the journal as a failure, not a success", async () => {
  const commits = [];
  const answer = await runHarness(module, request, {
    signal: new AbortController().signal,
    execute: () => {
      throw new Error("The active session journal is append-only: .corduroy/log.jsonl");
    },
    generate: ({ messages }) =>
      messages.at(-1).role === "tool"
        ? "Could not write it."
        : wrapped('[write(path=".corduroy/log.jsonl", content="x")]'),
    onCommit: (batch) => commits.push(batch),
  });
  assert.equal(answer, "Could not write it.");
  const results = commits
    .flat()
    .filter((event) => event.topic === "tool/result")
    .map((event) => JSON.parse(event.payload));
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].output, "The active session journal is append-only: .corduroy/log.jsonl");
});

test("a long tool result is cut by Corduroy to the tool's budget before the model sees it", async () => {
  const long = "line of the log\n".repeat(1000);
  let shown;
  await runHarness(module, request, {
    signal: new AbortController().signal,
    execute: () => long,
    generate: ({ messages }) => {
      if (messages.at(-1).role !== "tool") return wrapped('[read(path="notes.md")]');
      shown = messages.at(-1).content;
      return "Read it.";
    },
  });
  assert.ok(shown.length < long.length, "the whole result reached the model");
  assert.match(shown, /\[cut: the first \d+ of 16000 bytes/);
});

test("Corduroy applies the configured budget to a single run, including its final answer", async () => {
  for (const max_turns of [0, 2, 7]) {
    let requests = 0;
    let executions = 0;
    const result = runHarness(module, request, {
      max_turns,
      model: "LFM3-1.7B",
      signal: new AbortController().signal,
      generate: (input) => {
        assert.equal(input.model, "LFM3-1.7B");
        assert.equal(Object.hasOwn(input, "max_turns"), false);
        requests++;
        return requests === 7 ? "Finished." : wrapped('[bash(command="pwd")]');
      },
      execute: (call) => {
        executions++;
        assert.equal(call.arguments.command, "pwd");
        return "/workspace";
      },
    });
    if (max_turns === 7) assert.equal(await result, "Finished.");
    else await assert.rejects(result, /turn limit reached/);
    assert.equal(requests, max_turns);
    assert.equal(executions, Math.min(max_turns, 6));
  }
});

test("the WebAssembly bridge rejects values outside Corduroy's unsigned turn count", async () => {
  for (const max_turns of [-1, 1.5, 2 ** 32, null]) {
    await assert.rejects(
      runHarness(module, request, { max_turns, signal: new AbortController().signal }),
      /max_turns must be a whole number/,
    );
  }
});

test("aborting a pending model request prevents tool side effects", async () => {
  const controller = new AbortController();
  let executed = false;
  await assert.rejects(
    runHarness(module, request, {
      signal: controller.signal,
      execute: () => {
        executed = true;
      },
      generate: () => {
        controller.abort();
        return wrapped('[write(path="x", content="x")]');
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(executed, false);
});

test("stopping during the first async tool prevents later tools and model requests", async () => {
  const controller = new AbortController();
  const calls = [];
  let requests = 0;
  await assert.rejects(
    runHarness(module, request, {
      signal: controller.signal,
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
    }),
    { name: "AbortError" },
  );
  assert.deepEqual(calls, ["bash"]);
  assert.equal(requests, 1);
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
  const input = makeRequest(
    [{ role: "user", content: "Write a greeting" }],
    null,
    defaults,
    "lfm3",
  );
  const tool =
    "<tool_call>\n<function=write>\n<parameter=path>\nhi.txt\n</parameter>\n<parameter=content>\nHi!\nHello!\n</parameter>\n</function>\n</tool_call>";
  assert.doesNotMatch(input.messages[0].content, /tool_call_start/);
  assert.equal(visiblePrefix("One moment.<tool_ca", "lfm3"), "One moment.");
  assert.throws(() => parseCompletion("<think>Still working. " + tool, "lfm3"), /Incomplete/);
  assert.throws(() => parseCompletion(tool.replace("</tool_call>", ""), "lfm3"), /Incomplete/);
  const answer = await runHarness(module, input, {
    modelType: "lfm3",
    signal: new AbortController().signal,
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
  assert.equal(answer, "Done.");
  assert.equal(files.at(-1).text, "Hi!\nHello!");
});

test("run output budget counts completed requests and allows their tool results", async () => {
  let requests = 0;
  let executions = 0;
  const options = {
    signal: new AbortController().signal,
    generate() {
      requests++;
      return { text: wrapped('[read(path="notes.md")]'), outputTokens: 4 };
    },
    execute() {
      executions++;
      return "notes";
    },
  };
  await assert.rejects(
    runHarness(module, request, { ...options, max_output_tokens: 0 }),
    /output limit/,
  );
  assert.equal(requests, 0);
  await assert.rejects(
    runHarness(module, request, { ...options, max_output_tokens: 5 }),
    /output limit/,
  );
  assert.equal(requests, 2);
  assert.equal(executions, 2);
});

test("run time budget stops before generation or aborts a pending provider request", async () => {
  const options = {
    signal: new AbortController().signal,
    generate() {
      assert.fail("budget expired");
    },
  };
  await assert.rejects(runHarness(module, request, { ...options, max_seconds: 0 }), /time limit/);
  await assert.rejects(
    runHarness(module, request, {
      ...options,
      max_seconds: 1,
      generate: (_, signal) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
    }),
    /time limit/,
  );
});

test("the compiled Rust harness forwards complete native commits to the workspace journal", async () => {
  const commits = [];
  const result = await runHarness(module, request, {
    signal: new AbortController().signal,
    generate: ({ messages }) =>
      messages.at(-1).role === "tool" ? "Finished." : wrapped('[read(path="notes.md")]'),
    execute: () => "notes",
    onCommit: (batch) => commits.push(batch),
  });
  assert.equal(result, "Finished.");
  const events = commits.flat();
  assert.ok(commits.some((batch) => batch.length > 1));
  assert.ok(events.some((e) => e.source === "user" && e.topic === "message"));
  assert.ok(events.some((e) => e.source === "agent" && e.topic === "message"));
  assert.ok(events.some((e) => e.topic === "run/end"));
  assert.ok(events.some((e) => e.cause !== null));
  assert.deepEqual(
    events.map((e) => e.id),
    events.map((_, i) => i + 1),
  );
});
