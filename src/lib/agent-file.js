import { defaultLog, logFilename } from "./session-journal.js";
import { parse } from "smol-toml";

export const agentFilename = "corduroy.toml";
export const defaultModelName = "LFM2.5-350M";
export const defaultSystem =
  "You are the local assistant in the Corduroy workbench. Use tools to carry out requests in {workspace}.";
export const initialTurns = 50;
const uint32 = 4294967295;
const thinking = ["off", "low", "medium", "high", "max"];
export const initialPackages = "bash git python3";

function table(value, path) {
  if (!value || Object.prototype.toString.call(value) !== "[object Object]")
    throw new Error(`${path} must be a TOML table.`);
  return value;
}

function keys(value, allowed, path = "") {
  for (const key of Object.keys(table(value, path || "Agent file"))) {
    if (!allowed.includes(key))
      throw new Error(`${path}${key} is unsupported in the browser agent file.`);
  }
}

function integer(value, path, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < min || value > max))
    throw new Error(`${path} must be a whole number from ${min} to ${max}.`);
}

function checkAddress(value, path) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(path + " must be the address of an API.");
  }
  // A page's policy (reach.js) cannot name [::1].
  const here = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && here))
    throw new Error(path + " must use HTTPS, or HTTP to localhost or 127.0.0.1.");
}

export function readAgentFile(text, modelName) {
  const doc = parse(text);
  keys(doc, [
    "system",
    "log",
    "workbench",
    "model",
    "provider",
    "max_turns",
    "max_seconds",
    "max_output_tokens",
    "providers",
    "secrets",
  ]);
  if (typeof doc.provider !== "string" || !Object.hasOwn(doc.providers ?? {}, doc.provider))
    throw new Error("provider must name an entry in [providers].");
  if (doc.system !== undefined && typeof doc.system !== "string")
    throw new Error("system must be a string.");
  const hosted = doc.providers[doc.provider]?.kind === "openai-compatible";
  const available = Array.isArray(modelName) ? modelName : [modelName];
  if (hosted ? typeof doc.model !== "string" || !doc.model.trim() : !available.includes(doc.model))
    throw new Error(
      hosted
        ? "model must name one of the provider's models."
        : `Import the model files in Configuration or choose ${available.map((name) => JSON.stringify(name)).join(" or ")}.`,
    );
  // A secret is only named here. Its value is the browser's to keep, as the keyring is the
  // native harness's, so an entry has nothing else to say.
  const secrets = table(doc.secrets ?? {}, "secrets");
  for (const [name, entry] of Object.entries(secrets)) keys(entry, [], `secrets.${name}.`);
  integer(doc.max_turns, "max_turns", 0, uint32);
  integer(doc.max_seconds, "max_seconds");
  integer(doc.max_output_tokens, "max_output_tokens");
  const providers = table(doc.providers, "providers");
  for (const [name, entry] of Object.entries(providers)) {
    const path = `providers.${name}.`;
    const shared = ["kind", "max_tokens", "temperature", "streaming", "models"];
    if (entry.kind === "openai-compatible") {
      keys(entry, [...shared, "base_url", "secret", "thinking"], path);
      checkAddress(entry.base_url, path + "base_url");
      if (entry.secret !== undefined && !Object.hasOwn(secrets, entry.secret))
        throw new Error(path + "secret must name an entry in [secrets].");
      if (entry.thinking !== undefined && !thinking.includes(entry.thinking))
        throw new Error(path + "thinking must be one of " + thinking.join(", ") + ".");
    } else if (entry.kind === "browser") keys(entry, shared, path);
    else
      throw new Error(
        `${path}kind must be "browser" (a model in this tab) or "openai-compatible" (a model behind an API).`,
      );
    integer(entry.max_tokens, path + "max_tokens", 1, uint32);
    if (
      entry.temperature !== undefined &&
      !(Number.isFinite(entry.temperature) && entry.temperature >= 0 && entry.temperature <= 2)
    )
      throw new Error(path + "temperature must be a number from 0 to 2.");
    if (entry.streaming !== undefined && typeof entry.streaming !== "boolean")
      throw new Error(path + "streaming must be true or false.");
    for (const [model, options] of Object.entries(table(entry.models ?? {}, path + "models"))) {
      const prefix = path + "models." + model + ".";
      keys(options, ["context_tokens", "output_tokens"], prefix);
      integer(options.context_tokens, prefix + "context_tokens", 1);
      integer(options.output_tokens, prefix + "output_tokens", 1);
    }
  }
  const host = doc.workbench ?? {};
  keys(
    host,
    [
      "plan_before_acting",
      "attach_file",
      "masked",
      "runtime",
      "weight_variant",
      "shell",
      "packages",
      "network",
    ],
    "workbench.",
  );
  for (const key of ["plan_before_acting", "attach_file"]) {
    if (host[key] !== undefined && typeof host[key] !== "boolean")
      throw new Error("workbench." + key + " must be true or false.");
  }
  if (host.runtime !== undefined && !["auto", "wasm"].includes(host.runtime))
    throw new Error('workbench.runtime must be "auto" or "wasm".');
  if (host.weight_variant !== undefined && typeof host.weight_variant !== "string")
    throw new Error("workbench.weight_variant must name an available weight variant.");
  if (host.shell !== undefined && !["auto", "linux", "just-bash"].includes(host.shell))
    throw new Error('workbench.shell must be "auto", "linux" or "just-bash".');
  if (host.network !== undefined && !["packages", "none"].includes(host.network))
    throw new Error('workbench.network must be "packages" or "none".');
  const packages = host.packages ?? initialPackages;
  if (
    typeof packages !== "string" ||
    !/^[a-z0-9][a-z0-9+._-]*( +[a-z0-9][a-z0-9+._-]*)*$|^$/.test(packages.trim())
  )
    throw new Error(
      "workbench.packages must be the names of Alpine packages, with spaces between.",
    );
  const masked = host.masked ?? "";
  if (typeof masked !== "string") throw new Error("workbench.masked must name secrets.");
  const maskedNames = masked.split(" ").filter(Boolean);
  for (const name of maskedNames)
    if (!Object.hasOwn(secrets, name))
      throw new Error(
        `workbench.masked names ${JSON.stringify(name)}, which has no [secrets] entry.`,
      );
  const provider = providers[doc.provider];
  return {
    document: doc,
    log: doc.log ?? defaultLog,
    logFilename: logFilename(doc.log),
    planBeforeActing: host.plan_before_acting ?? false,
    attachFile: host.attach_file ?? true,
    secrets: Object.keys(secrets),
    // The secrets the shell holds stand-ins for.
    masked: [...new Set(maskedNames)],
    runtime: host.runtime ?? "auto",
    weightVariant: host.weight_variant,
    shell: host.shell ?? "auto",
    packages: packages.split(" ").filter(Boolean),
    network: (host.network ?? "packages") === "packages",
    // A model behind an API, or nothing for one in this tab.
    hosted: hosted
      ? { baseUrl: provider.base_url, secret: provider.secret, thinking: provider.thinking }
      : undefined,
    system: doc.system ?? "",
    max_turns: doc.max_turns ?? 25,
    max_seconds: doc.max_seconds,
    max_output_tokens: doc.max_output_tokens,
    temperature: provider.temperature,
    streaming: provider.streaming ?? true,
    maxTokens: provider.max_tokens,
    context_tokens: provider.models?.[doc.model]?.context_tokens,
    output_tokens: provider.models?.[doc.model]?.output_tokens,
  };
}

