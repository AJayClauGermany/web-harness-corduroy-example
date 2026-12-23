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

  /** The names of the keys kept, of either storage. */
  names() {
    const all = [this.tab, this.browser].flatMap((storage) =>
      Array.from({ length: storage?.length ?? 0 }, (_, at) => storage.key(at)),
    );
    const own = all.filter((key) => key?.startsWith(prefix)).map((key) => key.slice(prefix.length));
    return [...new Set(own)].filter((name) => this.entry(name)).sort();
  }

  set(name, value, host, remember = false) {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name))
      throw new Error("Name a secret in lowercase letters, digits, - and _, such as github_token.");
    // Short enough to be a word, and masking it in what comes back would be guesswork.
    if (!/^[\x21-\x7e]{8,}$/.test(value))
      throw new Error("A key is at least 8 characters, with no spaces or line breaks.");
    if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(host))
      throw new Error("Name the one host the key goes to, such as api.github.com.");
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
