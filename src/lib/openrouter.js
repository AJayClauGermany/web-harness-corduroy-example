// Signing in to OpenRouter: a person lets this page use their account there (OAuth with PKCE),
// so the page has no server and never sees a password.
import { openRouter } from "./gateways.js";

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