// Keep comments and whitespace for scalar edits in the standard agent layout.
// Verify a candidate against the TOML tree before accepting it (a matching
// line could also appear inside a multiline string or another provider).
export function setAgentScalar(source, field, value) {
  const doc = parse(source);
  const path = Array.isArray(field)
    ? field
    : ["max_tokens", "temperature", "streaming"].includes(field)
      ? ["providers", doc.provider, field]
      : [field];
  const key = path.at(-1);
  let target = doc;
  for (const name of path.slice(0, -1)) {
    if (!Object.hasOwn(target, name)) {
      if (value === undefined) return source;
      Object.defineProperty(target, name, {
        value: {},
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    target = target[name];
  }
  if (value === undefined) delete target[key];
  else target[key] = value;
  // TOML tables are unordered. Keep every key in the comparison.
  const normalized = (tree) =>
    JSON.stringify(tree, (_, item) =>
      item && typeof item === "object"
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((name) => [name, item[name]]),
          )
        : item,
    );
  const expected = normalized(doc);
  const matches = (candidate) => {
    try {
      return normalized(parse(candidate)) === expected;
    } catch {
      return false;
    }
  };
  if (matches(source)) return source;
  const literal = JSON.stringify(value);
  for (const hit of source.matchAll(
    new RegExp(
      String.raw`^([ \t]*)(# ?)?((?:${key}|'${key}'|"${key}")[ \t]*=[ \t]*)("(?:\\.|[^"\\])*"|'[^']*'|[^\n#]*?)([ \t]*(?:#.*)?)$`,
      "gm",
    ),
  )) {
    const line =
      value === undefined
        ? hit[1] + "# " + hit[3] + hit[4] + hit[5]
        : hit[1] + hit[3] + literal + hit[5];
    const candidate = source.slice(0, hit.index) + line + source.slice(hit.index + hit[0].length);
    if (matches(candidate)) return candidate;
  }
  if (value !== undefined) {
    // Keep active settings above the commented native reference in the template.
    const marker = source.indexOf("\n# Native Corduroy options");
    const end = marker < 0 ? source.length : marker;
    const insert = (pos, addition) =>
      source.slice(0, pos) + "\n" + addition + "\n" + source.slice(pos);
    const assignment = key + " = " + literal;
    for (const hit of source.slice(0, end).matchAll(/^\s*\[/gm)) {
      const candidate = insert(hit.index, assignment);
      if (matches(candidate)) return candidate;
    }
    const inLastTable = insert(end, assignment);
    if (matches(inLastTable)) return inLastTable;
    if (path.length > 1) {
      const header = "[" + path.slice(0, -1).map(tomlKey).join(".") + "]";
      const newTable = insert(end, header + "\n" + assignment);
      if (matches(newTable)) return newTable;
    }
    const dotted = path.map(tomlKey).join(".") + " = " + literal + "\n" + source;
    if (matches(dotted)) return dotted;
  }
  return rewriteAssignment(source, path, doc, matches);
}

function tomlKey(key) {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

// The browser schema contains only tables, strings, numbers and booleans.
function inline(value) {
  if (typeof value !== "object") return JSON.stringify(value);
  return (
    "{ " +
    Object.entries(value)
      .map(([key, item]) => tomlKey(key) + " = " + inline(item))
      .join(", ") +
    " }"
  );
}

// Handle multiline values, dotted assignments and inline tables by replacing
// just the defining statement. Parse prefixes to locate a complete statement
// and its key, including quoted keys which themselves contain an equals sign.
function rewriteAssignment(source, path, doc, matches) {
  const lines = source.split(/(?<=\n)/);
  let section = [];
  for (let i = 0; i < lines.length; i++) {
    const first = i;
    let statement = lines[i];
    if (!statement.trim() || statement.trimStart().startsWith("#")) continue;
    let parsed;
    while (true) {
      try {
        parsed = parse(statement);
        break;
      } catch (error) {
        if (++i === lines.length) throw error;
        statement += lines[i];
      }
    }
    if (statement.trimStart().startsWith("[")) {
      section = [];
      let table = parsed;
      while (Object.keys(table).length) {
        const [name, child] = Object.entries(table)[0];
        section.push(name);
        table = child;
      }
      continue;
    }
    if (!section.every((part, index) => part === path[index])) continue;
    for (const equal of statement.matchAll(/=/g)) {
      const lhs = statement.slice(0, equal.index + 1);
      let marker;
      try {
        marker = parse(lhs + "true");
      } catch {
        continue;
      }
      const assigned = [...section];
      while (marker !== true) {
        const [name, item] = Object.entries(marker)[0];
        assigned.push(name);
        marker = item;
      }
      if (!assigned.every((part, index) => part === path[index])) break;
      const newValue = assigned.reduce((table, name) => table?.[name], doc);
      // Retain the trailing comment (a # inside a string is part of the value).
      let suffix = statement.endsWith("\n") ? "\n" : "";
      for (const hash of statement.matchAll(/#/g)) {
        try {
          if (JSON.stringify(parse(statement.slice(0, hash.index))) === JSON.stringify(parsed)) {
            suffix = " " + statement.slice(hash.index);
            break;
          }
        } catch {
          /* still inside the value */
        }
      }
      let replacement = newValue === undefined ? suffix : lhs + " " + inline(newValue) + suffix;
      if (newValue === undefined && assigned.length > section.length + 1) {
        const parent = assigned.slice(0, -1).reduce((table, name) => table[name], doc);
        if (Object.keys(parent).length === 0)
          replacement =
            assigned.slice(section.length, -1).map(tomlKey).join(".") + " = {}" + suffix;
      }
      const candidate = lines.slice(0, first).join("") + replacement + lines.slice(i + 1).join("");
      if (matches(candidate)) return candidate;
      break;
    }
  }
  throw new Error("Could not update " + path.map(tomlKey).join(".") + " in this agent document.");
}

export function setAgentModel(source, previous, next) {
  const text = setAgentScalar(source, "model", next);
  const example = (name) => "# [providers.main.models." + JSON.stringify(name) + "]";
  const updated = text
    .split("\n")
    .map((line) => (line === example(previous) ? example(next) : line))
    .join("\n");
  return updated !== text && JSON.stringify(parse(updated)) === JSON.stringify(parse(text))
    ? updated
    : text;
}
