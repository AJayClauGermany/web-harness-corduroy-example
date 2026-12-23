import { visiblePrefix } from "./model-protocol.js";

// Older streams may only contain the closing tag. Classify their prefix once it arrives.
function splitThinking(content, streaming) {
  if (streaming) {
    const markerStart = content.lastIndexOf("<");
    const tail = markerStart < 0 ? "" : content.slice(markerStart);
    if (tail && ["<think>", "</think>"].some((tag) => tag.startsWith(tail) && tail !== tag))
      content = content.slice(0, -tail.length);
  }

  const segments = [];
  let start = 0;
  let thinking = false;
  function append(text, reasoning, status) {
    if (text.trim() || (reasoning && status === "Thinking"))
      segments.push({ kind: reasoning ? "reasoning" : "text", content: text, status });
  }

  // Quoted markers in Markdown code are literal examples.
  for (const marker of content.matchAll(/(`+)[\s\S]*?\1|<\/?think>/g)) {
    if (marker[1]) continue;
    const closing = marker[0] === "</think>";
    const implicit = closing && start === 0;
    append(
      content.slice(start, marker.index),
      thinking || implicit,
      thinking || implicit ? "Done" : undefined,
    );
    thinking = !closing;
    start = marker.index + marker[0].length;
  }
  append(
    content.slice(start),
    thinking,
    thinking ? (streaming ? "Thinking" : "Incomplete") : undefined,
  );
  return segments;
}

// How a finished call stands: Failed where the call failed, and where it ran, what its tool
// said its work came to. A command that exited 1 ran: it is shown as its exit status, not as
// a failure (`returned`, a prototype of the harness's, X42).
function standing(result) {
  if (result.ok === false) return "Failed";
  const code = result.returned?.code;
  return code !== undefined && code !== 0 ? `Exit ${code}` : "Done";
}

// One projection per operator turn. Event IDs refer back to the append-only journal.
export class ChatTurn {
  constructor(parts, modelType) {
    this.parts = parts;
    this.calls = new Map();
    this.preview = [];
    this.modelType = modelType;
  }

  add(kind, title, event, status = "Done") {
    this.parts.push({ id: event.id, kind, title, status, detail: event.detail });
    // Read back the reactive object when the transcript belongs to a Svelte session.
    return this.parts.at(-1);
  }

  text(id, content, streaming) {
    const segments = splitThinking(content, streaming);
    for (const [i, segment] of segments.entries()) {
      let part = this.preview[i];
      if (!part) {
        this.parts.push({ id });
        part = this.parts.at(-1);
        this.preview.push(part);
      }
      if (segment.status === "Done") part.endId ??= id;
      else part.endId = undefined;
      Object.assign(part, segment);
    }
    for (const unused of this.preview.splice(segments.length))
      this.parts.splice(this.parts.indexOf(unused), 1);
  }

  settle(part, event, status = "Done") {
    if (!part) return;
    part.status = status;
    part.endId = event.id;
  }

  workbench(event) {
    switch (event.name) {
      case "context.assemble":
        this.add("context", "Context assembled", event);
        break;
      case "model.load":
        this.loading = this.add("model", "Load model", event, "Running");
        break;
      case "model.ready":
        this.settle(this.loading, event);
        if (this.loading) this.loading.detail = event.detail;
        break;
      case "request.send":
        this.request = this.add("model", "Model request", event, "Running");
        this.preview = [];
        this.raw = "";
        this.thinking = false;
        break;
      case "request.retry":
        // Corduroy voids what was shown of the answer that failed.
        for (const part of this.preview) this.parts.splice(this.parts.indexOf(part), 1);
        this.endPending(event, "Retried");
        this.request = this.add("model", "Asked again", event, "Running");
        this.raw = "";
        this.thinking = false;
        break;
      case "reasoning.start":
        this.raw = "<think>";
        this.text(this.request?.id ?? event.id, this.raw, true);
        break;
      case "plan.start":
        this.plan = this.add("plan", "Action plan", event, "Thinking");
        break;
      case "plan.complete":
        this.settle(this.plan, event);
        if (this.plan)
          this.plan.detail = event.payload || "Planning finished without usable steps.";
        break;
      case "runtime.fallback":
        this.endPending(event, "Retried");
        this.add("model", "Retry on CPU", event);
        break;
      case "runtime.error":
      case "turn.stop": {
        const status = event.name === "turn.stop" ? "Stopped" : "Failed";
        this.endPending(event, status);
        this.add("error", event.detail, event, status);
        break;
      }
    }
  }

  // What Corduroy's live channel shows of the reply being written: a preview, never recorded.
  // Pieces may arrive after the reply's message, which settles the preview; those are dropped.
  live(shown) {
    if (!["text", "thinking"].includes(shown.type) || this.raw === undefined) return;
    // A model in the tab writes its reasoning into its text; an API gives it apart.
    const thinking = shown.type === "thinking";
    if (thinking !== this.thinking && (thinking || this.thinking))
      this.raw += thinking ? "<think>" : "</think>";
    this.thinking = thinking;
    this.raw += shown.text;
    this.text(this.request?.id, visiblePrefix(this.raw, this.modelType), true);
  }

  endPending(event, status) {
    for (const part of this.parts) {
      if (["Running", "Thinking", "Queued"].includes(part.status)) this.settle(part, event, status);
    }
    this.preview = [];
  }

  native(event) {
    const relevant =
      event.topic.startsWith("tool/") || (event.topic === "message" && event.source === "agent");
    if (!relevant) return;
    // The v4 journal keeps payloads as strings when JSON cannot round-trip exactly.
    const data = typeof event.payload === "string" ? JSON.parse(event.payload) : event.payload;
    if (event.topic === "message" && event.source === "agent") {
      const said = (type) =>
        data.parts
          .filter((part) => part.type === type && part.text)
          .map((part) => part.text)
          .join("\n");
      const thought = said("thinking");
      const content = (thought && "<think>" + thought + "</think>") + said("text");
      this.text(event.id, content, false);
      this.preview = [];
      this.raw = undefined;
      this.settle(this.request, event);
    } else if (event.topic === "tool/call") {
      const part = this.add("tool", data.tool, event, "Queued");
      part.input = data.input;
      this.calls.set(event.id, part);
    } else if (event.topic === "tool/start" || event.topic === "tool/result") {
      const part = this.calls.get(event.cause);
      if (!part) return;
      if (event.topic === "tool/start") {
        part.status = "Running";
      } else {
        part.output = data.output;
        this.settle(part, event, standing(data));
      }
    }
  }
}
