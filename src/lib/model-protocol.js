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

// A tool example inside the initial reasoning block is part of the transcript.
function initialReasoningEnd(content) {
  if (!content.trimStart().startsWith("<think>")) return 0;
  for (const match of content.matchAll(/(`+)[\s\S]*?\1|<\/think>/g)) {
    if (!match[1]) return match.index + match[0].length;
  }
  return content.length;
}

function lfm3Completion(content) {
  const calls = [];
  const boundary = initialReasoningEnd(content);
  const answer = content
    .slice(boundary)
    .replace(/<tool_call>([\s\S]*?)<\/tool_call>/g, (_, body) => {
      const fn = /^\s*<function=(\w+)>([\s\S]*?)<\/function>\s*$/.exec(body);
      if (!fn || calls.length >= 8) throw new Error("Invalid LFM3 tool call.");
      const args = Object.create(null);
      const rest = fn[2].replace(
        /<parameter=(\w+)>\n?([\s\S]*?)\n?<\/parameter>/g,
        (_, key, value) => {
          if (Object.hasOwn(args, key)) throw new Error("Duplicate tool argument.");
          args[key] = value;
          return "";
        },
      );
      if (rest.trim()) throw new Error("Invalid LFM3 tool arguments.");
      calls.push({ name: fn[1], arguments: args });
      return "";
    });
  const text = (content.slice(0, boundary) + answer).trim();
  if (/<\/?tool_call>/.test(answer) || (!answer.trim() && !calls.length))
    throw new Error("Incomplete LFM3 response. Try increasing Max tokens per response.");
  return { text, calls };
}

export function parseCompletion(raw, modelType) {
  const content = raw.replace(/<\|im_end\|>\s*$/, "").trim();
  if (modelType === "lfm3") return lfm3Completion(content);
  const start = content.indexOf(callStart);
  if (start < 0) {
    if (!content || content.includes(callEnd))
      throw new Error("Empty or malformed model response.");
    return { text: content, calls: [] };
  }
  const end = content.indexOf(callEnd, start + callStart.length);
  if (end < 0 || content.indexOf(callStart, start + callStart.length) >= 0)
    throw new Error("Incomplete or malformed tool call. Try increasing Max tokens per response.");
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
export function visiblePrefix(raw, modelType) {
  raw = beforeMarker(raw, endOfMessage);
  const boundary = modelType === "lfm3" ? initialReasoningEnd(raw) : 0;
  const marker = modelType === "lfm3" ? "<tool_call>" : callStart;
  return raw.slice(0, boundary) + beforeMarker(raw.slice(boundary), marker);
}

function beforeMarker(raw, marker) {
  const index = raw.indexOf(marker);
  if (index >= 0) return raw.slice(0, index);
  for (let n = Math.min(marker.length - 1, raw.length); n > 0; n--) {
    if (raw.endsWith(marker.slice(0, n))) return raw.slice(0, -n);
  }
  return raw;
}
