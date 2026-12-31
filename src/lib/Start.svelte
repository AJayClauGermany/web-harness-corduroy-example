<script>
  import { untrack } from "svelte";
  import Icon from "./Icon.svelte";
  import { linuxProblem } from "./linux.js";
  import { fetchModels, gateways, openRouter, price, usable } from "./gateways.js";
  import { signInUrl } from "./openrouter.js";

  let { session, begin } = $props();
  const id = $props.id();
  const lastModel = "corduroy.model";
  const lastGateway = "corduroy.gateway";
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
  const now = untrack(() => {
    const { provider } = session.agent.document;
    const last = session.hosted ? provider : remembered(lastGateway);
    const at = gateways.find((item) => item.provider === last)?.provider ?? openRouter.provider;
    const keyed = session.secrets.some((secret) => secret.host);
    return {
      where: session.turns > 0 && !session.hosted && !keyed ? "tab" : at,
      chosen: { [at]: session.hosted ? session.modelName : remembered(lastModel) },
      shell: session.settings.shell,
      lend: gateways.map((item) => item.secret).filter((name) => session.settings.masked.includes(name)),
    };
  });
  let where = $state(now.where);
  let gateway = $derived(gateways.find((item) => item.provider === where));
  let key = $derived(session.secrets.find((secret) => secret.name === gateway?.secret && secret.host));
  // Of each gateway: its catalogue, why it could not be read, and the model picked.
  let catalogues = $state.raw({});
  let failed = $state.raw({});
  let chosen = $state(now.chosen);
  let error = $state("");
  let query = $state("");
  let freeOnly = $state(false);
  let pasted = $state("");
  let remember = $state(false);
  let shell = $state(now.shell);
  let lend = $state(now.lend);
  let models = $derived(gateway ? usable(catalogues[where] ?? [], gateway, !!key) : []);
  let model = $derived(models.find((item) => item.id === chosen[where]));
  let shellStarted = $derived(!!session.guest || !!session.workspace.bash);

  let listed = $derived.by(() => {
    if (!gateway) return [];
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const fits = (item) =>
      (!freeOnly || item.free) &&
      words.every((word) => (item.id + " " + item.name).toLowerCase().includes(word));
    if (words.length || freeOnly) return models.filter(fits).slice(0, 60);
    const set = gateway.startingSet.map((name) => models.find((item) => item.id === name)).filter(Boolean);
    return model && !set.includes(model) ? [model, ...set] : set;
  });

  async function load(from) {
    failed = { ...failed, [from.provider]: "" };
    try {
      const all = await fetchModels(from);
      catalogues = { ...catalogues, [from.provider]: all };
      if (!all.some((item) => item.id === chosen[from.provider]))
        chosen[from.provider] = from.startingSet.find((name) => all.some((item) => item.id === name)) ?? "";
    } catch (cause) {
      failed = { ...failed, [from.provider]: cause.message };
    }
  }
  // Every catalogue is read as the screen opens: what a session needs is fetched before it.
  untrack(() => gateways.forEach(load));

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
      session.setKey(gateway, pasted, remember);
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
        session.useHosted(model, gateway);
        const lent = !!key && lend.includes(gateway.secret);
        if (lent !== session.settings.masked.includes(gateway.secret))
          session.maskSecret(gateway.secret, lent);
        try {
          localStorage.setItem(lastModel, model.id);
          localStorage.setItem(lastGateway, where);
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
    {#each gateways as item (item.provider)}
      <label class:picked={where === item.provider}>
        <input type="radio" bind:group={where} value={item.provider} />
        <span><b>{item.name}</b><small>{item.about}</small></span>
      </label>
    {/each}
    <label class:picked={where === "tab"}>
      <input type="radio" bind:group={where} value="tab" />
      <span><b>In this tab</b><small>{session.localName}, on your GPU or CPU. Nothing leaves the browser.</small></span>
    </label>
  </fieldset>

  {#if gateway}
    <section aria-label={gateway.name + " key"}>
      {#if key}
        <p class="start-key">
          <i class="dot green"></i>Connected. The key is kept in this {key.remembered ? "browser" : "tab"}.
          <button class="small-btn" onclick={() => session.forgetSecret(gateway.secret)}>Forget key</button>
        </p>
        {#if !noLinux && shell !== "just-bash"}
          <label class="start-check"><input type="checkbox" value={gateway.secret} bind:group={lend} />Let the shell use it too, masked: programs see a stand-in, and the key goes to {gateway.name} alone</label>
        {/if}
      {:else}
        {#if gateway === openRouter && canReturn}
          <button class="raised" onclick={connect}><Icon name="key" size={15} />Connect OpenRouter</button>
          <small>You sign in there and approve a key with a limit you set. {session.turns ? "This reloads the page and ends the session." : ""}</small>
        {/if}
        <form class="start-paste" onsubmit={keep}>
          <label for={id + "-key"}>{gateway.freeWithoutKey ? "API key, for the paid models" : canReturn ? "Or paste an API key" : "Paste an API key"}</label>
          <div>
            <input id={id + "-key"} type="password" autocomplete="off" spellcheck="false" placeholder={gateway.keyLike} required bind:value={pasted} />
            <button class="small-btn">Use key</button>
          </div>
        </form>
        <label class="start-check"><input type="checkbox" bind:checked={remember} />Remember the key in this browser{location.host ? `, where any page of ${location.host} could read it` : ""}</label>
      {/if}
    </section>

    <section aria-label="Model">
      <div class="start-search">
        <input type="search" aria-label="Search models" placeholder="Search {models.length || ''} models" bind:value={query} />
        {#if key || !gateway.freeWithoutKey}<label class="start-check"><input type="checkbox" bind:checked={freeOnly} />Free</label>{/if}
      </div>
      {#if failed[where]}
        <p class="error" role="alert">{failed[where]} <button class="small-btn" onclick={() => load(gateway)}>Try again</button></p>
      {:else}
        <small>{query || freeOnly ? `${listed.length} shown, newest first` : gateway.freeWithoutKey ? "A starting set. Search finds the others" : "A starting set: one small model from each of ten families"}</small>
        <div class="start-models" role="radiogroup" aria-label="Models">
          {#each listed as item (item.id)}
            <label class:picked={chosen[where] === item.id}>
              <input type="radio" name={id + "-model"} value={item.id} bind:group={chosen[where]} />
              <span><b>{item.name}</b><code>{item.id}</code></span>
              <small>{price(item)}<br />{Math.round(item.context / 1000).toLocaleString()}k context</small>
            </label>
          {:else}
            <p>{models.length ? "No model matches." : "Loading models…"}</p>
          {/each}
        </div>
        {#if model?.free}<small>Free models may be rate limited, and their makers may keep and learn from what you send. Give them nothing private.</small>{/if}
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

  <small>From the start on, the browser lets this page connect to the gateways, {where === "tab" ? "the model’s download, " : ""}the package archives and the hosts of your secrets, and nowhere else until you reload it.</small>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="dialog-actions">
    <button class="raised" onclick={start} disabled={session.active || (gateway && (!(key || gateway.freeWithoutKey) || !model))}
      ><Icon name="play" size={14} />{session.turns ? "Use this model" : "Start"}</button>
  </div>
</div>
