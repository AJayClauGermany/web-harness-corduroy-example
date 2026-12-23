import { commandSeconds } from "./linux.js";

function tool(name, description, fields) {
  return {
    name,
    description,
    parameters: {
      type: "object",
      properties: Object.fromEntries(fields.map((key) => [key, { type: "string" }])),
      required: fields,
      additionalProperties: false,
    },
  };
}

const justBash =
  "Run a Just Bash command in the session's virtual /workspace. Supports ls -la, find, grep, pipes, redirection and shell scripts. Returns exitCode, stdout and stderr.";
const linux =
  "Run a shell command in /workspace on Alpine Linux (aarch64). Each command starts in a new shell and may take " +
  commandSeconds +
  " seconds. Add a program with `sudo apk add <package>`; pip and npm work once installed. ";
const outcome = "Returns exitCode, stdout and stderr.";

/** What the shell is told of its network: the archives alone, and where a masked secret goes. */
function reach(masked) {
  if (!masked.length) return "No other network. ";
  const each = masked.map(
    ({ variable, hosts }) => `$${variable} for https://${hosts.join(", https://")}`,
  );
  return `The only other hosts are those of its credentials: ${each.join("; ")}. Send one in an Authorization or API key header. Each variable holds a stand-in, which becomes the real value on its way to that host and nowhere else. `;
}

export const workspaceTools = [
  tool("read", "Read a text file in /workspace.", ["path"]),
  tool("write", "Create or overwrite a text file in /workspace.", ["path", "content"]),
  tool("edit", "Replace one unique exact match in a workspace file.", [
    "path",
    "oldText",
    "newText",
  ]),
  tool("bash", justBash, ["command"]),
];

/** The tools as the model is told of them: `bash` is what the session's shell is and holds. */
export function toolsFor(shell, masked = []) {
  if (shell !== "linux") return workspaceTools;
  const description = linux + reach(masked) + outcome;
  return workspaceTools.map((spec) => (spec.name === "bash" ? { ...spec, description } : spec));
}

const root = "/workspace";

