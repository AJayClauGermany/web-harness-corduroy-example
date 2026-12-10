<script>
  import { tick } from "svelte";
  import Icon from "./Icon.svelte";
  import { elapsed, panels, stages } from "./workbench.js";
  import { modelName } from "./provider.js";
  let { panel, session, open, inspect } = $props();
  let history = $state();
  let treeOpen = $state(true);
  let chatInput = $state();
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
  const sourceColor = (source) => panels.find((item) => item.id === source)?.color || "neutral";
</script>

{#if panel === "viewer"}
  <div class="file-tab">
    <Icon name="file" size={15} /><strong>{session.fileName}</strong><button
      class="icon-btn end"
      aria-label="Edit selected file"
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
        : "Plain text"}<span class="end">{session.file.text.split("\n").length} lines</span>
  </div>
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
  <div class="subhead">
    <span><i class="dot green"></i> Event stream</span><span class="counter"
      >{session.events.length}</span
    >
  </div>
  <div class="event-list">
    {#each session.events.toReversed() as event (event.id)}
      <button class="event-row" onclick={() => inspect(event.id)}
        ><i class={"event-dot " + sourceColor(event.source)}></i><code>{event.name}</code><small
          >{elapsed(event.time)}</small
        ><Icon name="right" size={12} /></button
      >
    {/each}
  </div>
{:else if panel === "files"}
  <div class="folder-bar">
    <button class="folder-toggle" aria-expanded={treeOpen} onclick={() => (treeOpen = !treeOpen)}
      ><Icon name={treeOpen ? "down" : "right"} size={13} /><Icon name="folder" size={16} /><b
        >/workspace</b
      ></button
    ><button class="icon-btn end" aria-label="Add file" onclick={() => open("add")}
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
      ><span>AGENT LOOP</span>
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
    <label
      >Temperature <span
        ><input
          aria-label="Temperature"
          type="range"
          min="0"
          max="1"
          step="0.1"
          disabled={session.active}
          value={session.settings.temperature}
          onchange={(e) => session.changeSetting("temperature", +e.currentTarget.value)}
        /><output>{session.settings.temperature.toFixed(1)}</output></span
      ></label
    >
    <label
      >Max output tokens <select
        disabled={session.active}
        value={session.settings.maxTokens}
        onchange={(e) => session.changeSetting("maxTokens", +e.currentTarget.value)}
        >{#each [64, 128, 256] as n}<option value={n}>{n}</option>{/each}</select
      ></label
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
  </div>
{:else if panel === "model"}
  <div class="pad model-body">
    <div class="model-name">
      <div class="model-tile"><Icon name="cpu" size={24} /></div>
      <div>
        <b>{modelName}</b>
        <p>4-bit · 294 MB weights</p>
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
    {#if session.error && session.turns === 0}<div class="error">{session.error}</div>{/if}
  </div>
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
