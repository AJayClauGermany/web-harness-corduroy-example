<script>
  import { onMount, tick } from "svelte";
  import Icon from "./lib/Icon.svelte";
  import Card from "./lib/ui/Card.svelte";
  import nativeAgentFile from "./lib/reference/ollama-init.toml.txt?raw";
  import HarnessTrace from "./lib/HarnessTrace.svelte";
  import PanelDetails from "./lib/PanelDetails.svelte";
  import PanelContent from "./lib/PanelContent.svelte";
  import Start from "./lib/Start.svelte";
  import { openRouter } from "./lib/gateways.js";
  import { finishSignIn } from "./lib/openrouter.js";
  import { panels, panelNeighbors, elapsed, stages } from "./lib/workbench.js";
  import { Session } from "./lib/session.svelte.js";
  let session = $state(new Session());
  let theme = $state(globalThis.document?.documentElement.style.colorScheme || "system");
  function changeTheme(value) {
    theme = value;
    document.documentElement.style.colorScheme = value === "system" ? "" : value;
    try {
      if (value === "system") localStorage.removeItem("corduroy.theme");
      else localStorage.setItem("corduroy.theme", value);
    } catch {
      // The current page still uses the selected theme when storage is unavailable.
    }
  }
  // A page opens on the start screen, and so does one a person comes back to from OpenRouter.
  onMount(async () => {
    try {
      const signedIn = await finishSignIn(location.href, sessionStorage);
      if (signedIn) session.setKey(openRouter, signedIn.key, signedIn.remember);
    } catch (error) {
      session.error = error.message;
    }
    if (new URLSearchParams(location.search).has("code"))
      history.replaceState(null, "", location.pathname + location.hash);
    await open("start");
  });
  async function begin() {
    dialog.close();
    await tick();
    document.querySelector(".composer textarea")?.focus();
  }
  let dialog = $state();
  let board = $state();
  let dialogTitle;
  let columns = $state(3);
  let mode = $state("");
  let eventId = $state(1);
  let selectedEvent = $derived(session.events[eventId - 1]);
  let previousEventId = $derived(session.adjacentEventId(eventId, -1));
  let nextEventId = $derived(session.adjacentEventId(eventId, 1));
  let fileName = $state("");
  let fileText = $state("");
  let formError = $state("");
  let returnPanel = $state("");
  let expanded = $derived(panels.find((panel) => panel.id === mode));
  let neighbors = $derived(expanded ? panelNeighbors(expanded, columns) : []);
  const arrows = { left: "←", up: "↑", down: "↓", right: "→" };
  function readBoardColumns() {
    if (board) columns = Number(getComputedStyle(board).getPropertyValue("--board-columns")) || 3;
  }
  async function moveToPanel(panel) {
    mode = panel.id;
    await tick();
    dialogTitle.focus();
  }
  async function open(next) {
    if (panels.some((p) => p.id === mode)) returnPanel = mode;
    formError = "";
    if (next === "agent") {
      fileName = session.agentFile.name;
      fileText = session.agentFile.text;
    } else if (next === "edit" || next === "add") {
      fileName = next === "edit" ? session.file.name : "";
      fileText = next === "edit" ? session.file.text : "";
    }
    mode = next;
    await tick();
    if (!dialog.open) {
      readBoardColumns();
      dialog.showModal();
    }
  }
  function close() {
    if (returnPanel && returnPanel !== mode) {
      mode = returnPanel;
      returnPanel = "";
    } else dialog.close();
  }
  function inspect(id) {
    eventId = id;
    open("event");
  }
  async function saveFile() {
    if (session.active) return;
    const name = fileName.trim();
    if (!name || (mode === "add" && /[/\\]/.test(name)) || name === "." || name === "..") {
      formError = "Enter a filename without a directory path.";
      return;
    }
    if (mode === "add" && session.files.some((file) => file.name === name)) {
      formError = "A file with that name already exists.";
      return;
    }
    try {
      await session.workspace.write(name, fileText);
    } catch (error) {
      formError = error.message;
      return;
    }
    if (mode !== "agent") session.selectedName = name;
    session.record(
      "files",
      mode === "add" ? "file.create" : "file.write",
      "Saved /workspace/" + name,
    );
    close();
  }
  const guide = [
    [
      "Open a workspace file",
      "Choose a file in File system. File viewer shows its contents and lets you edit them. The harness can attach the selected file to your next message.",
    ],
    [
      "Send a message",
      "The model you chose at the start answers, through a gateway or in this tab. A model in the tab is downloaded with the first message. Try asking it to write a file and count the lines with bash.",
    ],
    [
      "Follow the turn",
      "The center panel follows input, context assembly, the model call, and streaming output. Select any event in Session log to inspect it and step through adjacent events.",
    ],
    [
      "Lend the shell a key",
      "In Credentials, let the shell use a key masked. Its programs find a stand-in, and the page puts the real value in only on the way to that key’s own host. Try !env, then a request to the host, and see each use in Session log.",
    ],
    [
      "Change one setting",
      "Try the same prompt with a different temperature or turn off the file attachment.",
    ],
  ];
