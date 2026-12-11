import { parse } from "smol-toml";

export const agentFilename = "corduroy.toml";
export const defaultModelName = "LFM2.5-350M";
export const defaultSystem =
  "You are the local assistant in the Corduroy workbench. Use tools to carry out requests in {workspace}.";
export const initialTurns = 50;
const uint32 = 4294967295;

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

export function readAgentFile(text, modelName) {
  const doc = parse(text);
  keys(doc, [
    "system",
    "model",
    "provider",
    "max_turns",
    "max_seconds",
    "max_output_tokens",
    "providers",
  ]);
  if (doc.model !== modelName)
    throw new Error(
      `Select the model in Local model, or set model to ${JSON.stringify(modelName)}.`,
    );
  if (typeof doc.provider !== "string" || !Object.hasOwn(doc.providers ?? {}, doc.provider))
    throw new Error("provider must name an entry in [providers].");
  if (doc.system !== undefined && typeof doc.system !== "string")
    throw new Error("system must be a string.");
  integer(doc.max_turns, "max_turns", 0, uint32);
  integer(doc.max_seconds, "max_seconds");
  integer(doc.max_output_tokens, "max_output_tokens");
  const providers = table(doc.providers, "providers");
  for (const [name, entry] of Object.entries(providers)) {
    const path = `providers.${name}.`;
    keys(entry, ["kind", "max_tokens", "temperature", "streaming", "models"], path);
    if (entry.kind !== "browser")
      throw new Error(`${path}kind must be "browser" for local inference.`);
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
  const provider = providers[doc.provider];
  return {
    system: doc.system ?? "",
    max_turns: doc.max_turns ?? 25,
    max_seconds: doc.max_seconds,
    max_output_tokens: doc.max_output_tokens,
    temperature: provider.temperature,
    streaming: provider.streaming ?? true,
    maxTokens: provider.max_tokens,
    context_tokens: provider.models?.[modelName]?.context_tokens,
    output_tokens: provider.models?.[modelName]?.output_tokens,
  };
}

// Keep comments and whitespace for scalar edits in the standard agent layout.
// Verify a candidate against the TOML tree before accepting it (a matching
// line could also appear inside a multiline string or another provider).
export function setAgentScalar(source, key, value) {
  const doc = parse(source);
  const root = key === "max_turns" || key === "model";
  const target = root ? doc : doc.providers[doc.provider];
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
  // A missing scalar can also be added as a top-level dotted key.
  if (value !== undefined) {
    const path = root ? key : `providers.${JSON.stringify(doc.provider)}.${key}`;
    const candidate = `${path} = ${literal}\n${source}`;
    if (matches(candidate)) return candidate;
    // Try immediately before the next table, or at EOF for the last table.
    for (const pos of [...source.matchAll(/^\s*\[/gm)]
      .map((hit) => hit.index)
      .concat(source.length)) {
      const inserted = source.slice(0, pos) + `\n${key} = ${literal}\n` + source.slice(pos);
      if (matches(inserted)) return inserted;
    }
  }
  throw new Error(`Edit ${key} directly in corduroy.toml to preserve this document's layout.`);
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
