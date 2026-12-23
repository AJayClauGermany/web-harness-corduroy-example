<script>
  import { elapsed } from "./workbench.js";
  let { session, inspect } = $props();
  let steps = $derived.by(() => {
    const turn = session.turnContext;
    if (!turn) return [];
    return session.logRows.filter(({ event }) =>
      event.id >= turn.firstEvent && event.id <= (turn.lastEvent ?? Infinity) && event.name !== "stream.delta"
    );
  });
</script>

<section class="harness-trace">
  <h3>Model calls{session.turns ? " · Turn " + session.turns : ""}</h3>
  {#if session.passes.length}
    <p>Prompt tokens include the formatted messages and tool definitions sent in each pass.</p>
    {#each session.passes as pass, i}
      <div class="pass">
        <div class="pass-heading"><b>{i + 1}. {pass.phase}</b><span>{pass.device === "hosted" ? pass.model : pass.device === "wasm" ? "CPU" : "WebGPU"} · {pass.status}</span></div>
        <div class="pass-counts">
          <span><strong>{pass.inputTokens?.toLocaleString() ?? "—"}</strong> prompt tokens</span>
          <span><strong>{pass.outputTokens ?? "—"} / {pass.outputLimit}</strong> output tokens</span>
        </div>
        {#if pass.cost !== undefined || pass.seconds}
          <div class="pass-counts">
            <span><strong>${pass.cost?.toFixed(5) ?? "—"}</strong> cost</span>
            <span><strong>{pass.seconds?.toFixed(1) ?? "—"}</strong> seconds</span>
          </div>
        {/if}
        {#if pass.contextWindow && pass.inputTokens !== undefined}
          <div class="context-meter">
            <meter aria-label="Prompt tokens in context window" value={pass.inputTokens} max={pass.contextWindow}></meter>
            <span>Context window · {pass.contextWindow.toLocaleString()} tokens</span>
          </div>
        {/if}
        <div class="pass-foot"><span>{pass.messageCount} messages · {pass.toolCount} tools</span><button onclick={() => inspect(pass.requestId)}>Harness request ↗</button></div>
      </div>
    {/each}
  {:else}
    <p>{session.turns ? "No tokenized model input for this turn yet." : "Each planning and action pass will show its prompt size and generated tokens here."}</p>
  {/if}
  {#if steps.length}
    <h3>Turn events</h3>
    {#each steps as {event} (event.id)}
      <button class="detail-event" onclick={() => inspect(event.id)}><code>{event.name}</code><span>+{elapsed(event.time)} ↗</span></button>
    {/each}
  {/if}
</section>