function filename(path) {
  const name = path.replace(/^\/workspace\//, "").replace(/^\.\//, "");
  if (
    name.split("/").some((part) => !part || part === "." || part === "..") ||
    name.includes("\\") ||
    [...name].some((c) => c.charCodeAt(0) < 32)
  )
    throw new Error("Use a path inside /workspace.");
  return name;
}

export async function loadBash() {
  const url = "https://esm.sh/just-bash@3.6.2/browser?bundle";
  try {
    return (await import(/* @vite-ignore */ url)).Bash;
  } catch (cause) {
    throw new Error("Could not load Just Bash. Check your connection and retry the command.", {
      cause,
    });
  }
}

// The file editor works before the shell is downloaded. Once Bash starts,
// its filesystem owns the contents and the list becomes the viewer's snapshot.
export class Workspace {
  constructor(files, load = loadBash, agent, journal) {
    this.journal = journal;
    this.directories = new Set();
    this.links = new Set();
    this.agent = agent;
    this.files = files;
    this.load = load;
  }

  checkJournalPath(name) {
    const overlaps = (file) =>
      file === name || name.startsWith(file + "/") || file.startsWith(name + "/");
    if (
      this.files.some((file) => file !== this.journal && overlaps(file.name)) ||
      this.directories.has(name) ||
      [...this.links].some(overlaps)
    )
      throw new Error("The log path conflicts with an existing workspace entry: " + name);
  }

  // Between commands the journal lives on the host so record() can append
  // synchronously, even while a shell or provider request is pending.
  async journalDirectory(name) {
    const fs = this.bash.fs;
    let path = root;
    for (const part of ["", ...name.split("/").slice(0, -1)]) {
      if (part) path += "/" + part;
      const stat = await fs.lstat(path).catch(() => null);
      if (stat?.isDirectory) continue;
      // A command can replace a parent with a file or link. Preserve the
      // replacement before recreating the directory, without following links.
      if (stat) await fs.mv(path, path + ".recovered-" + crypto.randomUUID());
      await fs.mkdir(path, { recursive: true });
    }
  }

  async mountJournal() {
    if (!this.journal) return;
    const { name, text } = this.journal;
    const path = root + "/" + name;
    const fs = this.bash.fs;
    await this.journalDirectory(name);
    if (await fs.lstat(path).catch(() => null))
      await fs.mv(path, path + ".recovered-" + crypto.randomUUID());
    await fs.writeFile(path, text);
    return { name, path, text };
  }

  async unmountJournal(snapshot) {
    if (!snapshot) return;
    const fs = this.bash.fs;
    await this.journalDirectory(snapshot.name);
    const stat = await fs.lstat(snapshot.path).catch(() => null);
    if (stat?.isFile) {
      const unchanged = (await fs.readFile(snapshot.path)) === snapshot.text;
      await fs.rm(snapshot.path);
      if (unchanged) return;
    } else if (stat) {
      await fs.mv(snapshot.path, snapshot.path + ".recovered-" + crypto.randomUUID());
    }
    throw new Error("The active session journal is append-only: " + snapshot.name);
  }

  async shell(command, signal, fromModel = false) {
    signal?.throwIfAborted();
    if (!this.bash) {
      const Bash = await this.load();
      signal?.throwIfAborted();
      this.bash = new Bash({
        cwd: root,
        executionLimitProfile: "hardened",
        files: Object.fromEntries(
          this.files
            .filter((file) => file !== this.journal && !file.partial)
            .map(({ name, text }) => [root + "/" + name, text]),
        ),
      });
      await this.bash.fs.mkdir(root, { recursive: true });
    }
    const agent = this.agent;
    if (agent) {
      await this.bash.fs.writeFile(root + "/" + agent.file.name, agent.file.text);
    }
    const snapshot = await this.mountJournal();
    try {
      // Accept the compact ls spelling used by some local models.
      const script = command.replace(/^(\s*)ls(-[laA1hdr]+)(?=[\s|;&<>]|$)/, "$1ls $2");
      const { stdout, stderr, exitCode } = await this.bash.exec(script, { cwd: root, signal });
      return { exitCode, stdout, stderr };
    } finally {
      try {
        try {
          await this.unmountJournal(snapshot);
        } finally {
          if (agent) await this.collectAgentFile(fromModel);
        }
      } finally {
        await this.refresh();
      }
    }
  }

  async collectAgentFile(fromModel) {
    const { file, apply } = this.agent;
    const fs = this.bash.fs;
    const path = root + "/" + file.name;
    const stat = await fs.lstat(path).catch(() => null);
    if (stat?.isFile) {
      const text = await fs.readFile(path);
      if (text === file.text) return;
      if (!fromModel) {
        try {
          if (text.length > 65536) throw new Error("Files are limited to 64 Ki characters.");
          if (this.journal) await this.refresh();
          apply(text);
        } catch (error) {
          await fs.writeFile(path, file.text);
          throw error;
        }
        return;
      }
    } else {
      if (stat) {
        // Keep a directory or link the command created at the reserved path.
        const recovered = file.name + ".recovered-" + crypto.randomUUID();
        await fs.mv(path, root + "/" + recovered);
        await fs.writeFile(path, file.text);
        throw new Error("Restored the agent file. The replacement was moved to " + recovered + ".");
      }
      await fs.mkdir(root, { recursive: true });
    }
    await fs.writeFile(path, file.text);
    throw new Error(
      "The agent file is managed by the workbench. Edit corduroy.toml in File viewer.",
    );
  }

  async refresh() {
    const { files, directories, links } = this.bash.snapshot
      ? await this.bash.snapshot()
      : await this.walk();
    const kept = [this.agent?.file, this.journal].filter(Boolean);
    this.directories = directories;
    this.links = links;
    const others = files.filter((file) => !kept.some(({ name }) => name === file.name));
    this.files.splice(0, this.files.length, ...others, ...kept);
  }

  // Just Bash's files, one directory after another.
  async walk() {
    const fs = this.bash.fs;
    const files = [];
    const kept = [this.agent?.file.name, this.journal?.name];
    const directories = new Set();
    const links = new Set();
    async function visit(prefix) {
      const entries = await fs.readdirWithFileTypes(root + "/" + prefix);
      for (const entry of entries) {
        const name = prefix + entry.name;
        if (kept.includes(name)) continue;
        if (entry.isDirectory) {
          directories.add(name);
          await visit(name + "/");
        } else if (entry.isSymbolicLink) links.add(name);
        else if (entry.isFile) files.push({ name, text: await fs.readFile(root + "/" + name) });
      }
    }
    // A command can remove or move /workspace itself.
    if ((await fs.exists(root)) && (await fs.lstat(root)).isDirectory) await visit("");
    return { files, directories, links };
  }

  async read(name) {
    if (name === this.journal?.name) return this.journal.text;
    if (name === this.agent?.file.name) return this.agent.file.text;
    if (this.bash) return this.bash.fs.readFile(root + "/" + name);
    const file = this.files.find((item) => item.name === name);
    if (!file) throw new Error("File not found: " + name);
    return file.text;
  }

  async write(path, content) {
    const name = filename(path);
    const log = this.journal?.name;
    if (log && (name === log || name.startsWith(log + "/") || log.startsWith(name + "/")))
      throw new Error("The active session journal is append-only: " + log);
    if (content.length > 65536) throw new Error("Files are limited to 64 Ki characters.");
    if (name === this.agent?.file.name) {
      this.agent.apply(content);
      return "Saved " + root + "/" + name;
    }
    const file = this.files.find((item) => item.name === name);
    if (!file && !this.bash?.snapshot && this.files.length >= 128)
      throw new Error("The workspace is limited to 128 files.");
    if (this.bash) {
      const target = root + "/" + name;
      await this.bash.fs.mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
      await this.bash.fs.writeFile(target, content);
      await this.refresh();
    } else if (file) file.text = content;
    else {
      if (
        this.files.some(
          (entry) => entry.name.startsWith(name + "/") || name.startsWith(entry.name + "/"),
        )
      ) {
        throw new Error("A file occupies this directory path.");
      }
      this.files.push({ name, text: content });
    }
    return "Saved " + root + "/" + name;
  }

  async execute({ name, arguments: args }, signal) {
    const spec = workspaceTools.find((item) => item.name === name);
    if (!spec) throw new Error("Unknown workspace tool: " + name);
    if (
      !args ||
      typeof args !== "object" ||
      Array.isArray(args) ||
      Object.keys(args).length !== spec.parameters.required.length ||
      spec.parameters.required.some(
        (key) => !Object.hasOwn(args, key) || typeof args[key] !== "string",
      )
    )
      throw new Error("Expected string fields: " + spec.parameters.required.join(", "));
    if (name === "bash") return this.shell(args.command, signal, true);
    const path = filename(args.path);
    if (path === this.agent?.file.name && name !== "read")
      throw new Error("Only the user can edit corduroy.toml.");
    if (name === "write") return this.write(path, args.content);
    const text = await this.read(path);
    if (name === "read") return text;
    const index = text.indexOf(args.oldText);
    if (!args.oldText || index < 0 || text.indexOf(args.oldText, index + 1) !== -1)
      throw new Error("oldText must match exactly once.");
    return this.write(
      path,
      text.slice(0, index) + args.newText + text.slice(index + args.oldText.length),
    );
  }
}
