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
  { id: "model", name: "Local model", icon: "cpu", color: "blue" },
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

export const contextLimits = { messages: 5, messageUnits: 1000, fileUnits: 1600 };

export function attachmentText(file, settings) {
  return settings.attachFile && file ? file.text.slice(0, contextLimits.fileUnits) : "";
}

export function makeRequest(messages, file, settings, modelType) {
  const context =
    settings.attachFile && file
      ? "\nSelected workspace file: " + file.name + "\n" + attachmentText(file, settings)
      : "";
  const prompt =
    (settings.system || "").replaceAll("{workspace}", "/workspace") +
    " " +
    (modelType === "lfm3"
      ? "To list files, use the bash tool with the command ls. "
      : `To list files, call ${callStart}[bash(command="ls")]${callEnd}. `) +
    "Wait for the tool result, then answer using its output.";
  return {
    ...(settings.planBeforeActing && {
      planningPrompt:
        "Draft a short action plan for the latest request. In up to three short steps, identify the files, any tools needed (read, write, edit, bash), and how to check the result. Use plain text. The work will be done in the next pass." +
        context,
    }),
    messages: [
      { role: "system", content: prompt + context },
      ...messages
        .filter((message) => message.role !== "shell" && message.content && !message.failed)
        .slice(-contextLimits.messages)
        .map(({ role, content }) => ({
          role,
          content: content.slice(-contextLimits.messageUnits),
        })),
    ],
    temperature: settings.temperature,
    max_tokens: settings.maxTokens,
    context_tokens: settings.context_tokens,
    output_tokens: settings.output_tokens,
    stream: settings.streaming ?? true,
  };
}

export const stages = ["Input", "Context", "Model", "Output"];
export function elapsed(ms) {
  return (ms / 1000).toFixed(2) + "s";
}
