<script>
  import ChatMarkdown from "./ChatMarkdown.svelte";
  import Icon from "./Icon.svelte";

  let { parts, inspect, debug = false, pending = false } = $props();
  const chatKinds = new Set(["text", "tool", "reasoning", "plan", "error"]);
  let visibleParts = $derived(debug ? parts : parts.filter((part) => chatKinds.has(part.kind)));
  const icons = { context: "folder", model: "cpu", plan: "network", reasoning: "network", error: "alert" };
  const tools = { bash: "terminal", read: "book", write: "file", edit: "edit" };
</script>

<div class="turn-parts">
  {#each visibleParts as part (part)}
    {#if part.kind === "text"}
      {#if part.content}<ChatMarkdown content={part.content} streaming={pending && part === parts.at(-1)} />{/if}
    {:else if part.kind === "error" && !debug}
      <p class="error" role="alert">{part.title}</p>
    {:else}
      {@const running = part.status === "Running" || part.status === "Thinking"}
      <details class="step" class:running class:failed={part.status === "Failed"} class:planning={part.kind === "plan" || part.kind === "reasoning"}>
        <summary>
          <span class="step-icon"><Icon name={icons[part.kind] ?? tools[part.title] ?? "plug"} size={14} /></span>
          <span class="step-title" role={part.kind === "error" ? "alert" : undefined}>
            {part.kind === "reasoning" ? "Reasoning" : part.title}
            {#if part.kind === "tool" && (part.input?.path || part.input?.command)}
              <code>{part.input.path || part.input.command}</code>
            {/if}
          </span>
          <span class="step-status">{part.status}</span>
          <span class="chevron"><Icon name="right" size={11} /></span>
        </summary>
        <div class="step-body">
          {#if part.kind === "tool"}
            <strong>Input</strong><pre>{JSON.stringify(part.input, null, 2)}</pre>
            {#if part.output !== undefined}
              <strong>Result</strong><pre>{part.output === "" ? "(no output)" : part.output}</pre>
            {/if}
          {:else if part.kind === "reasoning" || part.kind === "plan"}
            <ChatMarkdown content={part.kind === "reasoning" ? part.content : part.detail} streaming={part.kind === "reasoning" && running} />
          {:else if part.kind !== "error"}
            <p>{part.detail}</p>
          {/if}
          {#if debug}
            <div class="links">
              <button onclick={() => inspect(part.id)}>Event #{part.id} ↗</button>
              {#if part.endId && part.endId !== part.id}
                <button onclick={() => inspect(part.endId)}>End #{part.endId} ↗</button>
              {/if}
            </div>
          {/if}
        </div>
      </details>
    {/if}
  {:else}
    {#if pending}<p role="status">Working…</p>{/if}
  {/each}
</div>

<style>
  .turn-parts { display: grid; gap: 5px; margin-top: 5px; }
  .step { min-width: 0; border: 1px solid var(--line); border-radius: 4px; background: var(--paper); }
  summary { display: flex; align-items: center; gap: 7px; padding: 5px 7px; cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
  .step-icon { display: grid; place-items: center; flex: none; width: 22px; height: 22px; border: 1px solid var(--outline); border-radius: 3px; background: var(--green-surface); }
  .step-title { min-width: 0; font-size: 12px; font-weight: 650; overflow-wrap: anywhere; }
  .step-title code { display: block; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; font-weight: normal; }
  .step-status { margin-left: auto; white-space: nowrap; font: 10px var(--mono); color: var(--muted); }
  .running .step-icon, .planning .step-icon { background: var(--purple); }
  .failed .step-icon { background: var(--peach); }
  .chevron { display: inline-flex; }
  details[open] .chevron { transform: rotate(90deg); }
  .step-body { border-top: 1px dotted var(--line); padding: 7px 9px; }
  .step-body p { margin: 0; }
  .step-body strong, .links button { font: 10px var(--mono); }
  .step-body pre { max-height: 14em; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; padding: 6px; margin: 4px 0; background: var(--code-bg); font-size: 11px; }
  .links { display: flex; gap: 10px; margin-top: 4px; }
  .links button { padding: 2px 0; text-decoration: underline; }
  @media (prefers-reduced-motion: no-preference) {
    .running .step-icon { animation: breathe 1.4s ease-in-out infinite alternate; }
    @keyframes breathe { to { background: var(--pulse); border-color: #90849f; } }
  }
</style>
