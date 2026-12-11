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

/**
 * One commit of Corduroy's event stream as a line of the journal, as its JSONL store writes
 * it: the commit's events in one array, each payload parsed where it is JSON. The workbench's
 * own events are among them, recorded by the extension `workbench` as `workbench/...`.
 */
export function journalCommit(events) {
  return JSON.stringify(events) + "\n";
}

/** The extension the workbench itself is: its prompt, and the events it records. */
export const WORKBENCH = "workbench";

/**
 * Record the workbench's own event `name` (`model.load`, say) of the panel `panel` in the
 * agent's stream, as the extension `workbench`'s: the topic `workbench/model/load`.
 */
export function recordWorkbench(agent, panel, name, detail, { stage, payload } = {}) {
  agent.record("plugin:" + WORKBENCH, [
    {
      topic: WORKBENCH + "/" + name.replaceAll(".", "/"),
      payload: { panel, name, detail, stage, payload },
    },
  ]);
}

/**
 * A committed event as the session log shows it, numbered `id`, its time from `epoch`: the
 * workbench's own as it recorded it (`own`), and Corduroy's under its topic.
 */
export function logEvent(event, id, epoch) {
  const time = event.time - epoch;
  if (event.source === "plugin:" + WORKBENCH) {
    const { panel, name, detail, stage, payload } = event.payload;
    return { own: true, shown: { id, time, source: panel, name, detail, stage, payload } };
  }
  return {
    own: false,
    shown: {
      id,
      time,
      source: "harness",
      name: event.topic,
      detail: "Corduroy event from " + event.source + ".",
      payload:
        typeof event.payload === "string" ? event.payload : JSON.stringify(event.payload, null, 2),
      stage: 2,
    },
  };
}
