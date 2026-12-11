import { initialFiles, makeRequest, attachmentText, defaultModelName } from "./workbench.js";
import { agentFilename, readAgentFile, setAgentScalar, setAgentModel } from "./agent-file.js";
import { logHeader, journalLine, nativeJournalCommit } from "./session-journal.js";
import initialAgentFile from "./corduroy.toml?raw";
import { BrowserProvider } from "./provider.js";
import { inspectLocalModel } from "./local-model.js";
import { Workspace } from "./workspace-tools.js";
import { ChatTurn } from "./chat-turn.js";
import { runHarness } from "./harness.js";
import wasmUrl from "./wasm/corduroy.wasm?url&inline";

let compiled;
async function harnessModule() {
  compiled ??= fetch(wasmUrl)
    .then((response) => {
      if (!response.ok) throw new Error("Could not load the Corduroy WASM module.");
      return response.arrayBuffer();
    })
    .then((bytes) => WebAssembly.compile(bytes))
    .catch((error) => {
      compiled = undefined;
      throw error;
    });
  return compiled;
}

export class Session {
  files = $state(initialFiles());
  workspace;
  agentFile = $state({ name: agentFilename, text: "" });
  agent = $derived(readAgentFile(this.agentFile.text, this.modelName));
  selectedName = $state("README.md");
  file = $derived(this.files.find((file) => file.name === this.selectedName) ?? this.files[0]);
  fileName = $derived(this.file?.name ?? "");
  settings = $derived(this.agent);
  journal = $state({ name: "", text: logHeader });
  epoch = Date.now();
  journalTime = this.epoch;
  messages = $state([]);
  draft = $state("");
  events = $state([]);
  logRows = $state([]);
  chatDebug = $state(false);
  showStreamedText = $state(true);
  inspectStreamDeltas = $state(false);
  token = $state("");
  runtime = $derived(this.agent.runtime);
  device = $state("");
  localModel = $state.raw(null);
  modelName = $derived(this.localModel?.name ?? defaultModelName);
  variant = $derived(
    this.localModel?.variants.find((item) => item.dtype === this.agent.weightVariant) ??
      this.localModel?.variants[0] ??
      null,
  );
  importError = $state("");
  provider;
  modelState = $state("Unloaded");
  loadText = $state("");
  progress = $state(0);
  active = $state(false);
  stage = $state(-1);
  chunks = $state(0);
  turnContext = $state(null);
  passes = $state([]);
  turns = $state(0);
  error = $state("");
  sessionId = crypto.randomUUID().slice(0, 8);
  start = performance.now();
  controller;
  chatTurn;
  constructor(previous) {
    // The idle worker owns the loaded weights. Each generation receives its
    // conversation from the new session.
    this.provider = previous?.provider ?? new BrowserProvider();
    if (previous) {
      this.localModel = previous.localModel;
      this.device = previous.device;
      this.modelState = previous.modelState;
    }
    this.agentFile.text = setAgentModel(initialAgentFile, defaultModelName, this.modelName);
    if (previous) {
      this.agentFile.text = setAgentScalar(
        this.agentFile.text,
        ["workbench", "runtime"],
        previous.runtime,
      );
      if (previous.agent.weightVariant !== undefined)
        this.agentFile.text = setAgentScalar(
          this.agentFile.text,
          ["workbench", "weight_variant"],
          previous.agent.weightVariant,
        );
    }
    this.journal.name = this.agent.logFilename;
    this.files.push(this.agentFile, this.journal);
    this.workspace = new Workspace(
      this.files,
      undefined,
      {
        file: this.agentFile,
        apply: (text) => this.applyConfig(text),
      },
      this.journal,
    );
    this.record("harness", "process/start", "Opened the browser event journal.", {
      payload: JSON.stringify({
        program: "corduroy-workbench",
        version: "0.1.0",
        platform: "browser/wasm",
      }),
    });
    this.record("harness", "session.open", "Opened a new in-memory session.");
    this.record(
      "files",
      "fs.mount",
      "Mounted /workspace with corduroy.toml and three example files.",
    );
    this.record("config", "config.load", "Applied the initial generation and context settings.");
    this.record("harness", "harness.ready", "Waiting for a chat message.");
  }
  record(source, name, detail, extra = {}) {
    const event = {
      id: this.events.length + 1,
      time: performance.now() - this.start,
      source,
      name,
      detail,
      ...extra,
    };
    this.journalTime = Math.max(this.journalTime, this.epoch + Math.floor(event.time));
    this.journal.text += journalLine(event, this.sessionId, this.journalTime);
    this.showEvent(event);
    this.chatTurn?.workbench(event);
    return event.id;
  }
  recordNative(batch, ids) {
    if (!batch.length) return;
    this.journalTime = Math.max(this.journalTime, batch[0].time);
    const commit = nativeJournalCommit(batch, ids, this.events.length + 1, this.journalTime);
    this.journal.text += JSON.stringify(commit) + "\n";
    for (const [index, event] of commit.entries()) {
      this.chatTurn?.native(event);
      this.showEvent({
        id: event.id,
        time: event.time - this.epoch,
        source: "harness",
        name: event.topic,
        detail: "Corduroy event from " + event.source + ".",
        payload: batch[index].payload,
        stage: 2,
      });
    }
  }
  showEvent(event) {
    this.events.push(event);
    const last = this.logRows.at(-1);
    if (event.name === "stream.delta" && last?.event.name === event.name) {
      last.count++;
    } else {
      this.logRows.push({ event, count: 1, expanded: false });
    }
  }
  adjacentEventId(id, direction) {
    for (let i = id - 1 + direction; i >= 0 && i < this.events.length; i += direction) {
      if (this.inspectStreamDeltas || this.events[i].name !== "stream.delta")
        return this.events[i].id;
    }
  }
  selectFile(file) {
    this.selectedName = file.name;
    this.record("viewer", "file.open", "Opened /workspace/" + file.name);
  }
  applyConfig(text, detail = "Applied the edited corduroy.toml.") {
    if (text === this.agentFile.text) return;
    if (text.length > 65536) throw new Error("The agent file is limited to 64 Ki characters.");
    const next = readAgentFile(text, [this.modelName, defaultModelName]);
    const nextModel = next.document.model === this.modelName ? this.localModel : null;
    const variants = nextModel?.variants.map((item) => item.dtype) ?? ["q4"];
    if (next.weightVariant !== undefined && !variants.includes(next.weightVariant))
      throw new Error("Choose an available weight variant: " + variants.join(", "));
    this.workspace.checkJournalPath(next.logFilename);
    const selectedJournal = this.selectedName === this.journal.name;
    if (
      nextModel !== this.localModel ||
      next.runtime !== this.runtime ||
      (next.weightVariant ?? variants[0]) !== (this.variant?.dtype ?? variants[0])
    )
      this.unloadModel();
    this.localModel = nextModel;
    this.agentFile.text = text;
    this.journal.name = next.logFilename;
    if (selectedJournal) this.selectedName = this.journal.name;
    this.record("config", "config.update", detail);
  }

