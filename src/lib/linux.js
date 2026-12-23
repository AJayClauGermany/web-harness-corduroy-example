// The page's side of the Linux in linux-worker.js: a shell the workspace uses as it does Just
// Bash's (`exec`, `fs`), over a real /workspace in the guest.

export const workspaceRoot = "/workspace";
/** How long one command may take, in seconds, before it is ended. */
export const commandSeconds = 120;
// What the file panel shows of a workspace: files up to this size, and this many.
const shown = { bytes: 65536, files: 500 };
const unlisted = ["node_modules", ".git", "__pycache__", ".venv"];

/** Why this page cannot run Linux, or nothing if it can. */
export function linuxProblem(scope = globalThis) {
  if (!/^https?:$/.test(scope.location?.protocol ?? ""))
    return "Linux needs the workbench to be served over HTTP, not opened from a file.";
  if (typeof scope.WebAssembly?.Suspending !== "function")
    return "This browser lacks WebAssembly JSPI (Chrome or Edge 137, Firefox 153, Safari 27).";
  return "";
}

/** One guest: its worker, and the calls it is asked. */
export class Linux {
  calls = new Map();
  next = 1;

  /**
   * `masked` lists the secrets programs hold stand-ins for (`{ name, variable, standIn, hosts }`,
   * see masked.js), and `reveal(name, url)` gives the value of one for a request to `url`, or
   * throws. `onRefused(why)` hears of each request that was not sent.
   */
  constructor({ base, packages = [], network = true, masked = [], worker, ...hooks }) {
    const { reveal, onProgress, onLost, onRefused } = hooks;
    this.onLost = onLost;
    this.worker = worker;
    this.masked = masked;
    worker.onmessage = ({ data }) => {
      if (data.type === "reveal") return this.answer(data, reveal);
      if (data.type === "refused") return onRefused?.(data.why);
      if (data.type === "progress") return onProgress?.(data.text);
      if (data.type === "exited") return this.lose("Linux stopped. " + data.reason);
      const call = this.calls.get(data.id);
      this.calls.delete(data.id);
      if (data.error === undefined) call?.resolve(data.value);
      else call?.reject(new Error(data.error));
    };
    worker.onerror = (event) => this.lose(event.message || "Linux's worker stopped.");
    this.ready = this.ask({ type: "boot", base, packages, network, masked });
  }

  /** Change which secrets programs hold stand-ins for, from the next command and request on. */
  mask(masked) {
    this.masked = masked;
    this.worker.postMessage({ type: "mask", masked });
  }

  // The worker asks for a value as a request goes out. Only a masked secret is its to ask for.
  answer({ ref, name, url }, reveal) {
    const said = { type: "revealed", ref };
    try {
      if (!this.masked.some((secret) => secret.name === name))
        throw new Error(`the shell does not hold the secret \`${name}\``);
      said.value = reveal(name, url);
    } catch (error) {
      said.error = error.message;
    }
    this.worker.postMessage(said);
  }

  /** The variables a command finds: each masked secret's stand-in. */
  get env() {
    return Object.fromEntries(this.masked.map(({ variable, standIn }) => [variable, standIn]));
  }