</script>

<svelte:window onresize={readBoardColumns} />

{#snippet chatDebugToggle()}
  <label class="chat-debug" title="Show harness steps and session event links in chat">
    <input type="checkbox" bind:checked={session.chatDebug} />Debug
  </label>
{/snippet}

<header class="topbar">
  <div class="top-inner">
    <a class="brand" href="#workbench"
      ><span class="brand-icon"><Icon name="brand" size={26} stroke={2.1} /></span>Corduroy<span
        class="brand-slash">/</span
      ><span class="brand-lab">Lab</span></a
    >
    <nav aria-label="Workspace navigation">
      <a class="nav-active" href="#workbench"><Icon name="grid" size={15} />Workbench</a><button
        onclick={() => open("guide")}><Icon name="book" size={16} />Field guide</button
      >
    </nav>
    <div class="top-actions">
      <select class="theme-picker" aria-label="Color theme" value={theme} onchange={(event) => changeTheme(event.currentTarget.value)}>
        <option value="system">System theme</option>
        <option value="light">Light theme</option>
        <option value="dark">Dark theme</option>
      </select>
      <button class="small-btn" disabled={session.active} onclick={() => open("start")}><Icon name="cpu" size={13} />{session.modelName}</button>
    </div>
  </div>
</header>
<main id="workbench">
  <div class="hero">
    <div>
      <div class="breadcrumb">
        <Icon name="terminal" size={14} />Workspace <span>/</span> Playground
      </div>
      <h1>Harness workbench</h1>
      <p>Try an agent on any model, sandboxed in this tab, one event at a time.</p>
    </div>
    <button class="raised" disabled={session.active} onclick={() => open("new")}
      ><Icon name="plus" size={16} />New session</button
    >
  </div>
  <div class="board-label">
    <span><Icon name="grid" size={13} />System overview</span><span class="board-rule"></span><code
      >3 × 3</code
    >
  </div>
  {#key session}
    <div class="board" bind:this={board}>
      {#each panels as panel, i (panel.id)}
        <Card
          id={"panel-" + panel.id}
          class={"panel-" + panel.id}
          aria-labelledby={"title-" + panel.id}
        >
          <div class="panel-header">
            <span class={"icon-tile " + panel.color}><Icon name={panel.icon} size={18} /></span>
            <h2 id={"title-" + panel.id}>{panel.name}</h2>
            {#if panel.id === "chat"}{@render chatDebugToggle()}{/if}
            <span class="panel-num">{String(i + 1).padStart(2, "0")}</span>
            {#if panel.id !== "extra"}<button
                class="expand icon-btn"
                aria-label={"Expand " + panel.name}
                onclick={() => open(panel.id)}><Icon name="expand" size={13} /></button
              >{/if}
          </div>
          <PanelContent panel={panel.id} {session} {open} {inspect} />
        </Card>
      {/each}
    </div>
  {/key}
  <footer>
    <span><i class="dot green"></i>Session <code>{session.sessionId}</code></span><span
      ><Icon name="network" size={13} />In-browser · WebAssembly</span
    >
  </footer>
</main>
<dialog
  aria-labelledby="dialog-title"
  class:panel-dialog={!!expanded}
  bind:this={dialog}
  onclose={() => {
    mode = "";
    returnPanel = "";
  }}
>
  <div class="dialog-bar">
    <b id="dialog-title" tabindex="-1" bind:this={dialogTitle}
      >{expanded?.name ??
        {
          start: "Start",
          event: "Event inspector",
          guide: "Field guide",
          new: "Start a new session",
          add: "Add a file",
          edit: "Edit file",
          agent: "Edit corduroy.toml",
        }[mode]}</b>
    {#if expanded?.id === "chat"}{@render chatDebugToggle()}{/if}
    {#if expanded}
      <div class="panel-navigation" role="group" aria-label="Adjacent panels">
        {#each neighbors as { direction, target } (direction)}
          {@const label = target ? `Move ${direction} to ${target.name}` : `No panel ${direction}`}
          <button
            class="icon-btn"
            disabled={!target}
            title={label}
            aria-label={label}
            onclick={() => moveToPanel(target)}>{arrows[direction]}</button>
        {/each}
      </div>
    {/if}
    <button class="icon-btn" aria-label="Close dialog" onclick={close}
      ><Icon name="close" size={18} /></button
    >
  </div>
  {#if expanded}
    {#key expanded.id}
      <div class="expanded">
        <div class={"expanded-main panel-" + expanded.id}>
          <PanelContent panel={expanded.id} {session} {open} {inspect} />
          {#if expanded.id === "harness"}
            <section class="agent-documents" aria-label="Agent configuration documents">
              <details open><summary>Active corduroy.toml</summary><pre>{session.agentFile.text}</pre></details>
              <details><summary>Native reference · corduroy init ollama</summary><pre>{nativeAgentFile}</pre></details>
              <a href="https://github.com/AJayClauGermany/corduroy-harness/blob/c716f83786dc124db4046149337daa6e804aa60b/docs/reference/agent-file.md" target="_blank" rel="noreferrer">Agent-file option reference ↗</a>
            </section>
            <HarnessTrace {session} {inspect} />
          {/if}
        </div>
        <PanelDetails panel={expanded.id} {session} {inspect} />
      </div>
    {/key}
  {:else if mode === "event" && selectedEvent}
    <div class="dialog-pad">
      <div class="event-meta">
        <span class={"pill " + panels.find((p) => p.id === selectedEvent.source)?.color}
          >{panels.find((p) => p.id === selectedEvent.source)?.name}</span
        ><code>+{elapsed(selectedEvent.time)}</code>
      </div>
      <h3>{selectedEvent.name}</h3>
      {#if selectedEvent.stage >= 0}<small class="trace-stage"
          >Loop stage · {stages[selectedEvent.stage]}</small
        >{/if}
      <p class="event-detail">{selectedEvent.detail}</p>
      {#if selectedEvent.payload}<pre>{selectedEvent.payload}</pre>{/if}
      <div class="event-nav">
        <button class="small-btn" disabled={!previousEventId} onclick={() => (eventId = previousEventId)}
          >← Previous</button
        ><code>{eventId} / {session.events.length}</code><button
          class="small-btn"
          disabled={!nextEventId}
          onclick={() => (eventId = nextEventId)}>Next →</button
        >
      </div>
    </div>
  {:else if mode === "start"}
    {#key session}<Start {session} {begin} />{/key}
  {:else if mode === "guide"}
    <div class="dialog-pad guide">
      <p>
        This browser workbench runs a Corduroy turn using a workspace, an event log, and a model
        in this tab or behind an API.
      </p>
      <ol>
        {#each guide as [title, body]}<li>
            <b>{title}</b>
            <p>{body}</p>
          </li>{/each}
      </ol>
      <a href="https://github.com/AJayClauGermany/corduroy-harness" target="_blank" rel="noreferrer"
        >Corduroy harness reference ↗</a
      >
    </div>
  {:else if mode === "new"}
    <div class="dialog-pad">
      <p>Start with fresh chat, events, workspace files, and configuration. Your model, API key and shell settings carry over, and Linux starts anew.</p>
      <div class="dialog-actions">
        <button class="small-btn" onclick={close}>Cancel</button><button
          class="raised"
          onclick={() => {
            session = new Session(session);
            session.startShell();
            dialog.close();
          }}>Start session</button
        >
      </div>
    </div>
  {:else if mode === "edit" || mode === "add" || mode === "agent"}
    <form
      class="dialog-pad file-form"
      onsubmit={(e) => {
        e.preventDefault();
        saveFile();
      }}
    >
      <label
        >Filename<input
          required
          maxlength="80"
          readonly={mode !== "add"}
          bind:value={fileName}
          placeholder="example.md"
        /></label
      ><label>Contents<textarea rows="9" bind:value={fileText}></textarea></label>
      {#if formError}<p class="error" role="alert">{formError}</p>{/if}
      <div class="dialog-actions">
        <button class="small-btn" type="button" onclick={close}>Cancel</button><button
          class="raised">Save file</button
        >
      </div>
    </form>
  {/if}
</dialog>
