<script>
  import Icon from "./Icon.svelte";
  import Configuration from "./Configuration.svelte";
  import ModelFiles from "./ModelFiles.svelte";
  import ChatParts from "./ChatParts.svelte";
  import ChatMarkdown from "./ChatMarkdown.svelte";
  import SessionLog from "./SessionLog.svelte";
  import { gateways } from "./gateways.js";
  import { stages } from "./workbench.js";
  import { droppedFiles, weightSize } from "./local-model.js";
  let { panel, session, open, inspect } = $props();
  let history = $state();
  let treeOpen = $state(true);
  let chatInput = $state();
  let dragging = $state(false);
  let adding = $state({ name: "", value: "", host: "" });
  let secretError = $state("");
  function addSecret(event) {
    event.preventDefault();
    attempt(() => {
      const notice = session.setSecret(adding.name.trim(), adding.value, adding.host);
      adding = { name: "", value: "", host: "" };
      secretError = notice;
    });
  }
  function attempt(act) {
    secretError = "";
    try {
      act();
    } catch (error) {
      secretError = error.message;
    }
  }
  function drop(event) {
    event.preventDefault();
    dragging = false;
    if (!session.active) session.importModel(() => droppedFiles(event.dataTransfer));
  }
  function key(event) {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    send();
  }
  function send() {
    if (!session.draft.trim() || session.active) return;
    const message = session.draft.trim();
    session.draft = "";
    session.run(message);
  }
  // Follow the transcript while the reader is at its end, however late a reply is laid out.
  $effect(() => {
    const viewport = history;
    if (!viewport) return;
    let following = true;
    const place = () => { following = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 8; };
    const grown = new MutationObserver(() => { if (following) viewport.scrollTop = viewport.scrollHeight; });
    viewport.scrollTop = viewport.scrollHeight;
    viewport.addEventListener("scroll", place);
    grown.observe(viewport, { childList: true, characterData: true, subtree: true });
    return () => { grown.disconnect(); viewport.removeEventListener("scroll", place); };
  });
</script>

