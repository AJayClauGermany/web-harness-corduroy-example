import { callStart, callEnd } from "./model-protocol.js";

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
export const defaults = { temperature: 0.1, maxTokens: 128, attachFile: true, requireToken: false };

export function makeRequest(messages, file, settings) {
  let prompt =
    "You are the local assistant in the Corduroy workbench. Use tools to carry out requests in /workspace. " +
    `To list files, call ${callStart}[bash(command="ls")]${callEnd}. ` +
    "Wait for the tool result, then answer using its output.";
  if (settings.attachFile && file) {
    prompt += "\nSelected workspace file: " + file.name + "\n" + file.text.slice(0, 1600);
  }
  return {
    messages: [
      { role: "system", content: prompt },
      ...messages
        .filter((message) => message.role !== "shell" && message.content && !message.failed)
        .slice(-5)
        .map(({ role, content }) => ({ role, content: content.slice(-1000) })),
    ],
    temperature: settings.temperature,
    max_tokens: settings.maxTokens,
    stream: true,
  };
}

export const stages = ["Input", "Context", "Model", "Output"];
export function elapsed(ms) {
  return (ms / 1000).toFixed(2) + "s";
}