  changeSetting(path, value) {
    let text = this.agentFile.text;
    if (
      path.length === 1 &&
      path[0] === "provider" &&
      !Object.hasOwn(this.agent.document.providers, value)
    ) {
      if (!value.trim()) throw new Error("Enter a provider name.");
      text = setAgentScalar(text, ["providers", value, "kind"], "browser");
    }
    this.applyConfig(setAgentScalar(text, path, value), "Updated " + path.join(".") + ".");
  }
  async importModel(readEntries) {
    if (this.active) return;
    this.active = true;
    this.controller = new AbortController();
    this.importError = "";
    try {
      const model = await inspectLocalModel(await readEntries());
      this.controller.signal.throwIfAborted();
      this.selectModel(model);
    } catch (error) {
      this.importError = this.controller.signal.aborted
        ? "Model selection cancelled."
        : error.message;
    } finally {
      this.controller = undefined;
      this.active = false;
    }
  }
  selectModel(model, variant) {
    if (this.localModel === model && variant) {
      this.changeSetting(["workbench", "weight_variant"], variant.dtype);
      return;
    }
    const name = model?.name ?? defaultModelName;
    let text = setAgentModel(this.agentFile.text, this.modelName, name);
    text = setAgentScalar(text, ["workbench", "weight_variant"], variant?.dtype);
    readAgentFile(text, name);
    this.unloadModel();
    this.agentFile.text = text;
    this.localModel = model;
    this.importError = "";
    this.record("model", "model.select", "Selected " + this.modelName + " for this tab.");
  }
  unloadModel() {
    this.provider.dispose();
    this.device = "";
    this.modelState = "Unloaded";
    this.error = "";
    this.loadText = "";
    this.progress = 0;
  }
  changeRuntime(value) {
    this.changeSetting(["workbench", "runtime"], value);
  }
  toggleToken() {
    this.token = this.token ? "" : crypto.randomUUID();
    this.record(
      "vault",
      this.token ? "credential.issue" : "credential.revoke",
      "Updated the session-only token for the browser harness.",
    );
  }
  checkCredential() {
    if (!this.settings.requireToken) return;
    this.record(
      "vault",
      "credential.check",
      this.token ? "Session token accepted." : "Session token missing.",
      {
        stage: 1,
      },
    );
    if (!this.token)
      throw new Error("Issue a session token in Credentials, then send your message again.");
  }
  async executeTool(call, signal) {
    // The native journal records a successful signal delivery even when the host tool failed.
    try {
      const output = await this.workspace.execute(call, signal);
      if (call.name === "bash") {
        const { exitCode } = JSON.parse(output);
        if (exitCode !== 0)
          this.record("harness", "tool.error", "bash exited with code " + exitCode);
      }
      return output;
    } catch (error) {
      this.record("harness", "tool.error", error.message);
      throw error;
    }
  }
  async runShell(input, signal) {
    const command = input.slice(1).trimStart();
    const call = { name: "bash", arguments: { command } };
    this.messages.push({
      role: "shell",
      command: input,
      content: "",
      failed: false,
      running: true,
    });
    const message = this.messages.at(-1);
    let result;
    try {
      if (!command) throw new Error("Enter a command after !, for example !ls.");
      this.checkCredential();
      this.record("chat", "shell.command", input, { payload: JSON.stringify(call) });
      result = await this.workspace.shell(command, signal);
      message.failed = result.exitCode !== 0;
      message.content = [
        result.stdout.trimEnd(),
        result.stderr.trimEnd(),
        message.failed ? "Exit code " + result.exitCode : "",
      ]
        .filter(Boolean)
        .join("\n");
    } catch (error) {
      message.content = error.message;
      message.failed = true;
    }
    message.running = false;
    this.record("chat", message.failed ? "shell.error" : "shell.result", input, {
      payload: JSON.stringify({ command, ...(result ?? { error: message.content }) }, null, 2),
    });
  }
  async prepare(signal, preference = this.runtime) {
    if (this.modelState === "Ready") return;
    this.modelState = "Loading";
    this.progress = 0;
    this.loadText = "Loading browser runtime…";
    this.record("model", "model.load", "Loading " + this.modelName + " on this device.");
    try {
      this.device = await this.provider.request(
        {
          type: "load",
          preference,
          local: this.localModel && { files: this.localModel.files, dtype: this.variant.dtype },
        },
        signal,
        (event) => {
          this.loadText = event.label;
          this.progress = Math.max(0, Math.min(1, event.progress || 0));
        },
      );
      this.modelState = "Ready";
      this.record("model", "model.ready", this.modelName + " is ready on " + this.device + ".");
    } catch (error) {
      this.modelState = "Unloaded";
      throw error;
    } finally {
      this.loadText = "";
    }
  }
  async run(text = "") {
    if (this.active) return;
    this.error = "";
    this.active = true;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    let reply;
    try {
      if (text.startsWith("!")) {
        await this.runShell(text, signal);
        return;
      }
      if (!text) {
        await this.prepare(signal);
        return;
      }
      this.stage = 0;
      this.turns++;
      this.chunks = 0;
      this.passes = [];
      this.messages.push({ role: "user", content: text });
      this.record("chat", "message.receive", text, { stage: 0 });
      this.stage = 1;
      const request = makeRequest(
        this.messages,
        this.file,
        this.settings,
        this.localModel?.architecture,
      );
      this.turnContext = {
        input: text,
        history: request.messages.length - 2,
        file: this.settings.attachFile ? this.file?.name : null,
        fileUnits: attachmentText(this.file, this.settings).length,
        fileTotal: this.file?.text.length ?? 0,
        firstEvent: this.events.length,
      };
      this.messages.push({ role: "assistant", content: "", parts: [] });
      reply = this.messages.at(-1);
      this.chatTurn = new ChatTurn(reply.parts, this.localModel?.architecture);
      this.record(
        "harness",
        "context.assemble",
        this.settings.attachFile && this.file
          ? "Attached /workspace/" + this.fileName
          : "Assembled conversation history.",
        { stage: 1 },
      );
      this.checkCredential();
      this.stage = 2;
      const nativeIds = new Map();
      reply.content = await runHarness(await harnessModule(), request, {
        signal,
        max_turns: this.settings.max_turns,
        max_seconds: this.settings.max_seconds,
        max_output_tokens: this.settings.max_output_tokens,
        model: this.modelName,
        modelType: this.localModel?.architecture,
        execute: (call) => this.executeTool(call, signal),
        onCommit: (batch) => this.recordNative(batch, nativeIds),
        generate: async (modelRequest, modelSignal) => {
          this.stage = 2;
          await this.prepare(modelSignal);
          let outputTokens = 0;
          const generate = async () => {
            const requestId = this.record(
              "harness",
              "request.send",
              modelRequest.model +
                " · " +
                modelRequest.messages.length +
                " messages · " +
                modelRequest.tools.length +
                " tools",
              {
                stage: 2,
                payload: JSON.stringify(modelRequest, null, 2),
              },
            );
            let pass;
            try {
              const text = await this.provider.request(
                { type: "generate", request: modelRequest },
                modelSignal,
                (event) => {
                  if (event.type === "model.input") {
                    this.passes.push({
                      ...event,
                      requestId,
                      device: this.device,
                      model: this.modelName,
                      status: "Generating",
                    });
                    pass = this.passes.at(-1);
                    if (event.thinkingPrefill)
                      this.record(
                        "model",
                        "reasoning.start",
                        "The assistant prompt opens a thinking block.",
                        { stage: 2 },
                      );
                    return;
                  }
                  if (event.type === "model.output" && pass) {
                    outputTokens += event.outputTokens;
                    pass.outputTokens = event.outputTokens;
                    pass.status = "Complete";
                    this.record("model", "model.usage", pass.phase + " pass completed.", {
                      stage: 2,
                      payload: JSON.stringify(pass, null, 2),
                    });
                    return;
                  }
                  if (event.type === "plan.start" || event.type === "plan.complete") {
                    this.record(
                      "model",
                      event.type,
                      event.type === "plan.start"
                        ? "Preparing a local action plan."
                        : "Planning pass finished.",
                      { stage: 2, payload: event.plan },
                    );
                    return;
                  }
                  if (event.type !== "delta") return;
                  this.stage = 3;
                  this.chunks++;
                  this.record("model", "stream.delta", event.text, { stage: 3 });
                },
              );
              return { text, outputTokens };
            } catch (error) {
              if (pass && pass.status === "Generating")
                pass.status = modelSignal.aborted ? "Stopped" : "Failed";
              throw error;
            }
          };
          try {
            return await generate();
          } catch (error) {
            if (
              error.code === "context_full" ||
              modelSignal.aborted ||
              this.runtime !== "auto" ||
              this.device !== "webgpu"
            )
              throw error;
            this.record("model", "runtime.fallback", "WebGPU generation failed. Retrying on CPU.", {
              stage: 2,
              payload: error.message,
            });
            this.modelState = "Unloaded";
            this.device = "";
            await this.prepare(modelSignal, "wasm");
            return generate();
          }
        },
      });
      this.record("chat", "response.complete", "Delivered " + this.chunks + " chunks to chat.", {
        stage: 3,
      });
    } catch (cause) {
      if (reply) reply.failed = true;
      if (text) {
        const lastUser = this.messages.findLast((message) => message.role === "user");
        if (lastUser) lastUser.failed = true;
      }
      this.error = signal.aborted
        ? "Generation stopped."
        : cause?.message || "The local runtime could not complete the request.";
      if (!this.localModel && /fetch|network|module script|load failed/i.test(this.error)) {
        this.error =
          "Browser model assets could not load. Check the connection for the first download and retry. " +
          this.error;
      }
      if (!this.provider.worker) {
        this.modelState = "Unloaded";
        this.device = "";
      }
      this.record("harness", signal.aborted ? "turn.stop" : "runtime.error", this.error, {
        stage: this.stage,
      });
    } finally {
      if (text && !text.startsWith("!") && this.turnContext)
        this.turnContext.lastEvent = this.events.length;
      this.controller = undefined;
      this.chatTurn = undefined;
      this.stage = -1;
      this.active = false;
    }
  }
}