  ask(message) {
    if (this.lost) return Promise.reject(new Error(this.lost));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.worker.postMessage({ id, ...message });
    });
  }

  async run(asked, signal) {
    signal?.throwIfAborted();
    const id = this.next;
    const done = this.ask({ type: "run", ...asked });
    const stop = () => this.worker.postMessage({ type: "end", of: id });
    signal?.addEventListener("abort", stop, { once: true });
    try {
      return await done;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  lose(why) {
    this.lost = why.trim();
    for (const { reject } of this.calls.values()) reject(new Error(this.lost));
    this.calls.clear();
    this.onLost?.(this.lost);
  }

  dispose() {
    this.onLost = undefined;
    this.lose("This session's Linux was closed.");
    this.worker.terminate();
  }
}

const utf8 = new TextDecoder();

/** The files of a tar archive, by name. */
export function untar(bytes) {
  const files = new Map();
  const field = (at, length) => utf8.decode(bytes.subarray(at, at + length)).split("\0")[0];
  let long;
  for (let at = 0; at + 512 <= bytes.length && bytes[at] !== 0;) {
    const size = parseInt(field(at + 124, 12), 8) || 0;
    const type = String.fromCharCode(bytes[at + 156]);
    const body = bytes.subarray(at + 512, at + 512 + size);
    if (type === "L") long = utf8.decode(body).split("\0")[0];
    else {
      const prefix = field(at + 257, 6).trimEnd() === "ustar" ? field(at + 345, 155) : "";
      const name = long ?? (prefix ? prefix + "/" : "") + field(at, 100);
      if (type === "0" || type === "\0") files.set(name, body);
      long = undefined;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

// List the workspace, then archive the files small enough to show. A name with a line break
// is not one the workspace's tools take, so a line that does not parse is left out.
const listing = `cd "$1" || exit
max=$2; most=$3; shift 3
list=$(find . -mindepth 1 \\( "$@" \\) -prune -o -print0 | xargs -0 -r stat -c '%F|%s|%n')
printf '%s\\n\\0' "$list"
printf '%s\\n' "$list" | awk -F'|' -v max="$max" -v most="$most" \\
  '/^regular/ && $2 <= max && n < most { n++; sub(/^[^|]*[|][^|]*[|]/, ""); print }' >/tmp/.shown
[ ! -s /tmp/.shown ] || tar -cf - -T /tmp/.shown`;

/** The shell `Workspace` opens over `linux`, with the files it starts with. */
export function linuxShell(linux) {
  return class {
    constructor({ files = {} }) {
      this.ready = this.open(files);
      this.ready.catch(() => {});
    }

    async open(files) {
      this.about = await linux.ready;
      // A workspace is a session's: what another left behind goes.
      await this.command('find "$1" -mindepth 1 -delete', [workspaceRoot]);
      for (const [path, text] of Object.entries(files)) await this.write(path, text);
    }

    async command(script, args = [], options = {}) {
      const result = await linux.run({
        file: "sh",
        args: ["-c", script, "sh", ...args],
        ...options,
      });
      if (result.exitCode !== 0)
        throw new Error(
          (typeof result.stderr === "string" ? result.stderr : utf8.decode(result.stderr)).trim() ||
            "The workspace could not be read.",
        );
      return result.stdout;
    }

    write(path, text) {
      return this.command('mkdir -p "${1%/*}" && cat >"$1"', [path], { input: text });
    }

    async exec(command, { cwd = workspaceRoot, signal } = {}) {
      await this.ready;
      const { shell } = this.about;
      const { stdout, stderr, exitCode, ended } = await linux.run(
        { file: shell, args: ["-c", command], cwd, env: linux.env, limit: commandSeconds },
        signal,
      );
      if (!ended) return { stdout, stderr, exitCode };
      // What it wrote until then is still worth reading.
      const [why, status] =
        ended === "limit" ? [`Stopped after ${commandSeconds} seconds`, 124] : ["Stopped", 130];
      const said = why + ", with everything it had started.";
      return { stdout, stderr: (stderr && stderr.trimEnd() + "\n") + said, exitCode: status };
    }

    fs = {
      mkdir: (path) => this.after(() => this.command('mkdir -p "$1"', [path])),
      writeFile: (path, text) => this.after(() => this.write(path, text)),
      readFile: (path) => this.after(() => this.command('cat "$1"', [path])),
      rm: (path) => this.after(() => this.command('rm "$1"', [path])),
      mv: (from, to) => this.after(() => this.command('mv "$1" "$2"', [from, to])),
      lstat: (path) =>
        this.after(async () => {
          const kind = await this.command('stat -c %F "$1"', [path]);
          return {
            isFile: kind.startsWith("regular"),
            isDirectory: kind.startsWith("directory"),
            isSymbolicLink: kind.startsWith("symbolic"),
          };
        }),
    };

    async after(act) {
      await this.ready;
      return act();
    }

    /** Everything in the workspace at once, for the file panel: one call where a walk is many. */
    async snapshot() {
      await this.ready;
      const names = unlisted.flatMap((name, i) => (i ? ["-o", "-name", name] : ["-name", name]));
      const out = await this.command(
        listing,
        [workspaceRoot, String(shown.bytes), String(shown.files), ...names],
        { binary: true },
      );
      const end = out.indexOf(0);
      const texts = untar(out.subarray(end + 1));
      const files = [];
      const directories = new Set();
      const links = new Set();
      for (const line of utf8.decode(out.subarray(0, end)).split("\n")) {
        const [, kind, size, path] = line.match(/^([^|]*)\|(\d+)\|\.\/(.+)$/) ?? [];
        if (kind === undefined) continue;
        if (kind === "directory") directories.add(path);
        else if (kind.startsWith("symbolic")) links.add(path);
        else if (kind.startsWith("regular") && files.length < shown.files)
          files.push(asShown(path, Number(size), texts.get("./" + path)));
      }
      return { files, directories, links };
    }
  };
}

// A file the panel cannot show whole says so, and is `partial`: it is not to be edited there.
function asShown(name, size, bytes) {
  const about = (what) => ({ name, text: `(${what}, ${size} bytes)`, partial: true });
  if (!bytes) return about("too large to show");
  if (bytes.includes(0)) return about("not text");
  return { name, text: utf8.decode(bytes) };
}
