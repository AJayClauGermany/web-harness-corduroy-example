import { callStart, callEnd } from "./model-protocol.js";

import { defaultModelName, defaultSystem, initialTurns } from "./agent-file.js";
export { defaultModelName };
export const panels = [
  { id: "viewer", name: "File viewer", icon: "file", color: "blue" },
  { id: "chat", name: "Chat interface", icon: "chat", color: "peach" },
  { id: "log", name: "Session log", icon: "log", color: "yellow" },
  { id: "files", name: "File system", icon: "folder", color: "mint" },
  { id: "harness", name: "Corduroy harness", icon: "chip", color: "lime" },
  { id: "vault", name: "Credentials", icon: "key", color: "pink" },
  { id: "config", name: "Configuration", icon: "sliders", color: "purple" },
  { id: "model", name: "Model", icon: "cpu", color: "blue" },
  { id: "extra", name: "Expansion slot", icon: "box", color: "neutral" },
];

export function panelNeighbors(panel, columns) {
  const index = panels.indexOf(panel);
  const column = index % columns;
  const neighbors = {
    left: column > 0 && panels[index - 1],
    up: panels[index - columns],
    down: panels[index + columns],
    right: column + 1 < columns && panels[index + 1],
  };
  return Object.entries(neighbors).map(([direction, target]) => ({
    direction,
    target: target && target.id !== "extra" ? target : null,
  }));
}

export function initialFiles() {
  return [
    {
      name: "README.md",
      text: "# Hello, Corduroy!\n\nThis is your local workspace.\nOpen a file, then ask the model\na question about its contents.",
    },
    {
      name: "notes.md",
      text: "# Field notes\n\nA turn begins with a user message. The harness assembles context, calls the provider, and records the response.",
    },
    {
      name: "tasks.json",
      text: JSON.stringify({ tasks: ["Explore the workspace", "Trace a model request"] }, null, 2),
    },
  ];
}
export const defaults = {
  system: defaultSystem,
  max_turns: initialTurns,
  temperature: 0.1,
  maxTokens: undefined,
  attachFile: true,
  requireToken: false,
  planBeforeActing: false,
};

// The conversation is Corduroy's, read back from the journal; the small model is shown the
// turns since the third last message, and at most this much of the selected file.
export const contextLimits = { turns: 3, fileUnits: 1600 };

/** The model type of every model behind an API, where one in the tab has its architecture. */
export const hostedType = "hosted";

/** How much of one tool result a model is shown: small models lose the thread in a long one. */
export const resultTokens = { browser: 1024, hosted: 8192 };

/** A request to a model behind an API, from Corduroy's own and the agent file's settings. */
export function hostedBody(request, settings) {
  const { maxTokens, output_tokens, temperature, streaming, hosted } = settings;
  const most = Math.min(maxTokens ?? Infinity, output_tokens ?? Infinity);
  return {
    ...request,
    ...(most < Infinity && { max_tokens: most }),
    ...(temperature !== undefined && { temperature }),
    ...(hosted.thinking && {
      reasoning: hosted.thinking === "off" ? { enabled: false } : { effort: hosted.thinking },
    }),
    ...(streaming && { stream: true, stream_options: { include_usage: true } }),
  };
}

export function attachmentText(file, settings) {
  return settings.attachFile && file ? file.text.slice(0, contextLimits.fileUnits) : "";
}

/**
 * What a turn asks of the model beside the conversation: the system prompt (the agent file's,
 * how to call a tool, and the selected file) and the generation settings.
 */
export function makeRequest(file, settings, modelType) {
  const context =
    settings.attachFile && file
      ? "\nSelected workspace file: " + file.name + "\n" + attachmentText(file, settings)
      : "";
  // The small models that run in the tab are told how a call is written. One behind an API
  // is given its tools as its API takes them, and the agent file's prompt as it is.
  const teaching =
    modelType === hostedType
      ? ""
      : " " +
        (modelType === "lfm3"
          ? "To list files, use the bash tool with the command ls. "
          : `To list files, call ${callStart}[bash(command="ls")]${callEnd}. `) +
        "Wait for the tool result, then answer using its output.";
  const prompt = (settings.system || "").replaceAll("{workspace}", "/workspace") + teaching;
  return {
    system: prompt + context,
    settings: {
      ...(settings.planBeforeActing && {
        planningPrompt:
          "Draft a short action plan for the latest request. In up to three short steps, identify the files, any tools needed (read, write, edit, bash), and how to check the result. Use plain text. The work will be done in the next pass." +
          context,
      }),
      temperature: settings.temperature,
      max_tokens: settings.maxTokens,
      context_tokens: settings.context_tokens,
      output_tokens: settings.output_tokens,
      stream: settings.streaming ?? true,
    },
  };
}

export const stages = ["Input", "Context", "Model", "Output"];
export function elapsed(ms) {
  return (ms / 1000).toFixed(2) + "s";
}
