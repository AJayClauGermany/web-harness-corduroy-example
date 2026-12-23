// OpenRouter: many models behind one API and one key. Its catalogue is public, and a person
// lets this page use their account by signing in there (OAuth with PKCE), so the page has no
// server and never sees a password.

export const openRouter = {
  provider: "openrouter",
  secret: "openrouter",
  host: "openrouter.ai",
  api: "https://openrouter.ai/api/v1",
};

/**
 * Models to begin with: one each of ten families, small or cheap, so that what fails with all
 * of them is the harness's and what fails with one is that model's. The first is the model
 * the harness was tuned with. Those the catalogue no longer has are left out.
 */
export const startingSet = [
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
];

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
    .map((model) => ({
      id: model.id,
      name: model.name,
      created: model.created ?? 0,
      context: model.context_length,
      output: model.top_provider?.max_completion_tokens ?? undefined,
      // Dollars a million tokens. A router's price is not known before it chooses (-1).
      prompt: Number(model.pricing?.prompt) * 1e6,
      completion: Number(model.pricing?.completion) * 1e6,
    }))
    .sort((a, b) => b.created - a.created);
}

export async function fetchModels(fetch = globalThis.fetch) {
  const response = await fetch(openRouter.api + "/models");
  if (!response.ok) throw new Error(`OpenRouter's model list answered ${response.status}.`);
  return agentModels((await response.json()).data);
}

export function price({ prompt, completion }) {
  if (prompt === 0 && completion === 0) return "Free";
  if (!(prompt >= 0 && completion >= 0)) return "Price varies";
  const dollars = (value) => "$" + Number(value.toPrecision(3));
  return `${dollars(prompt)} in · ${dollars(completion)} out per M`;
}

// -- Signing in --

const pendingKey = "corduroy.openrouter.pending";
const base64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** Where to send the person to sign in, and back to `page`. What proves it was us is kept. */
export async function signInUrl(page, storage, extra = {}) {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  storage.setItem(pendingKey, JSON.stringify({ verifier, state, ...extra }));
  const url = new URL("https://openrouter.ai/auth");
  const callback = new URL(page);
  callback.search = callback.hash = "";
  url.search = new URLSearchParams({
    callback_url: callback.href,
    code_challenge: base64url(new Uint8Array(digest)),
    code_challenge_method: "S256",
    state,
    // Suggestions the person can change there: a key for trying things out, that ends.
    key_label: "Corduroy workbench",
    limit: "5",
    expiration: "30-days",
  });
  return url.href;
}

/**
 * The key a person who has just come back from OpenRouter gave this page, with what
 * `signInUrl` was told to remember. Nothing if `page` is not such a return.
 */
export async function finishSignIn(page, storage, fetch = globalThis.fetch) {
  const asked = new URL(page).searchParams;
  const code = asked.get("code");
  const kept = storage.getItem(pendingKey);
  if (!code || !kept) return undefined;
  storage.removeItem(pendingKey);
  const { verifier, state, ...extra } = JSON.parse(kept);
  if (asked.get("state") !== state)
    throw new Error("This sign-in was not started here. Connect OpenRouter again.");
  const response = await fetch(openRouter.api + "/auth/keys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
  });
  const said = await response.json().catch(() => ({}));
  if (!response.ok || !said.key)
    throw new Error("OpenRouter gave no key: " + (said.error?.message ?? response.status));
  return { key: said.key, ...extra };
}
