<script>
  import ModelFiles from "./ModelFiles.svelte";
  import { defaultLog } from "./session-journal.js";
  import template from "./corduroy.toml?raw";

  let { session, open } = $props();
  const id = $props.id();
  let doc = $derived(session.agent.document);
  let provider = $derived(doc.providers[doc.provider]);
  let overridesFor = $state("");
  let model = $derived(overridesFor || doc.model);
  let error = $state("");
  const nativeSections = template.split("# Native Corduroy options")[1].split("\n")
    .filter(line => line.startsWith("#")).map(line => line.replace(/^# ?/, "")).join("\n")
    .split(/\n(?=\[)/).slice(1);

  function change(path, event, value, previous) {
    const input = event.currentTarget;
    try {
      if (!input.validity.valid) throw new Error(input.validationMessage);
      session.changeSetting(path, value);
      error = "";
    } catch (cause) {
      input.value = previous ?? "";
      error = cause.message;
    }
  }
</script>

{#snippet numberField(path, label, help, value, placeholder, min = 0, max = Number.MAX_SAFE_INTEGER, step = 1)}
  <label class="config-field">
    <span>{label}<code>{path.at(-1)}</code></span>
    <input type="number" {min} {max} {step} {placeholder} value={value ?? ""} disabled={session.active}
      onchange={(e) => change(path, e, e.currentTarget.value === "" ? undefined : e.currentTarget.valueAsNumber, value)} />
    <small>{help}</small>
  </label>
{/snippet}
{#snippet choice(path, label, help, value, options)}
  <label class="config-field">
    <span>{label}<code>{path.at(-1)}</code></span>
    <select disabled={session.active} value={value === undefined ? "" : String(value)}
      onchange={(e) => {
        const raw = e.currentTarget.value;
        change(path, e, raw === "" ? undefined : raw === "true" ? true : raw === "false" ? false : raw, value);
      }}>
      {#each options as [key, title]}<option value={key}>{title}</option>{/each}
    </select>
    <small>{help}</small>
  </label>
{/snippet}

<div class="config-settings">
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <details open>
    <summary>Agent and run limits</summary>
    <label class="config-field">
      <span>System prompt<code>system</code></span>
      <textarea rows="3" value={doc.system ?? ""} disabled={session.active}
        onchange={(e) => change(["system"], e, e.currentTarget.value || undefined, doc.system)}></textarea>
      <small>Starts each action prompt. Use {'{workspace}'} for the working directory.</small>
    </label>
    <label class="config-field">
      <span>Active provider<code>provider</code></span>
      <input list={id + "-providers"} required value={doc.provider} disabled={session.active}
        onchange={(e) => change(["provider"], e, e.currentTarget.value.trim(), doc.provider)} />
      <datalist id={id + "-providers"}>{#each Object.keys(doc.providers) as name}<option value={name}></option>{/each}</datalist>
      <small>Choose a saved provider or enter a new name to start a browser provider with its defaults. The Model panel’s Change model sets the provider and the model together.</small>
    </label>
    <div class="config-field">
      <span>Selected model<code>model</code></span><strong>{session.modelName}</strong>
      <button class="small-btn" disabled={session.active} onclick={() => open("start")}>Change model</button>
      <small>To run your own model in this tab, choose a local ONNX export.</small>
      <ModelFiles {session} />
    </div>
    {@render numberField(["max_turns"], "Max model turns per run", "Each provider request uses one turn. Zero stops before the first request.", doc.max_turns, "25", 0, 4294967295)}
    {@render numberField(["max_seconds"], "Run time limit", "Seconds per run, including a pending model request. Leave blank for unlimited time.", doc.max_seconds, "Unlimited")}
    {@render numberField(["max_output_tokens"], "Run output budget", "Total generated tokens across requests. The harness checks the budget before the next request.", doc.max_output_tokens, "Unlimited")}
    <label class="config-field">
      <span>Session log path<code>log</code></span>
      <input value={doc.log ?? ""} placeholder={defaultLog} disabled={session.active}
        onchange={(e) => change(["log"], e, e.currentTarget.value || undefined, doc.log)} />
      <small>Moves the live journal and its history. Relative paths start in /workspace. {'{data}'} expands to /workspace/.corduroy.</small>
    </label>
  </details>
  <details>
    <summary>Model provider</summary>
    <code class="section-path">[providers.{JSON.stringify(doc.provider)}]</code>
    <div class="config-field"><span>Provider kind<code>kind</code></span><strong>{provider.kind}</strong><small>{session.hosted ? provider.base_url : "ONNX models run on the device through Transformers.js."}</small></div>
    {#if session.hosted}
      {@render choice(["providers", doc.provider, "thinking"], "Thinking", "How much a model that reasons is asked to.", provider.thinking, [["","Model default"],["off","Off"],["low","Low"],["medium","Medium"],["high","High"],["max","Max"]])}
    {/if}
    {@render numberField(["providers", doc.provider, "temperature"], "Temperature", "Zero selects greedy generation. Leave blank to use the model’s sampling settings.", provider.temperature, "Model default", 0, 2, "any")}
    {@render numberField(["providers", doc.provider, "max_tokens"], "Max tokens per response", "Automatic uses the model’s output limit or a share of its context. Each pass fits the remaining context.", provider.max_tokens, "Automatic", 1, 4294967295)}
    {@render choice(["providers",doc.provider,"streaming"], "Stream responses", "Show generated text as it arrives. The final response is recorded in either mode.", provider.streaming, [["","Default · On"],["true","On"],["false","Off"]])}
  </details>
  <details>
    <summary>Model-specific limits</summary>
    <code class="section-path">[providers.{JSON.stringify(doc.provider)}.models.{JSON.stringify(model)}]</code>
    <label class="config-field"><span>Limits for model</span>
      <input list={id + "-models"} value={model} disabled={session.active}
        onchange={(e) => { const name = e.currentTarget.value.trim(); overridesFor = name === doc.model ? "" : name; e.currentTarget.value = overridesFor || doc.model; }} />
      <datalist id={id + "-models"}>{#each [...new Set([doc.model, ...Object.keys(provider.models ?? {})])] as name}<option value={name}></option>{/each}</datalist>
      <small>Pick or name a model to edit its overrides. They take effect when that model and provider are selected.</small>
    </label>
    {@render numberField(["providers", doc.provider, "models", model, "context_tokens"], "Context window", "Total space for prompt, tools, and response, bounded by the loaded model’s capacity.", provider.models?.[model]?.context_tokens, "Model default", 1)}
    {@render numberField(["providers", doc.provider, "models", model, "output_tokens"], "Model output limit", "Default response budget for this model when the provider’s max_tokens is automatic.", provider.models?.[model]?.output_tokens, "Model default", 1)}
  </details>
  <details>
    <summary>Workbench</summary>
    <code class="section-path">[workbench]</code>
    {@render choice(["workbench","plan_before_acting"], "Plan before acting", "Use a short planning pass before the first action. For a model in this tab only.", doc.workbench?.plan_before_acting, [["","Default · Off"],["true","On"],["false","Off"]])}
    {@render choice(["workbench","attach_file"], "Attach selected file", "Include the selected file’s text prefix in the next model request.", doc.workbench?.attach_file, [["","Default · On"],["true","On"],["false","Off"]])}
    {@render choice(["workbench","require_token"], "Require session token", "Require a token from Credentials for chat and manual shell commands.", doc.workbench?.require_token, [["","Default · Off"],["true","On"],["false","Off"]])}
    {@render choice(["workbench","shell"], "Shell", "What bash runs in, from when the session’s shell starts.", doc.workbench?.shell, [["","Default · Automatic"],["auto","Automatic"],["linux","Linux"],["just-bash","Just Bash"]])}
    {@render choice(["workbench","network"], "Linux network", "Package archives only, or nothing at all, from when Linux starts.", doc.workbench?.network, [["","Default · Packages"],["packages","Packages"],["none","None"]])}
    {@render choice(["workbench","runtime"], "Runtime", "Auto tries WebGPU and falls back to CPU. Changing runtime releases the loaded model.", doc.workbench?.runtime, [["","Default · Auto"],["auto","Auto · WebGPU / CPU"],["wasm","CPU · WebAssembly"]])}
    {@render choice(["workbench","weight_variant"], "Weight variant", "Choose from the complete weight sets available for the selected model.", doc.workbench?.weight_variant, [["","Model default"],...(session.localModel?.variants.map(v => [v.dtype,v.dtype]) ?? [["q4","q4"]])])}
  </details>
  <details>
    <summary>Native-only options</summary>
    <p>These options require the native Corduroy host. The agent file includes them as commented examples.</p>
    {#each nativeSections as section}
      <details class="native-option"><summary>{section.split("\n")[0].split("#")[0].trim()}</summary><pre>{section.trim()}</pre></details>
    {/each}
  </details>
  <button class="small-btn" disabled={session.active} onclick={() => open("agent")}>Edit corduroy.toml</button>
</div>
