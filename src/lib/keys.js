// API keys in the browser's storage: this tab's, or this browser's where the person says to
// remember it. Each is kept with the host it was given for, and Corduroy's own `Secrets`
// hands it out for that host alone, so an agent file that names another address cannot take
// it there. A key is never in the agent file, the workspace, the guest or the journal.

const prefix = "corduroy.key.";

export class Keys {
  constructor({ tab, browser } = {}) {
    this.tab = tab;
    this.browser = browser;
  }

  entry(name) {
    for (const [storage, remembered] of [
      [this.tab, false],
      [this.browser, true],
    ]) {
      try {
        const kept = JSON.parse(storage?.getItem(prefix + name) ?? "null");
        if (kept?.value) return { ...kept, remembered };
      } catch {
        // Not something this page wrote.
      }
    }
    return undefined;
  }

  set(name, value, host, remember = false) {
    this.remove(name);
    const storage = remember ? this.browser : this.tab;
    if (!storage) throw new Error("This browser does not let the page keep a key.");
    storage.setItem(prefix + name, JSON.stringify({ value, host }));
  }

  remove(name) {
    this.tab?.removeItem(prefix + name);
    this.browser?.removeItem(prefix + name);
  }

  /** Give `agent` the key `name`, to be sent only to its host. Its value is read each time. */
  register(agent, name) {
    const entry = this.entry(name);
    if (entry) agent.secret(name, () => this.entry(name)?.value ?? "", [entry.host]);
  }
}

/** The storages this page may use; a page opened from a file, or a strict browser, has none. */
export function browserKeys() {
  const storage = (name) => {
    try {
      return globalThis[name];
    } catch {
      return undefined;
    }
  };
  return new Keys({ tab: storage("sessionStorage"), browser: storage("localStorage") });
}
