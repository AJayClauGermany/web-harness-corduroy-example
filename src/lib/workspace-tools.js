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
    "Run a command string in /workspace. Use ls to list filenames, pwd for the directory, cat to print a file, echo for text, or wc -l/-w/-c to count lines, words or bytes. Example: cat notes.md | wc -w. Supports quotes, pipes and one final <, > or >> redirect.",
    ["command"],
  ),
];

function filename(path) {
  const name = path.replace(/^\/workspace\//, "").replace(/^\.\//, "");
  if (
    !name ||
    name.length > 80 ||
    /[/\\]/u.test(name) ||
    [...name].some((c) => c.charCodeAt(0) < 32) ||
    name === "." ||
    name === ".."
  ) {
    throw new Error("Use a filename directly inside /workspace.");
  }
  return name;
}

function read(files, path) {
  const name = filename(path);
  const file = files.find((entry) => entry.name === name);
  if (!file) throw new Error("File not found: " + name);
  return file.text;
}

export function writeFile(files, path, content) {
  const name = filename(path);
  if (content.length > 65536) throw new Error("Files are limited to 64 Ki characters.");
  const file = files.find((entry) => entry.name === name);
  if (file) file.text = content;
  else {
    if (files.length >= 128) throw new Error("The workspace is limited to 128 files.");
    files.push({ name, text: content });
  }
  return "Saved /workspace/" + name;
}

// Operators become separate tokens only outside quotes. Unsupported syntax is
// rejected before running any command. Nothing is passed to a host shell.
function tokenize(command) {
  const tokens = [];
  let word = "";
  let inWord = false;
  let quote = "";
  function flush() {
    if (inWord) tokens.push({ word });
    word = "";
    inWord = false;
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "\\" && quote !== "'") {
      if (++i === command.length) throw new Error("Incomplete escape.");
      word += command[i];
      inWord = true;
    } else if (quote) {
      if (quote === c) quote = "";
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if ("|<>".includes(c)) {
      flush();
      const append = c === ">" && command[i + 1] === ">";
      tokens.push({ op: append ? ">>" : c });
      if (append) i++;
    } else if (/[;&$`()\n\r]/.test(c)) {
      throw new Error("Unsupported shell operator.");
    } else if (/\s/.test(c)) flush();
    else {
      inWord = true;
      word += c;
    }
  }
  if (quote) throw new Error("Unclosed shell quote.");
  flush();
  return tokens;
}

function builtin(files, [name, ...args], stdin) {
  if (name === "pwd" && !args.length) return "/workspace\n";
  if (
    name === "ls" &&
    (!args.length || (args.length === 1 && [".", "/workspace", "/workspace/"].includes(args[0])))
  )
    return (
      files
        .map((file) => file.name)
        .sort()
        .join("\n") + "\n"
    );
  if (name === "echo") {
    const noNewline = args[0] === "-n";
    return noNewline ? args.slice(1).join(" ") : args.join(" ") + "\n";
  }
  if (name === "cat") {
    if (!args.length) return stdin;
    let text = "";
    for (const path of args) {
      text += read(files, path);
      if (text.length > 65536) throw new Error("Shell output exceeds 64 Ki characters.");
    }
    return text;
  }
  if (name === "wc") {
    const flag = args.shift();
    if (!["-l", "-w", "-c"].includes(flag) || args.length > 1)
      throw new Error("Use wc -l, -w or -c [file].");
    const text = args.length ? read(files, args[0]) : stdin;
    const count =
      flag === "-l"
        ? (text.match(/\n/g) || []).length
        : flag === "-w"
          ? (text.match(/\S+/g) || []).length
          : new TextEncoder().encode(text).length;
    return count + (args.length ? " " + args[0] : "") + "\n";
  }
  throw new Error("Unsupported command or arguments. Available: pwd, ls, cat, echo, wc.");
}

function bash(files, command) {
  if (command.length > 2048) throw new Error("Shell command is too long.");
  const tokens = tokenize(command);
  let args = [];
  let stdin = "";
  let redirect;
  for (const [i, token] of tokens.entries()) {
    if (token.word !== undefined) args.push(token.word);
    else if (token.op === "|") {
      stdin = builtin(files, args, stdin);
      args = [];
    } else {
      const path = tokens[i + 1]?.word;
      if (path === undefined || i + 2 !== tokens.length)
        throw new Error("Place one redirect and its filename at the end.");
      if (token.op === "<") stdin = read(files, path);
      else redirect = { name: filename(path), append: token.op === ">>" };
      break;
    }
  }
  const output = builtin(files, args, stdin);
  if (!redirect) return output;
  const previous = redirect.append && files.find((file) => file.name === redirect.name);
  writeFile(files, redirect.name, (previous ? previous.text : "") + output);
  return "";
}

export function executeTool(files, { name, arguments: args }) {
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
  if (name === "bash") return bash(files, args.command);
  if (name === "read") return read(files, args.path);
  if (name === "write") return writeFile(files, args.path, args.content);
  const text = read(files, args.path);
  const index = text.indexOf(args.oldText);
  if (!args.oldText || index < 0 || text.indexOf(args.oldText, index + 1) !== -1)
    throw new Error("oldText must match exactly once.");
  return writeFile(
    files,
    args.path,
    text.slice(0, index) + args.newText + text.slice(index + args.oldText.length),
  );
}
