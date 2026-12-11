<script>
  import { tick } from "svelte";
  import Icon from "./Icon.svelte";
  import SessionLog from "./SessionLog.svelte";
  import { stages } from "./workbench.js";
  import { droppedFiles, pickedFiles, weightSize } from "./local-model.js";
  let { panel, session, open, inspect } = $props();
  let history = $state();
  let treeOpen = $state(true);
  let chatInput = $state();
  let folderInput = $state();
  let filesInput = $state();
  let dragging = $state(false);
  let configError = $state("");
  function setNumber(key, event) {
    const input = event.currentTarget;
    try {
      if (!input.validity.valid) throw new Error(input.validationMessage);
      session.changeSetting(key, input.value === "" ? undefined : input.valueAsNumber);
      configError = "";
    } catch (error) {
      configError = error.message;
      input.value = session.settings[key] ?? "";
    }
  }
  function pick(event) {
    const entries = pickedFiles(event.currentTarget.files);
    event.currentTarget.value = "";
    if (entries.length) session.importModel(() => entries);
  }
  function drop(event) {
    event.preventDefault();
    dragging = false;
    if (!session.active) session.importModel(() => droppedFiles(event.dataTransfer));
  }
  function send() {
    if (!session.draft.trim() || session.active) return;
    const message = session.draft.trim();
    session.draft = "";
    session.run(message);
  }
  $effect(() => {
    const last = session.messages.at(-1);
    if (last && (last.role === "shell" || last.content) && history)
      tick().then(() => {
        if (history) history.scrollTop = history.scrollHeight;
      });
  });
</script>

{#if panel === "viewer"}
  {#if session.file}
  <div class="file-tab">
    <Icon name="file" size={15} /><strong>{session.fileName}</strong><button
      class="icon-btn end"
      aria-label="Edit selected file" disabled={session.active}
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
        : session.fileName.endsWith(".toml") ? "TOML" : "Plain text"}<span class="end">{session.file.text.split("\n").length} lines</span>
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
          <p class:error={message.failed}><samp>{message.content || "(no output)"}</samp></p>
        {:else}
          <b>{message.role === "user" ? "You" : "Local model"}</b>
          <p>{message.content || (session.active ? "Generating…" : "No response.")}</p>
        {/if}
      </div>
    {/each}
  </div>
  {#if session.error}<div class="error" role="alert">{session.error}</div>{/if}
  <form
    class="composer"
    onsubmit={(event) => {
      event.preventDefault();
      send();
    }}
  >
    <input
      bind:this={chatInput}
      aria-label="Message the harness"
      bind:value={session.draft}
      maxlength="1000"
      placeholder="Message or !command…"
      disabled={session.active}
    />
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
  <SessionLog {session} {inspect} />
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
    <span>{session.files.length} files</span><span class="end">In memory</span>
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
    <div class="credential">
      <div class="key-tile"><Icon name="key" size={23} /></div>
      <div>
        <b>Session token</b>
        <p>{session.token ? "•••• •••• ••••" : "No token issued"}</p>
      </div>
    </div>
    <p class="help-text">Issue a temporary credential for the browser harness.</p>
    <button class="small-btn" disabled={session.active} onclick={() => session.toggleToken()}
      ><Icon name={session.token ? "close" : "plus"} size={13} />{session.token
        ? "Revoke token"
        : "Issue token"}</button
    >
  </div>
  <div class="panel-foot"><Icon name="lock" size={12} />Session only</div>
{:else if panel === "config"}
  <div class="settings">
    <fieldset>
      <legend>Corduroy harness</legend>
      <label title="Maximum model requests for one chat message. Zero stops before the first request.">
        Max model turns per run
        <input
          type="number"
          min="0"
          max="4294967295"
          step="1"
          required
          disabled={session.active}
          value={session.settings.max_turns}
          onchange={(e) => setNumber("max_turns", e)}
        />
      </label>

    </fieldset>
    <fieldset>
      <legend>Model provider</legend>
      <label>Temperature
        <input type="number" min="0" max="2" step="any" placeholder="Model default"
          disabled={session.active} value={session.settings.temperature ?? ""}
          onchange={(e) => setNumber("temperature", e)} />
      </label>
      <label title="Leave blank to use the model's automatic output budget.">Max tokens per response
        <input type="number" min="1" max="4294967295" step="1" placeholder="Automatic"
          disabled={session.active} value={session.settings.maxTokens ?? ""}
          onchange={(e) => setNumber("maxTokens", e)} />
      </label>
      {#if configError}<div class="error" role="alert">{configError}</div>{/if}
      <button class="small-btn" disabled={session.active} onclick={() => open("agent")}>Edit corduroy.toml</button>
    </fieldset>
    <fieldset>
      <legend>Workbench</legend>
      <label title="Use one extra local model pass to plan before the first action.">
        Plan before acting <input
          class="switch"
          type="checkbox"
          disabled={session.active}
          checked={session.settings.planBeforeActing}
          onchange={(e) => session.changeSetting("planBeforeActing", e.currentTarget.checked)}
        /></label
      >
      <label
        >Attach selected file <input
          class="switch"
          type="checkbox"
          disabled={session.active}
          checked={session.settings.attachFile}
          onchange={(e) => session.changeSetting("attachFile", e.currentTarget.checked)}
        /></label
      >
      <label
        >Require session token <input
          class="switch"
          type="checkbox"
          disabled={session.active}
          checked={session.settings.requireToken}
          onchange={(e) => session.changeSetting("requireToken", e.currentTarget.checked)}
        /></label
      >
    </fieldset>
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
        ><span>{session.chunks} chunks</span>
      </div>{/if}
    <div class="model-import">
      <input hidden type="file" multiple webkitdirectory bind:this={folderInput} onchange={pick} />
      <input hidden type="file" multiple bind:this={filesInput} onchange={pick} />
      <button class="small-btn" disabled={session.active} onclick={() => folderInput.click()}>Choose folder</button>
      <button class="small-btn" disabled={session.active} onclick={() => filesInput.click()}>Choose files</button>
      <small>or drop an ONNX model folder here</small>
      {#if session.localModel}
        <button class="small-btn" disabled={session.active} onclick={() => session.selectModel(null)}>Use default</button>
      {/if}
    </div>
    {#if session.importError}<div class="error" role="alert">{session.importError}</div>{/if}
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
