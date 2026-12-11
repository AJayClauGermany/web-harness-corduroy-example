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

export const workspaceTools = [
  tool("read", "Read a text file in /workspace.", ["path"]),
  tool("write", "Create or overwrite a text file in /workspace.", ["path", "content"]),
  tool("edit", "Replace one unique exact match in a workspace file.", [
    "path",
    "oldText",
    "newText",
  ]),
  tool(
    "bash",
    "Run a Just Bash command in the session's virtual /workspace. Supports ls -la, find, grep, pipes, redirection and shell scripts. Returns exitCode, stdout and stderr.",
    ["command"],
  ),
];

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

async function loadBash() {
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
  constructor(files, load = loadBash, agent) {
    this.agent = agent;
    this.files = files;
    this.load = load;
  }

  async shell(command, signal, fromModel = false) {
    signal?.throwIfAborted();
    if (!this.bash) {
      const Bash = await this.load();
      signal?.throwIfAborted();
      this.bash = new Bash({
        cwd: root,
        executionLimitProfile: "hardened",
        files: Object.fromEntries(this.files.map(({ name, text }) => [root + "/" + name, text])),
      });
      await this.bash.fs.mkdir(root, { recursive: true });
    }
    const agent = this.agent;
    if (agent) {
      await this.bash.fs.writeFile(root + "/" + agent.file.name, agent.file.text);
    }
    try {
      // Accept the compact ls spelling used by some local models.
      const script = command.replace(/^(\s*)ls(-[laA1hdr]+)(?=[\s|;&<>]|$)/, "$1ls $2");
      const { stdout, stderr, exitCode } = await this.bash.exec(script, { cwd: root, signal });
      return { exitCode, stdout, stderr };
    } finally {
      try {
        if (agent) await this.collectAgentFile(fromModel);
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
    const fs = this.bash.fs;
    const files = [];
    const agent = this.agent;
    async function visit(prefix) {
      const entries = await fs.readdirWithFileTypes(root + "/" + prefix);
      for (const entry of entries) {
        const name = prefix + entry.name;
        if (name === agent?.file.name) continue;
        if (entry.isDirectory) await visit(name + "/");
        else if (entry.isFile) files.push({ name, text: await fs.readFile(root + "/" + name) });
      }
    }
    // A command can remove or move /workspace itself.
    if ((await fs.exists(root)) && (await fs.lstat(root)).isDirectory) await visit("");
    if (agent) files.push(agent.file);
    this.files.splice(0, this.files.length, ...files);
  }

  async read(name) {
    if (name === this.agent?.file.name) return this.agent.file.text;
    if (this.bash) return this.bash.fs.readFile(root + "/" + name);
    const file = this.files.find((item) => item.name === name);
    if (!file) throw new Error("File not found: " + name);
    return file.text;
  }

  async write(path, content) {
    const name = filename(path);
    if (content.length > 65536) throw new Error("Files are limited to 64 Ki characters.");
    if (name === this.agent?.file.name) {
      this.agent.apply(content);
      return "Saved " + root + "/" + name;
    }
    const file = this.files.find((item) => item.name === name);
    if (!file && this.files.length >= 128)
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
    if (name === "bash") return JSON.stringify(await this.shell(args.command, signal, true));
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
