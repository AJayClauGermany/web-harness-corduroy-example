// Both transports expose the same fixed instruction model and stream plain text deltas.
export const modelName = "SmolLM2-360M";
const browserId = "SmolLM2-360M-Instruct-q4f32_1-MLC";
const ollamaUrl = "http://127.0.0.1:11434";
const ollamaModel = "smollm2:360m";
let engine;

export async function loadModel(runtime, progress, signal) {
  if (runtime === "ollama") {
    const response = await fetch(ollamaUrl + "/api/show", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: ollamaModel }),
      signal,
    });
    if (!response.ok)
      throw new Error("Install the fixed local model with ollama pull smollm2:360m.");
    return;
  }
  if (engine) return;
  if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) {
    throw new Error(
      "WebGPU is unavailable. Open a WebGPU-enabled browser or select the local Ollama runtime in Local model.",
    );
  }
  const moduleUrl = "https://esm.run/@mlc-ai/web-llm@0.2.89";
  const { CreateMLCEngine } = await import(/* @vite-ignore */ moduleUrl);
  signal.throwIfAborted();
  engine = await CreateMLCEngine(
    browserId,
    {
      initProgressCallback: ({ text, progress: value }) => progress(text, value),
    },
    { context_window_size: 2048 },
  );
}

export async function* readOllamaStream(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      pending += value ?? "";
      const lines = pending.split("\n");
      pending = done ? "" : lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const chunk = JSON.parse(line);
        if (chunk.error) throw new Error(chunk.error);
        if (chunk.message?.content) yield chunk.message.content;
        if (chunk.done) return;
      }
      if (done) throw new Error("The local model connection ended before completion.");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// This in-process adapter is the simulated localhost chat endpoint shown in the trace.
export async function* streamModel(runtime, request, signal) {
  if (runtime === "ollama") {
    const response = await fetch(ollamaUrl + "/api/chat", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ollamaModel,
        messages: request.messages,
        stream: true,
        options: { temperature: request.temperature, num_predict: request.max_tokens },
      }),
    });
    if (!response.ok || !response.body)
      throw new Error("The local Ollama server could not complete this request.");
    yield* readOllamaStream(response.body);
    return;
  }
  const interrupt = () => engine.interruptGenerate();
  signal.addEventListener("abort", interrupt, { once: true });
  try {
    signal.throwIfAborted();
    const chunks = await engine.chat.completions.create(request);
    for await (const chunk of chunks) {
      signal.throwIfAborted();
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) yield delta;
    }
  } finally {
    signal.removeEventListener("abort", interrupt);
  }
}
