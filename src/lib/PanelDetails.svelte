<script>
  import { attachmentText, contextLimits, elapsed, panels } from "./workbench.js";
  import { workspaceTools } from "./workspace-tools.js";

  let { panel, session, inspect } = $props();
  const bytes = (text) => new TextEncoder().encode(text).length;
  const number = (value) => value.toLocaleString();
  let context = $derived(session.turnContext);
  let sources = $derived.by(() => {
    if (panel !== "log") return [];
    const counts = new Map();
    for (const { event, count } of session.logRows)
      counts.set(event.source, (counts.get(event.source) ?? 0) + count);
    return panels.filter((p) => counts.has(p.id)).map((p) => [p.name, number(counts.get(p.id))]);
  });
  let selected = $derived(session.file);
  let attached = $derived(attachmentText(selected, session.settings));

  function downloadLog() {
    const data = { sessionId: session.sessionId, events: session.events };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "corduroy-" + session.sessionId + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
</script>

{#snippet facts(title, rows)}
  <section>
    <h3>{title}</h3>
    <dl>
      {#each rows as [label, value]}
        <div><dt>{label}</dt><dd>{value}</dd></div>
      {/each}
    </dl>
  </section>
{/snippet}

{#snippet activity(title, rows)}
  <section>
    <h3>{title}</h3>
    {#each rows as { event } (event.id)}
      <button class="detail-event" onclick={() => inspect(event.id)}>
        <code>{event.name}</code><span>+{elapsed(event.time)} ↗</span>
      </button>
    {/each}
  </section>
{/snippet}

<aside class="panel-details" aria-label="Panel details">
  {#if panel === "harness"}
    {#if context}
      <section><h3>Turn {session.turns} input</h3><p class="prompt">{context.input}</p></section>
      {@render facts("Assembled context", [
        ["Earlier chat messages", context.history],
        ["Attached file", context.file ?? "None"],
        ...(context.file ? [["Attached text", number(context.fileUnits) + " of " + number(context.fileTotal) + " UTF-16 units"]] : []),
      ])}
    {:else}
      <section><h3>First turn</h3><p>Send a chat message to inspect its input, attached context and model calls here.</p></section>
    {/if}
    <section>
      <h3>Available tools</h3>
      {#each workspaceTools as tool}
        <div class="signature"><strong>{tool.name}</strong><code>({tool.parameters.required.join(", ")})</code></div>
      {/each}
    </section>
  {:else if panel === "viewer"}
    {@render facts("Document statistics", [
      ["File", selected.name],
      ["Characters", number([...selected.text].length)],
      ["Words", number(selected.text.match(/\S+/gu)?.length ?? 0)],
      ["UTF-8 bytes", number(bytes(selected.text))],
    ])}
    {@render facts("Next model turn", [
      ["File attachment", session.settings.attachFile ? "Enabled" : "Disabled"],
      ["Text included", number(attached.length) + " of " + number(selected.text.length) + " UTF-16 units"],
    ])}
  {:else if panel === "files"}
    {@render facts("Workspace storage", [
      ["Files", session.files.length],
      ["Total UTF-8 bytes", number(session.files.reduce((total, file) => total + bytes(file.text), 0))],
    ])}
    <section><h3>File sizes</h3>
      {#each session.files as file}
        <button class="detail-event" aria-pressed={session.fileName === file.name} onclick={() => session.selectFile(file)}>
          <code>{file.name}</code><span>{number(bytes(file.text))} B</span>
        </button>
      {/each}
    </section>
  {:else if panel === "chat"}
    {@render facts("Conversation", [
      ["Model turns", session.turns],
      ["Shell commands", session.messages.filter((m) => m.role === "shell").length],
      ["Completed replies", session.logRows.filter((row) => row.event.name === "response.complete").length],
    ])}
    {@render facts("Next model turn", [
      ["Selected attachment", session.settings.attachFile ? session.fileName : "None"],
      ["Output limit per pass", session.settings.maxTokens + " tokens"],
      ["Planning", session.settings.planBeforeActing ? "Enabled" : "Disabled"],
    ])}
    {#if session.messages.length}
      {@render activity("Recent chat events", session.logRows.filter((r) => r.event.source === "chat").slice(-5))}
    {/if}
  {:else if panel === "log"}
    {@render facts("Events by source", sources)}
    <section><h3>Session record</h3><p>Save all {session.events.length} events, including grouped and hidden chunks, with their timestamps and payloads.</p>
      <button class="small-btn" onclick={downloadLog}>Download log (.json)</button>
    </section>
  {:else if panel === "vault"}
    {@render facts("Credential scope", [
      ["Session", session.sessionId],
      ["Required for chat and shell", session.settings.requireToken ? "Yes" : "No"],
      ["Lifetime", "Current session"],
    ])}
    {#if session.logRows.some((r) => r.event.source === "vault")}
      {@render activity("Recent credential events", session.logRows.filter((r) => r.event.source === "vault").slice(-5))}
    {/if}
  {:else if panel === "config"}
    {@render facts("Context limits", [
      ["Chat messages including input", contextLimits.messages],
      ["Text per message", number(contextLimits.messageUnits) + " UTF-16 units"],
      ["Selected file prefix", number(contextLimits.fileUnits) + " UTF-16 units"],
    ])}
    {@render activity("Recent configuration changes", session.logRows.filter((r) => r.event.source === "config").slice(-5))}
  {:else if panel === "model"}
    {@render facts("Execution", [
      ["Backend", session.device === "wasm" ? "CPU · WebAssembly" : session.device === "webgpu" ? "WebGPU" : "Awaiting load"],
      ["Generation", session.settings.temperature === 0 ? "Greedy" : "Sampling"],
      ["Output limit per action", session.settings.maxTokens + " tokens"],
    ])}
    {#if session.passes.length}
      {@const pass = session.passes.at(-1)}
      {@render facts("Latest model pass", [
        ["Phase", pass.phase], ["Status", pass.status], ["Prompt tokens", number(pass.inputTokens)],
        ["Generated tokens", pass.outputTokens ?? "—"],
        ...(pass.contextWindow ? [["Model context window", number(pass.contextWindow) + " tokens"]] : [])
      ])}
    {:else}
      <section><h3>Model usage</h3><p>Prompt and generated token counts appear when the harness calls the model.</p></section>
    {/if}
  {/if}
</aside>
