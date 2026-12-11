export const defaultLog = "{data}/log.jsonl";
export const logHeader = '{"corduroy-log":4}\n';

export function logFilename(value = defaultLog) {
  if (typeof value !== "string" || !value.trim())
    throw new Error("log must name a file inside /workspace.");
  const path = value
    .replaceAll("{data}", "/workspace/.corduroy")
    .replaceAll("{workspace}", "/workspace");
  const name = path.replace(/^\/workspace\//, "").replace(/^(\.\/)+/, "");
  if (
    /[{}\\]/.test(name) ||
    [...name].some((c) => c.charCodeAt(0) < 32) ||
    name.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Use a workspace-relative log filename, {data}, or {workspace}.");
  return name;
}

function storedPayload(text) {
  if (typeof text !== "string") return text;
  try {
    const value = JSON.parse(text);
    // Corduroy's v4 encoding nests JSON only when it round-trips unchanged.
    if (typeof value !== "string" && JSON.stringify(value) === text) return value;
  } catch {
    /* Already a text payload. */
  }
  return text;
}

export function journalLine(event, session, time) {
  const startup = event.name === "process/start";
  const payload = storedPayload(event.payload);
  return (
    JSON.stringify([
      {
        id: event.id,
        time,
        session: startup ? null : session,
        source: "harness",
        cause: null,
        topic: startup ? event.name : "workbench/" + event.name.replaceAll(".", "/"),
        payload: startup
          ? payload
          : { panel: event.source, detail: event.detail, stage: event.stage, payload },
      },
    ]) + "\n"
  );
}

// Each WASM run starts its IDs at one. Translate its causal links into the
// shared browser stream, including links to earlier events of the same commit.
export function nativeJournalCommit(batch, ids, firstId, time) {
  return batch.map((event, index) => {
    const id = firstId + index;
    ids.set(event.id, id);
    return {
      ...event,
      id,
      time,
      cause: ids.get(event.cause) ?? null,
      payload: storedPayload(event.payload),
    };
  });
}
