<script>
  import { tick } from "svelte";
  import Icon from "./Icon.svelte";
  import { elapsed, panels } from "./workbench.js";

  let { session, inspect, open } = $props();
  let list = $state();
  const sourceColor = (source) => panels.find((panel) => panel.id === source)?.color || "neutral";

  const topicIcons = {
    process: "terminal", session: "book", fs: "folder", config: "sliders", harness: "chip",
    message: "chat", context: "folder", credential: "key", file: "file", shell: "terminal",
    stream: "activity", reasoning: "network", plan: "network", model: "cpu", usage: "activity", request: "up",
    response: "chat", tool: "plug", signal: "network", run: "play", turn: "activity",
    "tool/start": "play", "tool/wait": "clock", "tool/result": "inbox", "runtime.error": "alert", "tool.error": "alert",
    "harness.ready": "check", "run/end": "check", "shell.error": "alert",
  };
  function eventIcon(event) {
    return topicIcons[event.name] ?? topicIcons[event.name.split(/[./]/)[0]] ??
      panels.find((panel) => panel.id === event.source)?.icon ?? "log";
  }

  $effect.pre(() => {
    if (!list || !session.events.length) return;
    const viewport = list;
    if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 4) {
      tick().then(() => { viewport.scrollTop = viewport.scrollHeight; });
    }
  });
</script>

{#snippet eventRow(event)}
  <button class="event-row" onclick={() => inspect(event.id)}>
    <span class={"event-icon " + sourceColor(event.source)}><Icon name={eventIcon(event)} size={12} /></span>
    <code>{event.name}</code>
    <small>{elapsed(event.time)}</small><Icon name="right" size={12} />
  </button>
{/snippet}

<button class="journal-link" title="Open the live journal in File viewer" onclick={() => { session.selectFile(session.journal); open("viewer"); }}>
  <Icon name="file" size={13}/>{session.journal.name}
</button>
<div class="subhead">
  <span><i class="dot green"></i>{session.events.length} events</span>
</div>
<div class="event-list" bind:this={list}>
  {#each session.logRows as row (row.event.id)}
    {@render eventRow(row.event)}
  {/each}
</div>

<style>
  .event-icon { display: grid; place-items: center; width: 17px; height: 17px; flex: none; border-radius: 3px; }
</style>
