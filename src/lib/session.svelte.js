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
import { gateways, openRouter } from "./gateways.js";
import { browserKeys } from "./keys.js";
import { standIn, variable } from "./masked.js";
import {
  closePage,
  modelHosts,
  mustReach,
  packageHosts,
  reaches,
  transformers,
  transformersUrl,
} from "./reach.js";
import { ChatTurn } from "./chat-turn.js";
import { agentOptions, runTurn, workbenchAgent } from "./harness.js";

const secretTable = (name) => `\n[secrets.${JSON.stringify(name)}]\n`;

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
  // The secrets by name, as the Credentials panel shows them: never with a value.
  secrets = $state.raw([]);
  standIns = new Map();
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
    // A key this browser kept is the session's, as it was before a reload.
    else this.nameSecrets(this.keys.names());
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
  /** Give each of `names` that has no entry in the agent file one. */
  nameSecrets(names) {
    for (const name of names)
      if (!this.agent.secrets.includes(name)) this.agentFile.text += secretTable(name);
  }
  // A new session keeps the model and the shell the last one was set to.
  carryOver(document) {
    const { provider, model, providers, workbench = {} } = document;
    this.nameSecrets(Object.keys(document.secrets ?? {}));
    let { text } = this.agentFile;
    const set = (path, value) => {
      if (value !== undefined) text = setAgentScalar(text, path, value);
    };
    for (const name of ["runtime", "weight_variant", "shell", "packages", "network"])
      set(["workbench", name], workbench[name]);
    set(["workbench", "masked"], workbench.masked);
    const entry = providers[provider];
    if (entry.kind === "openai-compatible") {
      for (const [name, value] of Object.entries(entry))
        if (name !== "models") set(["providers", provider, name], value);
      for (const [name, value] of Object.entries(entry.models?.[model] ?? {}))
        set(["providers", provider, "models", model, name], value);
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
      masked: this.maskedSecrets().map(({ variable, hosts }) => ({ variable, hosts })),
      resultTokens: this.hosted ? resultTokens.hosted : resultTokens.browser,
    };
    // Corduroy is given each secret the session may use, with the host it goes to.
    const secrets = this.agent.secrets.map((name) => [name, this.keys.entry(name)?.host]);
    return { options, tools, key: JSON.stringify([options, tools, secrets]) };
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
    for (const name of this.agent.secrets) this.keys.register(harness, name);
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
  /**
   * Let the page connect to what this session was set up with and nothing else, for as long
   * as it is open: the gateways, the agent file's other APIs, the hosts of its secrets, the
   * package archives, and what a model in the tab is loaded from, if that is the model.
   */
  closePage() {
    const { providers } = this.agent.document;
    const hosts = closePage([
      ...gateways.map((gateway) => gateway.api),
      ...Object.values(providers).flatMap((entry) => entry.base_url ?? []),
      ...this.secrets.flatMap(({ host }) => (host ? "https://" + host : [])),
      ...(this.settings.network ? packageHosts : []),
      ...(this.hosted ? [] : modelHosts),
    ]);
    if (hosts)
      this.record("harness", "page.close", "This page now reaches the session's hosts alone.", {
        payload: hosts.join("\n"),
      });
  }
  // -- The shell --
  chosenShell() {
    const { shell } = this.settings;
    if (shell === "auto") return linuxProblem() ? "just-bash" : "linux";
    return shell;
  }
  /** Start the shell before a command asks for it. A failure is told when one does. */
  startShell() {
    this.closePage();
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
      masked: this.maskedSecrets(),
      reveal: (name, url) => this.reveal(name, url),
      onRefused: (why) =>
        this.record("vault", "secret.refuse", "Kept back a request from the shell: " + why + "."),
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
  // -- Secrets --
  readKey() {
    this.key = this.keys.entry(this.hosted?.secret ?? openRouter.secret);
    this.secrets = this.agent.secrets.map((name) => {
      const { host, remembered } = this.keys.entry(name) ?? {};
      const masked = this.settings.masked.includes(name);
      return { name, host, remembered, masked, variable: variable(name) };
    });
  }
  /** The secrets the shell holds stand-ins for, with what each is worth to it. */
  maskedSecrets() {
    return this.settings.masked.flatMap((name) => {
      const host = this.keys.entry(name)?.host;
      if (!host) return [];
      if (!this.standIns.has(name)) this.standIns.set(name, standIn(name));
      const standsIn = this.standIns.get(name);
      return [{ name, variable: variable(name), hosts: [host], standIn: standsIn }];
    });
  }
  /** What the secrets are, or who may use them, changed: tell Corduroy and the guest. */
  secretsChanged() {
    this.readKey();
    this.reopenHarness();
    this.guest?.mask(this.maskedSecrets());
  }
  /** A secret's value for a request of the shell's to `url`: Corduroy's to allow, and recorded. */
  reveal(name, url) {
    mustReach(url);
    const value = this.harness.secretFor(name, url);
    const { host, pathname } = new URL(url);
    this.record("vault", "secret.send", `Sent the secret ${name} to ${host}, for the shell.`, {
      payload: JSON.stringify({ secret: name, host, path: pathname }),
    });
    return value;
  }
  /** Keep a key for `gateway`, one of `gateways`. */
  setKey(gateway, value, remember) {
    this.setSecret(gateway.secret, value, gateway.host, remember);
  }
  /**
   * Keep a secret's value, to be sent to `host` alone. One that is new is added to the agent
   * file. Returns what the person has to do before it can be used, if anything.
   */
  setSecret(name, value, host, remember = false) {
    this.keys.set(name, value.trim(), host.trim().toLowerCase(), remember);
    if (!this.agent.secrets.includes(name))
      this.applyConfig(this.agentFile.text + secretTable(name), "Added the secret " + name + ".");
    this.secretsChanged();
    const where = remember ? "this browser" : "this tab";
    this.record("vault", "secret.set", `Kept ${name} in ${where}, for ${host} alone.`);
    return reaches("https://" + this.keys.entry(name).host)
      ? ""
      : `Kept ${name}. This page was closed to ${host} when the session started: reload it to use the key.`;
  }
  forgetSecret(name) {
    this.keys.remove(name);
    this.secretsChanged();
    this.record("vault", "secret.forget", "Forgot " + name + ".");
  }
  /** Let the shell use a secret, by a stand-in, or no longer. */
  maskSecret(name, allowed) {
    const others = this.settings.masked.filter((other) => other !== name);
    const masked = (allowed ? [...others, name] : others).join(" ");
    this.changeSetting(["workbench", "masked"], masked);
    this.record(
      "vault",
      allowed ? "secret.mask" : "secret.unmask",
      allowed ? `The shell may use ${name}, masked.` : `The shell no longer has ${name}.`,
    );
  }
  // -- Models behind an API --
  /** Use one of a gateway's models (see `agentModels`) from the next message on. */
  useHosted({ id, context, output }, { provider, name, secret, freeWithoutKey }) {
    let text = this.agentFile.text;
    const set = (path, value) => (text = setAgentScalar(text, path, value));
    const models = ["providers", provider, "models", id];
    if (Number.isSafeInteger(context)) set([...models, "context_tokens"], context);
    if (Number.isSafeInteger(output)) set([...models, "output_tokens"], output);
    // The file open in the viewer helps a small model find its feet, and only misleads
    // when models are compared.
    if (!this.hosted) set(["workbench", "attach_file"], false);
    // A gateway that needs no key is asked without one until there is one.
    if (freeWithoutKey)
      set(["providers", provider, "secret"], this.keys.entry(secret) ? secret : undefined);
    set(["provider"], provider);
    set(["model"], id);
    this.applyConfig(text, `Selected ${id} at ${name}.`);
  }
  /** A model in this tab is loaded from elsewhere, which the page may be closed to. */
  checkLocal() {
    if (!this.provider.worker) mustReach(transformersUrl(transformers.hub));
  }
  /** Use the model in this tab from the next message on. */
  useLocal() {
    if (!this.hosted) return;
    this.checkLocal();
    let text = setAgentScalar(this.agentFile.text, "provider", "main");
    text = setAgentScalar(text, "model", this.localName);
    this.applyConfig(text, "Selected " + this.localName + " in this tab.");
  }
  async askHosted(request, signal, live) {
    const body = hostedBody(request, this.settings);
    const { baseUrl, secret } = this.hosted;
    const url = endpoint(baseUrl);
    mustReach(url);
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
    this.secretsChanged();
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
    this.checkLocal();
    this.modelState = "Loading";
    this.progress = 0;
    this.loadText = "Loading browser runtime…";
    this.record("model", "model.load", "Loading " + this.modelName + " on this device.");
    try {
      const load = (device) =>
        this.provider.request(
          {
            type: "load",
            preference: device,
            local: this.localModel && { files: this.localModel.files, dtype: this.variant.dtype },
          },
          signal,
          (event) => {
            this.loadText = event.label;
            this.progress = Math.max(0, Math.min(1, event.progress || 0));
          },
        );
      try {
        this.device = await load(preference);
      } catch (error) {
        if (error.code !== "webgpu" || signal.aborted) throw error;
        this.record("model", "runtime.fallback", "WebGPU did not load the model. Using the CPU.", {
          payload: error.message,
        });
        this.loadText = "Switching to browser CPU…";
        this.device = await load("wasm");
      }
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
      this.closePage();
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
