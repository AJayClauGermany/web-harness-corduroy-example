import {
  initialFiles,
  makeRequest,
  attachmentText,
  contextLimits,
  defaultModelName,
  hostedBody,
  hostedType,
  resultTokens,
} from "./workbench.js";
import { agentFilename, readAgentFile, setAgentScalar, setAgentModel } from "./agent-file.js";
import { logHeader, journalCommit, logEvent, recordWorkbench } from "./session-journal.js";
import initialAgentFile from "./corduroy.toml?raw";
import { BrowserProvider } from "./provider.js";
import { inspectLocalModel } from "./local-model.js";
import { loadBash, Workspace } from "./workspace-tools.js";
import { Linux, linuxProblem, linuxShell } from "./linux.js";
import LinuxWorker from "./linux-worker.js?worker&inline";
import { askHosted, endpoint } from "./hosted-model.js";
import { openRouter } from "./openrouter.js";
import { browserKeys } from "./keys.js";
import { ChatTurn } from "./chat-turn.js";
import { agentOptions, runTurn, workbenchAgent } from "./harness.js";

export class Session {
  files = $state(initialFiles());
  workspace;
  agentFile = $state({ name: agentFilename, text: "" });
  agent = $derived(readAgentFile(this.agentFile.text, this.localName));
  selectedName = $state("README.md");
  file = $derived(this.files.find((file) => file.name === this.selectedName) ?? this.files[0]);
  fileName = $derived(this.file?.name ?? "");
  settings = $derived(this.agent);
  journal = $state({ name: "", text: logHeader });
  epoch = Date.now();
  messages = $state([]);
  draft = $state("");
  events = $state([]);
  logRows = $state([]);
  chatDebug = $state(false);
  token = $state("");
  runtime = $derived(this.agent.runtime);
  device = $state("");
  localModel = $state.raw(null);
  localName = $derived(this.localModel?.name ?? defaultModelName);
  // The model in use: one behind an API as the agent file names it, or the one in this tab.
  hosted = $derived(this.agent.hosted);
  modelName = $derived(this.agent.document.model);
  modelType = $derived(this.hosted ? hostedType : this.localModel?.architecture);
  keys = browserKeys();
  key = $state.raw(undefined);
  cost = $state(0);
  // The session's shell: which it is, how it stands, and its Linux once started.
  shellKind = $state("just-bash");
  shellState = $state("Starts with the first command");
  guest;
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
  // Corduroy itself: one agent for the tab, opened again over its events when a setting it
  // was made with changes. Its events are the journal and the session log.
  harness;
  harnessKey;
  // Corduroy's event ids, to the session log's.
  ids = new Map();
  // What the turn under way asks of the model, read by the provider and the prompt part.
  turn;
  constructor(previous) {
    previous?.dispose();
    // The idle worker owns the loaded weights. Each generation receives its
    // conversation from the new session.
    this.provider = previous?.provider ?? new BrowserProvider();
    if (previous) {
      this.localModel = previous.localModel;
      this.device = previous.device;
      this.modelState = previous.modelState;
    }
    this.agentFile.text = setAgentModel(initialAgentFile, defaultModelName, this.localName);
    if (previous) this.carryOver(previous.agent.document);
    this.shellKind = this.chosenShell();
    this.readKey();
    this.journal.name = this.agent.logFilename;
    this.files.push(this.agentFile, this.journal);
    this.openHarness();
    this.workspace = new Workspace(
      this.files,
      () => this.loadShell(),
      {
        file: this.agentFile,
        apply: (text) => this.applyConfig(text),
      },
      this.journal,
    );
    this.record("harness", "process.start", "Opened the browser event journal.", {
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
  // A new session keeps the model and the shell the last one was set to.
  carryOver(document) {
    const { provider, model, providers, workbench = {} } = document;
    let { text } = this.agentFile;
    const set = (path, value) => {
      if (value !== undefined) text = setAgentScalar(text, path, value);
    };
    for (const name of ["runtime", "weight_variant", "shell", "packages", "network"])
      set(["workbench", name], workbench[name]);
    const entry = providers[provider];
    if (entry.kind === "openai-compatible") {
      for (const [name, value] of Object.entries(entry))
        if (name !== "models") set(["providers", provider, name], value);
      for (const [name, value] of Object.entries(entry.models?.[model] ?? {}))
        set(["providers", provider, "models", model, name], value);
      if (entry.secret !== undefined && entry.secret !== openRouter.secret)
        text += "\n[secrets." + JSON.stringify(entry.secret) + "]\n";
      set(["workbench", "attach_file"], workbench.attach_file);
      set(["provider"], provider);
      set(["model"], model);
    }
    this.agentFile.text = text;
  }
  // The agent's options from the agent file, and whether they are the ones it was made with.
  harnessOptions() {
    const options = { ...agentOptions(this.settings), model: this.modelName };
    const tools = {
      shell: this.shellKind,
      resultTokens: this.hosted ? resultTokens.hosted : resultTokens.browser,
    };
    const secret = this.hosted?.secret;
    const keyHost = secret && this.keys.entry(secret)?.host;
    return { options, tools, key: JSON.stringify([options, tools, secret, keyHost]) };
  }
  openHarness(events) {
    const { options, tools, key } = this.harnessOptions();
    const harness = workbenchAgent({
      options,
      tools,
      events,
      turn: () => this.turn,
      execute: (call) => this.workspace.execute(call, this.controller?.signal),
      store: { commit: (batch) => (this.journal.text += journalCommit(batch)) },
    });
    if (this.hosted?.secret) this.keys.register(harness, this.hosted.secret);
    harness.subscribe("*", (event) => this.hear(event));
    harness.watch(null, (shown) => {
      if (shown.type !== "text" && shown.type !== "thinking") return;
      this.stage = 3;
      this.chunks++;
      this.chatTurn?.live(shown);
    });
    this.harness = harness;
    this.harnessKey = key;
  }
  // The settings an agent is made with changed: the same events, under the new ones.
  reopenHarness() {
    if (this.harnessOptions().key === this.harnessKey) return;
    const events = this.harness.events();
    this.harness.free();
    this.openHarness(events);
  }
  dispose() {
    this.harness?.free();
    this.harness = undefined;
    this.guest?.dispose();
    this.guest = undefined;
  }
  // -- The shell --
  chosenShell() {
    const { shell } = this.settings;
    if (shell === "auto") return linuxProblem() ? "just-bash" : "linux";
    return shell;
  }
  /** Start the shell before a command asks for it. A failure is told when one does. */
  startShell() {
    if (this.shellKind === "linux") this.linux().ready.catch(() => {});
  }
  linux() {
    if (this.guest) return this.guest;
    const problem = linuxProblem();
    if (problem) throw new Error(problem);
    this.shellState = "Starting Linux…";
    const { packages, network } = this.settings;
    const guest = new Linux({
      base: new URL("linux/", document.baseURI).href,
      packages,
      network,
      worker: new LinuxWorker({ type: "module" }),
      onProgress: (text) => (this.shellState = text),
      onLost: (why) => this.loseShell(guest, why),
    });
    this.guest = guest;
    guest.ready.then(
      ({ system, missing }) => {
        this.shellState = system;
        this.record("harness", "shell.ready", system, { payload: missing || undefined });
        if (missing) this.shellState += " · some packages could not be installed";
      },
      (error) => this.loseShell(guest, error.message),
    );
    return guest;
  }
  // A Linux that stopped is started again by the next command, over the files last seen.
  loseShell(guest, why) {
    if (this.guest !== guest) return;
    this.guest = undefined;
    guest.dispose();
    if (this.workspace) this.workspace.bash = undefined;
    this.shellState = "Stopped: " + why;
    this.record("harness", "shell.lost", why);
  }
  async loadShell() {
    if (this.shellKind === "linux") {
      try {
        const guest = this.linux();
        await guest.ready;
        return linuxShell(guest);
      } catch (error) {
        if (this.settings.shell === "linux") throw error;
        this.shellKind = "just-bash";
        this.record("harness", "shell.fallback", "Linux did not start. Using Just Bash.", {
          payload: error.message,
        });
      }
    }
    const Bash = await loadBash();
    this.shellState = "Just Bash, a simulated shell";
    return Bash;
  }
  // -- Models behind an API --
  readKey() {
    const name = this.hosted?.secret ?? openRouter.secret;
    this.key = this.keys.entry(name);
  }
  /** Keep a key for the provider in use, or for OpenRouter before one is chosen. */
  setKey(value, remember) {
    const name = this.hosted ? this.hosted.secret : openRouter.secret;
    if (!name) throw new Error("Name a secret for this provider in corduroy.toml first.");
    const host = this.hosted ? new URL(this.hosted.baseUrl).hostname : openRouter.host;
    this.keys.set(name, value.trim(), host, remember);
    this.readKey();
    this.record("vault", "key.set", "Kept a key for " + host + (remember ? "." : " in this tab."));
  }
  forgetKey() {
    this.keys.remove(this.hosted?.secret ?? openRouter.secret);
    this.readKey();
    this.record("vault", "key.forget", "Forgot the API key.");
  }
  /** Use one of OpenRouter's models (see `agentModels`) from the next message on. */
  useHosted({ id, context, output }) {
    const { provider } = openRouter;
    let text = this.agentFile.text;
    const set = (path, value) => (text = setAgentScalar(text, path, value));
    const models = ["providers", provider, "models", id];
    if (Number.isSafeInteger(context)) set([...models, "context_tokens"], context);
    if (Number.isSafeInteger(output)) set([...models, "output_tokens"], output);
    // The file open in the viewer helps a small model find its feet, and only misleads
    // when models are compared.
    if (!this.hosted) set(["workbench", "attach_file"], false);
    set(["provider"], provider);
    set(["model"], id);
    this.applyConfig(text, "Selected " + id + " at OpenRouter.");
  }
  /** Use the model in this tab from the next message on. */
  useLocal() {
    if (!this.hosted) return;
    let text = setAgentScalar(this.agentFile.text, "provider", "main");
    text = setAgentScalar(text, "model", this.localName);
    this.applyConfig(text, "Selected " + this.localName + " in this tab.");
  }
  async askHosted(request, signal, live) {
    const body = hostedBody(request, this.settings);
    const { baseUrl, secret } = this.hosted;
    const url = endpoint(baseUrl);
    const count = `${body.messages.length} messages · ${body.tools?.length ?? 0} tools`;
    this.stage = 2;
    const requestId = this.record("harness", "request.send", body.model + " · " + count, {
      stage: 2,
      payload: JSON.stringify(body, null, 2),
    });
    this.passes.push({
      requestId,
      phase: "Action",
      device: "hosted",
      model: body.model,
      status: "Waiting",
      messageCount: body.messages.length,
      toolCount: body.tools?.length ?? 0,
      outputLimit: body.max_tokens ?? "—",
      contextWindow: this.settings.context_tokens,
    });
    const pass = this.passes.at(-1);
    const started = performance.now();
    try {
      const reply = await askHosted({
        url,
        // Corduroy hands the key out for the host it was given for, and no other.
        key: () => (secret ? this.harness.secretFor(secret, url) : ""),
        body,
        signal,
        live: {
          piece: (text, type) => {
            pass.status = "Generating";
            live.piece(text, type);
          },
          retry: (error) => {
            pass.status = "Asking again";
            this.record("model", "request.retry", error.message, { stage: 2 });
            live.retry(error);
          },
        },
      });
      const { usage } = reply;
      pass.status = "Complete";
      pass.seconds = (performance.now() - started) / 1000;
      pass.inputTokens = usage?.prompt_tokens;
      pass.outputTokens = usage?.completion_tokens;
      pass.cost = usage?.cost;
      this.cost += usage?.cost ?? 0;
      this.record("model", "model.usage", "Answered by " + (reply.provider ?? body.model) + ".", {
        stage: 2,
        payload: JSON.stringify({ model: reply.model, seconds: pass.seconds, usage }, null, 2),
      });
      return reply;
    } catch (error) {
      pass.status = signal.aborted ? "Stopped" : "Failed";
      throw error;
    }
  }
  // The workbench's own events are the extension `workbench`'s, in Corduroy's stream.
  record(source, name, detail, extra = {}) {
    recordWorkbench(this.harness, source, name, detail, extra);
    return this.events.at(-1).id;
  }
  // Each event as it is committed: shown in the session log and the chat. A listener only
  // tells; nothing here drives the agent.
  hear(event) {
    const id = this.events.length + 1;
    this.ids.set(event.id, id);
    const { own, shown } = logEvent(event, id, this.epoch);
    this.showEvent(shown);
    if (own) this.chatTurn?.workbench(shown);
    else this.chatTurn?.native({ ...event, id, cause: this.ids.get(event.cause) ?? null });
  }
  showEvent(event) {
    this.events.push(event);
    this.logRows.push({ event, count: 1, expanded: false });
  }
  adjacentEventId(id, direction) {
    return this.events[id - 1 + direction]?.id;
  }
  selectFile(file) {
    this.selectedName = file.name;
    this.record("viewer", "file.open", "Opened /workspace/" + file.name);
  }
  applyConfig(text, detail = "Applied the edited corduroy.toml.") {
    if (text === this.agentFile.text) return;
    if (text.length > 65536) throw new Error("The agent file is limited to 64 Ki characters.");
    const next = readAgentFile(text, [this.localName, defaultModelName]);
    // A model behind an API leaves the one in this tab as it is, to be gone back to.
    const nextModel =
      next.hosted || next.document.model === this.localName ? this.localModel : null;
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
    this.readKey();
    if (!this.guest && !this.workspace.bash) this.shellKind = this.chosenShell();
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
    let text = setAgentModel(this.agentFile.text, this.localName, name);
    if (this.hosted) text = setAgentScalar(text, "provider", "main");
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
      const request = makeRequest(this.file, this.settings, this.modelType);
      this.turnContext = {
        input: text,
        history: this.hosted ? this.turns - 1 : Math.min(this.turns - 1, contextLimits.turns - 1),
        file: this.settings.attachFile ? this.file?.name : null,
        fileUnits: attachmentText(this.file, this.settings).length,
        fileTotal: this.file?.text.length ?? 0,
        firstEvent: this.events.length,
      };
      this.messages.push({
        role: "assistant",
        content: "",
        parts: [],
        model: this.hosted && this.modelName,
      });
      reply = this.messages.at(-1);
      this.chatTurn = new ChatTurn(reply.parts, this.modelType);
      this.record(
        "harness",
        "context.assemble",
        this.settings.attachFile && this.file
          ? "Attached /workspace/" + this.fileName
          : "Assembled conversation history.",
        { stage: 1 },
      );
      this.checkCredential();
      if (this.hosted?.secret && !this.key)
        throw new Error("Connect OpenRouter, or enter this provider's API key, under Credentials.");
      this.stage = 2;
      this.reopenHarness();
      const { max_seconds, max_output_tokens } = this.settings;
      this.turn = {
        system: request.system,
        settings: request.settings,
        signal,
        deadline: max_seconds === undefined ? Infinity : performance.now() + max_seconds * 1000,
        usage: max_output_tokens !== undefined,
        modelType: this.modelType,
        ask: this.hosted && ((...asked) => this.askHosted(...asked)),
        generate: async (modelRequest, modelSignal, live) => {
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
                  // Shown through Corduroy's live channel, never recorded.
                  if (event.type === "delta") live.piece(event.text);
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
            // Corduroy records the retry and voids what its live channel showed.
            live.retry(error);
            this.modelState = "Unloaded";
            this.device = "";
            await this.prepare(modelSignal, "wasm");
            return generate();
          }
        },
      };
      reply.content = await runTurn(this.harness, text, signal, this.settings);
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
      if (
        !this.hosted &&
        !this.localModel &&
        /fetch|network|module script|load failed/i.test(this.error)
      ) {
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
      this.turn = undefined;
      if (text && !text.startsWith("!") && this.turnContext)
        this.turnContext.lastEvent = this.events.length;
      this.controller = undefined;
      this.chatTurn = undefined;
      this.stage = -1;
      this.active = false;
    }
  }
}
