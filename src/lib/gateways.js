// The model gateways the start screen offers: many makers' models behind one address, asked
// from the page itself, so each has to let a web page call it. The harness's guide knows
// more of them (docs/how-to/use-a-model-gateway.md there); an agent file can name any.

export const openRouter = {
  provider: "openrouter",
  name: "OpenRouter",
  about: "Hundreds of models with one key, several of them free.",
  secret: "openrouter",
  host: "openrouter.ai",
  api: "https://openrouter.ai/api/v1",
  keyLike: "sk-or-…",
  /**
   * Models to begin with: one each of ten families, small or cheap, so that what fails with
   * all of them is the harness's and what fails with one is that model's. The first is the
   * model the harness was tuned with. Those the catalogue no longer has are left out.
   */
  startingSet: [
    "liquid/lfm-3-1.7b:free",
    "ibm-granite/granite-4.2-8b",
    "google/gemma-4-26b-a4b-it:free",
    "qwen/qwen4-35b-a3b",
    "mistralai/mistral-5-nano",
    "nvidia/nemotron-3.5-lightning:free",
    "z-ai/glm-5.3:free",
    "deepseek/deepseek-v4.1-flash",
    "openai/gpt-6-luna",
    "anthropic/claude-haiku-5.5",
  ],
};

export const kilo = {
  provider: "kilo",
  name: "Kilo",
  about: "Free models with no key and no account. A key opens the paid ones.",
  secret: "kilo",
  host: "ai-gateway.kilo.ai",
  api: "https://ai-gateway.kilo.ai/api/v1",
  keyLike: "Kilo API key",
  /** Its free models answer a request that carries no key, so many an hour for an address. */
  freeWithoutKey: true,
  // The first chooses among the free models that are up, and keeps to one for a while.
  startingSet: [
    "kilo-auto/free",
    "liquid/lfm-3-1.7b:free",
    "nvidia/nemotron-3.5-lightning:free",
    "recursive/flint-v1.1:free",
    "prime-intellect/intellect-4:free",
    "upstage/solar-mini-4-5-free",
  ],
};

export const gateways = [openRouter, kilo];

/** The catalogue's models that can work as an agent: they write text and are given tools. */
export function agentModels(catalogue) {
  return catalogue
    .filter(
      (model) =>
        model.supported_parameters?.includes("tools") &&
        model.architecture?.output_modalities?.includes("text") &&
        // The batch and enclave variants of a model are not other models to try.
        !/:(batch|tee)$/.test(model.id) &&
        !model.id.startsWith("~"),
    )
    .map((model) => {
      // Dollars a million tokens. A router's price is not known before it chooses (-1).
      const prompt = Number(model.pricing?.prompt) * 1e6;
      const completion = Number(model.pricing?.completion) * 1e6;
      return {
        id: model.id,
        name: model.name,
        created: model.created ?? 0,
        context: model.context_length,
        output: model.top_provider?.max_completion_tokens || undefined,
        prompt,
        completion,
        // Kilo says which are free to anyone: some that cost nothing still want an account.
        free: model.isFree ?? (prompt === 0 && completion === 0),
      };
    })
    .sort((a, b) => b.created - a.created);
}

export async function fetchModels(gateway, fetch = globalThis.fetch) {
  const response = await fetch(gateway.api + "/models");
  if (!response.ok) throw new Error(`${gateway.name}'s model list answered ${response.status}.`);
  return agentModels((await response.json()).data);
}

/** Those of `models` that can be asked, with a key for `gateway` or without. */
export function usable(models, gateway, hasKey) {
  return gateway.freeWithoutKey && !hasKey ? models.filter((model) => model.free) : models;
}

export function price({ prompt, completion }) {
  if (prompt === 0 && completion === 0) return "Free";
  if (!(prompt >= 0 && completion >= 0)) return "Price varies";
  const dollars = (value) => "$" + Number(value.toPrecision(3));
  return `${dollars(prompt)} in · ${dollars(completion)} out per M`;
}
