import { endOfMessage } from "./model-protocol.js";

// Runs inside the model worker. Only the ordinary generation may stream text
// or return a completion to Corduroy for tool dispatch.
export async function generateWithPlanning(request, generate, report) {
  const { planningPrompt, messages } = request;
  const user = messages.at(-1);
  if (!planningPrompt || user.role !== "user") return generate(request, true);

  report("plan.start");
  const draft = await generate(
    {
      ...request,
      messages: [{ role: "system", content: planningPrompt }, ...messages.slice(1)],
      tools: [],
      temperature: 0,
      max_tokens: request.max_tokens === undefined ? undefined : Math.min(96, request.max_tokens),
    },
    false,
  );
  const text = draft.trimEnd();
  const plan = (text.endsWith(endOfMessage) ? text.slice(0, -endOfMessage.length) : text).trim();
  // A draft containing model control tokens is unusable as plain-text guidance.
  const usable = plan && !plan.includes("<|") && !plan.includes("<tool_call>");
  report("plan.complete", usable ? plan : undefined);
  if (!usable) return generate(request, true);

  return generate(
    {
      ...request,
      messages: [
        ...messages,
        { role: "assistant", content: "Proposed steps:\n" + plan },
        {
          role: "user",
          content:
            "Respond to my original request. Use tools for the actions I requested and check their results.",
        },
      ],
    },
    true,
  );
}
