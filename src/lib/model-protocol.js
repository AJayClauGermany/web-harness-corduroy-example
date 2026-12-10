export const callStart = "<|tool_call_start|>";
export const callEnd = "<|tool_call_end|>";
export const endOfMessage = "<|im_end|>";

// LFM's native syntax is a list of calls with keyword arguments. Match only
// literal strings (all four tools accept strings), never evaluate model text.
function nativeCalls(source) {
  let pos = 0;
  function take(pattern) {
    while (/\s/.test(source.charAt(pos)) && pos < source.length) pos++;
    const match = source.slice(pos).match(pattern);
    if (!match) throw new Error("Malformed model tool call.");
    pos += match[0].length;
    return match[0];
  }
  const name = () => take(/^[A-Za-z_]\w*/);
  function literal() {
    const token = take(/^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/s);
    if (token[0] === '"') return JSON.parse(token);
    return JSON.parse(
      '"' +
        token.slice(1, -1).replace(/\\.|"/gs, (s) => (s === "\\'" ? "'" : s === '"' ? '\\"' : s)) +
        '"',
    );
  }
  const calls = [];
  take(/^\[/);
  do {
    const tool = name();
    take(/^\(/);
    const args = Object.create(null);
    if (!/^\s*\)/.test(source.slice(pos))) {
      do {
        const key = name();
        if (Object.hasOwn(args, key)) throw new Error("Duplicate tool argument.");
        take(/^=/);
        args[key] = literal();
      } while (take(/^,|^(?=\))/) === ",");
    }
    take(/^\)/);
    calls.push({ name: tool, arguments: args });
  } while (take(/^,|^(?=\])/) === ",");
  take(/^\]/);
  if (source.slice(pos).trim()) throw new Error("Unexpected text after tool call.");
  return calls;
}

export function parseCompletion(raw) {
  const content = raw.replace(/<\|im_end\|>\s*$/, "").trim();
  const start = content.indexOf(callStart);
  if (start < 0) {
    if (!content || content.includes(callEnd))
      throw new Error("Empty or malformed model response.");
    return { text: content, calls: [] };
  }
  const end = content.indexOf(callEnd, start + callStart.length);
  if (end < 0 || content.indexOf(callStart, start + callStart.length) >= 0)
    throw new Error("Incomplete or malformed tool call. Try increasing Max output tokens.");
  const payload = content.slice(start + callStart.length, end).trim();
  let calls;
  try {
    calls = JSON.parse(payload);
  } catch {
    calls = nativeCalls(payload);
  }
  if (!Array.isArray(calls)) calls = [calls];
  if (
    !calls.length ||
    calls.length > 8 ||
    calls.some(
      (call) =>
        !call ||
        typeof call.name !== "string" ||
        !call.arguments ||
        typeof call.arguments !== "object" ||
        Array.isArray(call.arguments),
    )
  )
    throw new Error("Invalid model tool list.");
  return {
    text: (content.slice(0, start) + content.slice(end + callEnd.length)).trim(),
    calls,
  };
}

// A tokenizer chunk may stop in the middle of a marker. Hide protocol tokens
// from the chat preview while the full raw completion goes to the harness.
export function visiblePrefix(raw) {
  for (const marker of [callStart, endOfMessage]) {
    const index = raw.indexOf(marker);
    if (index >= 0) raw = raw.slice(0, index);
    for (let n = Math.min(marker.length - 1, raw.length); n > 0; n--) {
      if (raw.endsWith(marker.slice(0, n))) {
        raw = raw.slice(0, -n);
        break;
      }
    }
  }
  return raw;
}