{#if panel === "viewer"}
  {#if session.file}
  <div class="file-tab">
    <Icon name="file" size={15} /><strong>{session.fileName}</strong><button
      class="icon-btn end"
      aria-label="Edit selected file" title={session.file === session.journal ? "The live session journal is append-only" : "Edit selected file"} disabled={session.active || session.file === session.journal || session.file.partial}
      onclick={() => open("edit")}><Icon name="edit" size={14} /></button
    >
  </div>
  <div class="code-preview">
    {#each session.file.text.split("\n") as line, i}
      <div class="code-line">
        <span>{i + 1}</span><code class:heading={line.startsWith("#")}>{line || " "}</code>
      </div>
    {/each}
  </div>
  <div class="panel-foot">
    <span class="tiny-dot"></span>{session.fileName.endsWith(".md")
      ? "Markdown"
      : session.fileName.endsWith(".json")
        ? "JSON"
        : session.file === session.journal ? "Session journal · JSON Lines" : session.fileName.endsWith(".toml") ? "TOML" : "Plain text"}<span class="end">{session.file.text.split("\n").length} lines</span>
  </div>
  {:else}
    <p class="panel-foot">No files in /workspace.</p>
  {/if}
{:else if panel === "chat"}
  <div class="chat-history" bind:this={history}>
    {#if !session.messages.length}
      <div class="chat-intro">
        <span class="terminal-icon"><Icon name="terminal" size={18} /></span>
        <div>
          <b>Workbench assistant</b>
          <p>Ask the model a question or type <code>!ls</code> to list workspace files.</p>
        </div>
      </div>
      <button
        class="suggest"
        onclick={() => {
          session.draft = "Summarize the selected file.";
          chatInput?.focus();
        }}>Summarize this file <Icon name="arrow" size={12} /></button
      >
    {/if}
    {#each session.messages as message}
      <div class="message">
        {#if message.role === "shell"}
          <b>Workspace shell</b>
          <p><code>{message.command}</code></p>
          <p class:error={message.failed}><samp>{message.running ? "Running…" : message.content || "(no output)"}</samp></p>
        {:else}
          <b>{message.role === "user" ? "You" : message.model || "Local model"}</b>
          {#if message.parts}
            <ChatParts
              parts={message.parts}
              debug={session.chatDebug}
              pending={session.active && message === session.messages.at(-1)}
              {inspect}
            />
          {:else if message.role === "assistant"}
            <ChatMarkdown content={message.content} />
          {:else}
            <p>{message.content}</p>
          {/if}
        {/if}
      </div>
    {/each}
  </div>
  {#if session.error && session.messages.at(-1)?.parts?.at(-1)?.title !== session.error}<div class="error" role="alert">{session.error}</div>{/if}
  <form
    class="composer"
    onsubmit={(event) => {
      event.preventDefault();
      send();
    }}
  >
    <textarea
      bind:this={chatInput}
      aria-label="Message the harness"
      bind:value={session.draft}
      onkeydown={key}
      rows={Math.min(6, session.draft.split("\n").length)}
      maxlength="20000"
      placeholder="Message or !command…"
      disabled={session.active}
    ></textarea>
    {#if session.active}
      <button
        type="button"
        class="send"
        aria-label="Stop generation"
        onclick={() => session.controller?.abort()}>■</button
      >
    {:else}
      <button
        class="send"
        aria-label="Send message"
        disabled={session.active || !session.draft.trim()}><Icon name="up" size={16} /></button
      >
    {/if}
  </form>
{:else if panel === "log"}
  <SessionLog {session} {inspect} {open} />
{:else if panel === "files"}
  <div class="folder-bar">
    <button class="folder-toggle" aria-expanded={treeOpen} onclick={() => (treeOpen = !treeOpen)}
      ><Icon name={treeOpen ? "down" : "right"} size={13} /><Icon name="folder" size={16} /><b
        >/workspace</b
      ></button
    ><button class="icon-btn end" aria-label="Add file" disabled={session.active} onclick={() => open("add")}
      ><Icon name="plus" size={16} /></button
    >
  </div>
  {#if treeOpen}<div class="tree">
      {#each session.files as file}
        <button
          class:selected={file.name === session.fileName}
          aria-pressed={file.name === session.fileName}
          onclick={() => session.selectFile(file)}
          ><span class="branch"></span><Icon
            name={file.name.endsWith(".json") ? "braces" : "file"}
            size={14}
          />{file.name}{#if file.name === session.fileName}<span class="file-indicator"
            ></span>{/if}</button
        >
      {/each}
    </div>{/if}
  <div class="panel-foot">
    <span>{session.files.length} files</span><span class="end" title="The session's shell">{session.shellState}</span>
  </div>
{:else if panel === "harness"}
  <div class="core-body">
    <div class="core-status">
      <span class="pill"
        ><i class={"dot " + (session.active ? "purple" : "green")}></i>{session.active
          ? "Running"
          : "Idle"}</span
      ><button class="small-btn" disabled={session.active} onclick={() => open("agent")}><Icon name="file" size={13} />corduroy.toml</button>
    </div>
    <div class="diagram" aria-label="Input passes through the harness core to output">
      <div class="node"><Icon name="inbox" size={18} /><small>INPUT</small></div>
      <span class="wire"></span>
      <div class="core-chip" class:running={session.active}>
        <div class="chip-face"><Icon name="brand" size={31} stroke={2} /></div>
      </div>
      <span class="wire"></span>
      <div class="node"><Icon name="activity" size={19} /><small>OUTPUT</small></div>
    </div>
    <div class="stages">
      {#each stages as stage, index}<span class:active={session.stage === index}>{stage}</span
        >{/each}
    </div>
  </div>
  <div class="panel-foot core-foot">
    <span><i class="dot"></i>{session.stage < 0 ? "Awaiting input" : stages[session.stage]}</span
    ><span class="end">{session.turns} {session.turns === 1 ? "turn" : "turns"}</span>
  </div>
{:else if panel === "vault"}
  <div class="pad vault">
    {#each session.secrets as secret (secret.name)}
      <section class="secret" aria-label={"Secret " + secret.name}>
        <div class="credential">
          <div class="key-tile"><Icon name="key" size={23} /></div>
          <div>
            <b>{secret.name}</b>
            <p>{secret.host ? `•••• for ${secret.host}, in this ${secret.remembered ? "browser" : "tab"}` : "No value"}</p>
          </div>
          {#if secret.host}
            <button class="small-btn end" aria-label={"Forget " + secret.name} disabled={session.active} onclick={() => attempt(() => session.forgetSecret(secret.name))}>Forget</button>
          {:else}
            <button class="small-btn end" disabled={session.active} onclick={() => { adding = { name: secret.name, value: "", host: gateways.find((gateway) => gateway.secret === secret.name)?.host ?? "" }; }}>Set</button>
          {/if}
        </div>
        {#if secret.host}
          <label class="secret-mask">
            <input type="checkbox" checked={secret.masked} disabled={session.active || session.shellKind !== "linux"}
              onchange={(event) => { const allowed = event.currentTarget.checked; attempt(() => session.maskSecret(secret.name, allowed)); }} />
            <span>Let the shell use it as <code>${secret.variable}</code>, masked</span>
          </label>
        {/if}
      </section>
    {/each}
    <form class="secret-add" onsubmit={addSecret}>
      <b>Set a secret</b>
      <input aria-label="Secret name" placeholder="name, such as github_token" autocomplete="off" spellcheck="false" required bind:value={adding.name} disabled={session.active} />
      <input aria-label="Host it goes to" placeholder="host, such as api.github.com" autocomplete="off" spellcheck="false" required bind:value={adding.host} disabled={session.active} />
      <div>
        <input type="password" aria-label="Secret value" placeholder="value" autocomplete="off" required bind:value={adding.value} disabled={session.active} />
        <button class="small-btn" disabled={session.active}>Keep</button>
      </div>
    </form>
    {#if secretError}<p class="error" role="alert">{secretError}</p>{/if}
    <p class="help-text">{session.shellKind === "linux" ? "Masked: programs find a stand-in. The page puts the value in on the way to its own host, and takes it out of the answer." : "Lending a secret to the shell needs Linux. This session has the simulated shell."}</p>
  </div>
  <div class="panel-foot"><Icon name="lock" size={12} />Each goes to its own host, and nowhere else</div>
{:else if panel === "config"}
  <Configuration {session} {open} />
{:else if panel === "model" && session.hosted}
  {@const pass = session.passes.at(-1)}
  <section class="pad model-body" aria-label="Model selection">
    <div class="model-name">
      <div class="model-tile"><Icon name="network" size={24} /></div>
      <div>
        <b>{session.modelName}</b>
        <p>{new URL(session.hosted.baseUrl).host}{session.settings.context_tokens ? " · " + session.settings.context_tokens.toLocaleString() + " token context" : ""}</p>
      </div>
    </div>
    <div class="model-actions">
      <button class="small-btn" disabled={session.active} onclick={() => open("start")}><Icon name="sliders" size={12} />Change model</button>
      <span>{pass?.outputTokens !== undefined && pass.seconds ? Math.round(pass.outputTokens / pass.seconds) + " tokens/s" : ""}</span>
    </div>
    {#if session.error}<div class="error">{session.error}</div>{/if}
  </section>
  <div class="panel-foot">
    <i class={"dot " + (session.key || !session.hosted.secret ? "green" : "")}></i>{session.key || !session.hosted.secret ? "Connected" : "No API key"}<span class="end">{session.cost ? "$" + session.cost.toFixed(session.cost < 0.01 ? 5 : 3) + " this session" : "Hosted inference"}</span>
  </div>
{:else if panel === "model"}
  <section class="pad model-body" aria-label="Model selection" class:dragging
    ondragover={(event) => { event.preventDefault(); dragging = !session.active; }}
    ondragleave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) dragging = false; }}
    ondrop={drop}>
    <div class="model-name">
      <div class="model-tile"><Icon name="cpu" size={24} /></div>
      <div>
        <b>{session.modelName}</b>
        <p>{session.variant ? session.variant.dtype + " · " + weightSize(session.variant.bytes) + " local weights" : "4-bit · 294 MB weights"}</p>
      </div>
    </div>
    <label class="runtime-select"
      >Runtime <select
        value={session.runtime}
        disabled={session.active}
        onchange={(e) => session.changeRuntime(e.currentTarget.value)}
        ><option value="auto">Auto · WebGPU / CPU</option><option value="wasm"
          >CPU · WebAssembly</option
        ></select
      ></label
    >
    {#if session.modelState === "Loading"}<progress max="1" value={session.progress}
      ></progress><small class="loading">{session.loadText}</small>
    {:else}<div class="model-actions">
        <button
          class="small-btn"
          disabled={session.active || session.modelState === "Ready"}
          onclick={() => session.run()}
          ><Icon name="play" size={12} />{session.modelState === "Ready"
            ? "Model loaded"
            : "Load model"}</button
        ><button class="small-btn" disabled={session.active} onclick={() => open("start")}>Change model</button>
      </div>{/if}
    <ModelFiles {session} />
    <small>or drop an ONNX model folder here</small>
    {#if session.error && session.modelState !== "Ready"}<div class="error">{session.error}</div>{/if}
  </section>
  <div class="panel-foot">
    <i class={"dot " + (session.modelState === "Ready" ? "green" : "")}
    ></i>{session.modelState}{session.device ? (session.device === "webgpu" ? " · WebGPU" : " · CPU") : ""}<span class="end">Local inference</span>
  </div>
{:else}
  <div class="reserved">
    <span class="empty-icon"><Icon name="box" size={25} /></span><b>Unassigned slot</b>
    <p>Reserved for a future harness component.</p>
  </div>
{/if}
