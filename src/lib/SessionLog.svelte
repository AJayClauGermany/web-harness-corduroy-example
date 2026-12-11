<script>
  import { tick } from "svelte";
  import Icon from "./Icon.svelte";
  import { elapsed, panels } from "./workbench.js";

  let { session, inspect, open } = $props();
  let list = $state();
  const sourceColor = (source) => panels.find((panel) => panel.id === source)?.color || "neutral";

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
    <i class={"event-dot " + sourceColor(event.source)}></i>
    <code>{event.name}</code>
    {#if event.name === "stream.delta"}<span class="chunk-preview">{event.detail}</span>{/if}
    <small>{elapsed(event.time)}</small><Icon name="right" size={12} />
  </button>
{/snippet}

<button class="journal-link" title="Open the live journal in File viewer" onclick={() => { session.selectFile(session.journal); open("viewer"); }}>
  <Icon name="file" size={13}/>{session.journal.name}
</button>
<div class="subhead">
  <span><i class="dot green"></i>{session.events.length} events</span>
  <label class="stream-filter"><input type="checkbox" bind:checked={session.showStreamedText} />Show streamed text</label>
</div>
<div class="event-list" bind:this={list}>
  {#each session.logRows as row (row.event.id)}
    {#if row.event.name !== "stream.delta"}
      {@render eventRow(row.event)}
    {:else if session.showStreamedText}
      <button class="event-row" aria-expanded={row.expanded} onclick={() => (row.expanded = !row.expanded)}>
        <i class={"event-dot " + sourceColor(row.event.source)}></i>
        <code>Streamed text</code><span class="counter">{row.count} {row.count === 1 ? "chunk" : "chunks"}</span>
        <small>{elapsed(row.event.time)}</small><Icon name={row.expanded ? "down" : "right"} size={12} />
      </button>
      {#if row.expanded}
        <div class="stream-chunks">
          {#each session.events.slice(row.event.id - 1, row.event.id - 1 + row.count) as event (event.id)}
            {@render eventRow(event)}
          {/each}
        </div>
      {/if}
    {/if}
  {/each}
</div>

<style>
  .stream-filter { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
  .stream-chunks { padding-left: 14px; }
  .chunk-preview { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font: 11px var(--mono); }
  .counter { font: 10px var(--mono); }
</style>
