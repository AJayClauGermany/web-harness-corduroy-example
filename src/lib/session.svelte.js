import {
  initialFiles,
  defaults,
  makeRequest,
  attachmentText,
  defaultModelName,
} from "./workbench.js";
import { agentFilename, readAgentFile, setAgentScalar, setAgentModel } from "./agent-file.js";
import initialAgentFile from "./corduroy.toml?raw";
import { BrowserProvider } from "./provider.js";
import { inspectLocalModel } from "./local-model.js";
import { visiblePrefix } from "./model-protocol.js";
import { Workspace } from "./workspace-tools.js";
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
  workbench = $state({
    attachFile: defaults.attachFile,
    requireToken: defaults.requireToken,
    planBeforeActing: defaults.planBeforeActing,
  });
  settings = $derived({ ...this.agent, ...this.workbench });
  messages = $state([]);
  draft = $state("");
  events = $state([]);
  logRows = $state([]);
  showStreamedText = $state(true);
  token = $state("");
  runtime = $state("auto");
  device = $state("");
  localModel = $state.raw(null);
  modelName = $derived(this.localModel?.name ?? defaultModelName);
  variant = $state.raw(null);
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
  constructor(previous) {
    // The idle worker owns the loaded weights. Each generation receives its
    // conversation from the new session.
    this.provider = previous?.provider ?? new BrowserProvider();
    if (previous) {
      this.localModel = previous.localModel;
      this.variant = previous.variant;
      this.runtime = previous.runtime;
      this.device = previous.device;
      this.modelState = previous.modelState;
    }
    this.agentFile.text = setAgentModel(initialAgentFile, defaultModelName, this.modelName);
    this.files.push(this.agentFile);
    this.workspace = new Workspace(this.files, undefined, {
      file: this.agentFile,
      apply: (text) => {
        readAgentFile(text, this.modelName);
        this.agentFile.text = text;
        this.record("config", "config.update", "Applied the edited corduroy.toml.");
      },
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
    this.events.push({
      id: this.events.length + 1,
      time: performance.now() - this.start,
      source,
      name,
      detail,
      ...extra,
    });
    const event = this.events.at(-1);
    const last = this.logRows.at(-1);
    if (name === "stream.delta" && last?.event.name === name) {
      last.count++;
    } else {
      this.logRows.push({ event, count: 1, expanded: false });
    }
  }
  adjacentEventId(id, direction) {
    for (let i = id - 1 + direction; i >= 0 && i < this.events.length; i += direction) {
      if (this.showStreamedText || this.events[i].name !== "stream.delta") return this.events[i].id;
    }
  }
  selectFile(file) {
    this.selectedName = file.name;
    this.record("viewer", "file.open", "Opened /workspace/" + file.name);
  }
  changeSetting(key, value) {
    if (Object.hasOwn(this.workbench, key)) this.workbench[key] = value;
    else {
      const text = setAgentScalar(
        this.agentFile.text,
        key === "maxTokens" ? "max_tokens" : key,
        value,
      );
      readAgentFile(text, this.modelName);
      this.agentFile.text = text;
    }
    this.record(
      "config",
      "config.update",
      (key === "maxTokens" ? "max_tokens" : key) + " = " + (value ?? "automatic"),
    );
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
  selectModel(model, variant = model?.variants[0]) {
    const name = model?.name ?? defaultModelName;
    const text = setAgentModel(this.agentFile.text, this.modelName, name);
    readAgentFile(text, name);
    this.unloadModel();
    this.agentFile.text = text;
    this.localModel = model;
    this.variant = variant ?? null;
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
    this.unloadModel();
    this.runtime = value;
    this.record(
      "model",
      "runtime.select",
      value === "auto" ? "Prefer WebGPU when available." : "Use the browser CPU.",
    );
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
  async runShell(input, signal) {
    const command = input.slice(1).trimStart();
    const call = { name: "bash", arguments: { command } };
    const message = { role: "shell", command: input, content: "", failed: false };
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
    this.messages.push(message);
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
      this.messages.push({ role: "assistant", content: "" });
      reply = this.messages[this.messages.length - 1];
      reply.content = await runHarness(await harnessModule(), request, {
        signal,
        max_turns: this.settings.max_turns,
        max_seconds: this.settings.max_seconds,
        max_output_tokens: this.settings.max_output_tokens,
        model: this.modelName,
        modelType: this.localModel?.architecture,
        execute: (call) => this.workspace.execute(call, signal),
        onEvent: ({ topic, payload }) => {
          this.record("harness", topic, "Corduroy workspace tool event.", {
            stage: 2,
            payload,
          });
        },
        generate: async (modelRequest, modelSignal) => {
          this.stage = 2;
          await this.prepare(modelSignal);
          this.record("harness", "request.send", "Corduroy called the browser model.", {
            stage: 2,
            payload: JSON.stringify(modelRequest, null, 2),
          });
          reply.content = "";
          let raw = "";
          const requestId = this.events.length;
          let outputTokens = 0;
          const generate = async () => {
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
                      { stage: 2 },
                    );
                    return;
                  }
                  if (event.type !== "delta") return;
                  raw += event.text;
                  this.stage = 3;
                  this.chunks++;
                  reply.content = visiblePrefix(raw, this.localModel?.architecture);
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
            raw = "";
            reply.content = "";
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
      this.stage = -1;
      this.active = false;
    }
  }
}
