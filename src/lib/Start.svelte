<script>
  import { onMount, untrack } from "svelte";
  import Icon from "./Icon.svelte";
  import { linuxProblem } from "./linux.js";
  import { fetchModels, openRouter, price, signInUrl, startingSet } from "./openrouter.js";

  let { session, begin } = $props();
  const id = $props.id();
  const lastChoice = "corduroy.model";
  const canReturn = /^https?:$/.test(location.protocol);
  const noLinux = linuxProblem();
  const remembered = (name) => {
    try {
      return localStorage.getItem(name) ?? "";
    } catch {
      return "";
    }
  };

  // The form starts from the session as it is, and is the person's from there.
  const now = untrack(() => ({
    hosted: !!session.hosted,
    tab: session.turns > 0 && !session.hosted && !session.key,
    model: session.modelName,
    shell: session.settings.shell,
    lend: session.settings.masked.includes(openRouter.secret),
  }));
  let where = $state(now.tab ? "tab" : "openrouter");
  let models = $state.raw([]);
  let failed = $state("");
  let error = $state("");
  let chosen = $state(now.hosted ? now.model : remembered(lastChoice));
  let query = $state("");
  let freeOnly = $state(false);
  let pasted = $state("");
  let remember = $state(false);
  let shell = $state(now.shell);
  let lend = $state(now.lend);
  let model = $derived(models.find((item) => item.id === chosen));
  let shellStarted = $derived(!!session.guest || !!session.workspace.bash);

  let listed = $derived.by(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const fits = (item) =>
      (!freeOnly || (item.prompt === 0 && item.completion === 0)) &&
      words.every((word) => (item.id + " " + item.name).toLowerCase().includes(word));
    if (words.length || freeOnly) return models.filter(fits).slice(0, 60);
    const set = startingSet.map((name) => models.find((item) => item.id === name)).filter(Boolean);
    return model && !set.includes(model) ? [model, ...set] : set;
  });

  async function load() {
    failed = "";
    try {
      models = await fetchModels();
      if (!models.some((item) => item.id === chosen)) chosen = listed[0]?.id ?? "";
    } catch (cause) {
      failed = cause.message;
    }
  }
  onMount(load);

  async function connect() {
    try {
      location.href = await signInUrl(location.href, sessionStorage, { remember });
    } catch (cause) {
      error = cause.message;
    }
  }
  function keep(event) {
    event.preventDefault();
    try {
      session.setKey(pasted, remember);
      pasted = "";
      error = "";
    } catch (cause) {
      error = cause.message;
    }
  }
  function start() {
    try {
      if (!shellStarted) session.changeSetting(["workbench", "shell"], shell);
      if (where === "tab") session.useLocal();
      else {
        session.useHosted(model);
        if (lend !== session.settings.masked.includes(openRouter.secret))
          session.maskSecret(openRouter.secret, lend);
        try {
          localStorage.setItem(lastChoice, chosen);
        } catch {
          // It is only not chosen beforehand the next time.
        }
      }
      session.startShell();
      begin();
    } catch (cause) {
      error = cause.message;
    }
  }
</script>

<div class="dialog-pad start">
  <fieldset class="start-where">
    <legend>Where the model runs</legend>
    <label class:picked={where === "openrouter"}>
      <input type="radio" bind:group={where} value="openrouter" />
      <span><b>OpenRouter</b><small>Hundreds of models with one key. Your messages go to the model’s provider.</small></span>
    </label>
    <label class:picked={where === "tab"}>
      <input type="radio" bind:group={where} value="tab" />
      <span><b>In this tab</b><small>{session.localName}, on your GPU or CPU. Nothing leaves the browser.</small></span>
    </label>
  </fieldset>

  {#if where === "openrouter"}
    <section aria-label="OpenRouter key">
      {#if session.key}
        <p class="start-key">
          <i class="dot green"></i>Connected. The key is kept in this {session.key.remembered ? "browser" : "tab"}.
          <button class="small-btn" onclick={() => session.forgetKey()}>Forget key</button>
        </p>
        {#if !noLinux && shell !== "just-bash"}
          <label class="start-check"><input type="checkbox" bind:checked={lend} />Let the shell use it too, masked: programs see a stand-in, and the key goes to OpenRouter alone</label>
        {/if}
      {:else}
        {#if canReturn}
          <button class="raised" onclick={connect}><Icon name="key" size={15} />Connect OpenRouter</button>
          <small>You sign in there and approve a key with a limit you set. {session.turns ? "This reloads the page and ends the session." : ""}</small>
        {/if}
        <form class="start-paste" onsubmit={keep}>
          <label for={id + "-key"}>{canReturn ? "Or paste an API key" : "Paste an API key"}</label>
          <div>
            <input id={id + "-key"} type="password" autocomplete="off" spellcheck="false" placeholder="sk-or-…" required bind:value={pasted} />
            <button class="small-btn">Use key</button>
          </div>
        </form>
        <label class="start-check"><input type="checkbox" bind:checked={remember} />Remember the key in this browser</label>
      {/if}
    </section>

    <section aria-label="Model">
      <div class="start-search">
        <input type="search" aria-label="Search models" placeholder="Search {models.length || ''} models" bind:value={query} />
        <label class="start-check"><input type="checkbox" bind:checked={freeOnly} />Free</label>
      </div>
      {#if failed}
        <p class="error" role="alert">{failed} <button class="small-btn" onclick={load}>Try again</button></p>
      {:else}
        <small>{query || freeOnly ? `${listed.length} shown, newest first` : "A starting set: one small model from each of ten families"}</small>
        <div class="start-models" role="radiogroup" aria-label="Models">
          {#each listed as item (item.id)}
            <label class:picked={chosen === item.id}>
              <input type="radio" name={id + "-model"} value={item.id} bind:group={chosen} />
              <span><b>{item.name}</b><code>{item.id}</code></span>
              <small>{price(item)}<br />{Math.round(item.context / 1000).toLocaleString()}k context</small>
            </label>
          {:else}
            <p>{models.length ? "No model matches." : "Loading models…"}</p>
          {/each}
        </div>
      {/if}
    </section>
  {/if}

  <section aria-label="Shell">
    <label class="start-shell">
      <b>Shell</b>
      <select bind:value={shell} disabled={shellStarted}>
        <option value="auto">{noLinux ? "Automatic · Just Bash" : "Automatic · Linux"}</option>
        <option value="linux" disabled={!!noLinux}>Linux</option>
        <option value="just-bash">Just Bash (simulated)</option>
      </select>
    </label>
    <small>
      {#if shellStarted}This session’s shell has started. A new session can use another.
      {:else if noLinux}{noLinux}
      {:else}A real Linux in this tab, with its own files. It reaches package archives and nothing else, and is gone when you close the tab.{/if}
    </small>
  </section>

  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="dialog-actions">
    <button class="raised" onclick={start} disabled={session.active || (where === "openrouter" && (!session.key || !model))}
      ><Icon name="play" size={14} />{session.turns ? "Use this model" : "Start"}</button>
  </div>
</div>
