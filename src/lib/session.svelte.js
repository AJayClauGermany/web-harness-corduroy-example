import { initialFiles, defaults, makeRequest } from "./workbench.js";
import { modelName, loadModel, streamModel } from "./provider.js";

export class Session {
  files = $state(initialFiles());
  fileName = $state("README.md");
  file = $derived(this.files.find((file) => file.name === this.fileName));
  settings = $state({ ...defaults });
  messages = $state([]);
  draft = $state("");
  events = $state([]);
  token = $state("");
  runtime = $state("browser");
  modelState = $state("Unloaded");
  loadText = $state("");
  progress = $state(0);
  active = $state(false);
  stage = $state(-1);
  chunks = $state(0);
  turns = $state(0);
  error = $state("");
  sessionId = crypto.randomUUID().slice(0, 8);
  start = performance.now();
  controller;
  constructor() {
    if (new URLSearchParams(globalThis.location?.search).get("runtime") === "ollama") {
      this.runtime = "ollama";
    }
    this.record("harness", "session.open", "Opened a new in-memory session.");
    this.record("files", "fs.mount", "Mounted /workspace with three example files.");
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
  }
  selectFile(file) {
    this.fileName = file.name;
    this.record("viewer", "file.open", "Opened /workspace/" + file.name);
  }
  changeSetting(key, value) {
    this.settings[key] = value;
    this.record("config", "config.update", key + " = " + value);
  }
  changeRuntime(value) {
    this.runtime = value;
    this.modelState = "Unloaded";
    this.error = "";
    this.loadText = "";
    this.record(
      "model",
      "runtime.select",
      value === "browser" ? "Selected browser WebGPU." : "Selected Ollama on loopback.",
    );
  }
  toggleToken() {
    this.token = this.token ? "" : crypto.randomUUID();
    this.record(
      "vault",
      this.token ? "credential.issue" : "credential.revoke",
      "Updated the session-only token for the simulated endpoint.",
    );
  }
  async prepare(signal) {
    if (this.modelState === "Ready") return;
    this.modelState = "Loading";
    this.progress = 0;
    this.loadText =
      "Connecting to " + (this.runtime === "browser" ? "the browser runtime…" : "local Ollama…");
    this.record("model", "model.load", "Loading " + modelName + " using " + this.runtime + ".");
    try {
      await loadModel(
        this.runtime,
        (label, progress) => {
          this.loadText = label;
          this.progress = Math.max(0, Math.min(1, progress || 0));
        },
        signal,
      );
      this.modelState = "Ready";
      this.record("model", "model.ready", modelName + " is available for generation.");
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
      if (!text) {
        await this.prepare(signal);
        return;
      }
      this.stage = 0;
      this.turns++;
      this.chunks = 0;
      this.messages.push({ role: "user", content: text });
      const user = this.messages[this.messages.length - 1];
      this.record("chat", "message.receive", text, { stage: 0 });
      this.stage = 1;
      const request = makeRequest(this.messages, this.file, this.settings);
      this.record(
        "harness",
        "context.assemble",
        this.settings.attachFile
          ? "Attached /workspace/" + this.fileName
          : "Assembled conversation history.",
        { stage: 1 },
      );
      if (this.settings.requireToken) {
        this.record(
          "vault",
          "credential.check",
          this.token ? "Session token accepted." : "Session token missing.",
          { stage: 1 },
        );
        if (!this.token) {
          user.failed = true;
          throw new Error("Issue a session token in Credentials, then send your message again.");
        }
      }
      this.stage = 2;
      await this.prepare(signal);
      this.record(
        "harness",
        "request.send",
        "POST http://localhost/v1/chat/completions (simulated)",
        { stage: 2, payload: JSON.stringify(request, null, 2) },
      );
      this.messages.push({ role: "assistant", content: "" });
      reply = this.messages[this.messages.length - 1];
      for await (const delta of streamModel(this.runtime, request, signal)) {
        signal.throwIfAborted();
        this.stage = 3;
        this.chunks++;
        reply.content += delta;
        this.record("model", "stream.delta", delta, { stage: 3 });
      }
      if (!reply.content) throw new Error("The model returned an empty response.");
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
      if (/fetch|network|module script|load failed/i.test(this.error)) {
        this.error =
          this.runtime === "browser"
            ? "Browser model assets could not load. Check your connection for the first download, or select local Ollama."
            : "Cannot reach local Ollama. Start Ollama and install smollm2:360m.";
      }
      this.record("harness", signal.aborted ? "turn.stop" : "runtime.error", this.error, {
        stage: this.stage,
      });
    } finally {
      this.controller = undefined;
      this.stage = -1;
      this.active = false;
    }
  }
}
