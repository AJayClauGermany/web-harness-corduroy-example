// Masked secrets: a program in the guest holds a stand-in for a credential, and the page puts
// the value in its place on the way out, in requests to the hosts the secret may go to. It is
// the shell's side of Corduroy's secrets as its design has it ("masked"), tried here because
// everything the guest sends passes through the page.
//
// What a secret may be sent to is Corduroy's to say: each value comes from its `Secrets`, for
// the whole URL it is about to go to. What is kept here is the rest:
//
// * A value goes only into a header that carries credentials. Another header, the address or
//   the body can end up somewhere others read (OpenRouter shows the `X-Title` it is sent), so
//   a stand-in in an address or another header is refused, and one in a body stays as it is.
// * What comes back is masked again, for a server that repeats what it was sent.
// * A request with a value in it follows no redirect.

/** The variable a program finds the secret `name` in: `openrouter` is OPENROUTER_API_KEY. */
export function variable(name) {
  const upper = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return /_(KEY|TOKEN|SECRET|PASSWORD)$/.test(upper) ? upper : upper + "_API_KEY";
}

/** A stand-in for the secret `name`: says what it is, and is like nothing else. */
export function standIn(name) {
  const random = crypto.getRandomValues(new Uint8Array(12));
  const tail = Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `masked-${name}-${tail}`;
}

/** Why a request was not sent, in words for the program that made it. */
export class Refused extends Error {}

const carriesCredentials = (name) =>
  /^(proxy-)?authorization$|(^|-)(api-?key|key|token|auth|secret)$/.test(name);

// A Basic credential holds the stand-in in base64: `git` sends a token so.
const basic = /^(Basic\s+)([A-Za-z0-9+/=]+)$/i;
function decoded(text) {
  try {
    return atob(text);
  } catch {
    return "";
  }
}

/**
 * The headers of a request to `url` with each stand-in replaced by its value, and what was
 * put in. `masked` lists the secrets as `{ name, standIn }`, and `reveal(name, url)` gives a
 * value for that URL or throws why not.
 */
export async function unmask({ url, headers }, masked, reveal) {
  const address = [url, unescaped(url)];
  for (const { name, standIn } of masked)
    if (address.some((part) => part.includes(standIn)))
      throw new Refused(`the secret \`${name}\` goes in a header, never in an address`);
  const used = [];
  const put = new Headers();
  for (const [name, text] of headers) {
    const [, scheme, packed] = text.match(basic) ?? [];
    const plain = packed ? decoded(packed) : text;
    let value = plain;
    for (const secret of masked) {
      if (!plain.includes(secret.standIn)) continue;
      if (!carriesCredentials(name.toLowerCase()))
        throw new Refused(
          `the secret \`${secret.name}\` goes in a header that carries credentials, and \`${name}\` is not one`,
        );
      const real = await reveal(secret.name, url);
      value = value.replaceAll(secret.standIn, () => real);
      used.push({ ...secret, value: real });
    }
    put.append(name, value === plain ? text : packed ? scheme + btoa(value) : value);
  }
  return { headers: put, used };
}

function unescaped(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** `text` with the values of the secrets `used` taken out again. */
export function remask(text, used) {
  for (const { value, standIn } of used) text = text.replaceAll(value, () => standIn);
  return text;
}

/**
 * The same for a stream of bytes, wherever it is cut: only an end that could be the start of
 * a value is held back until more of it is seen.
 */
export function remasking(used) {
  const encoder = new TextEncoder();
  const swaps = used
    .filter(({ value }) => value)
    .map(({ value, standIn }) => [encoder.encode(value), encoder.encode(standIn)]);
  let held = new Uint8Array();
  const starts = (bytes, at, value) => {
    const length = Math.min(value.length, bytes.length - at);
    for (let i = 0; i < length; i++) if (bytes[at + i] !== value[i]) return false;
    return true;
  };
  return new TransformStream({
    transform(chunk, controller) {
      const bytes = new Uint8Array(held.length + chunk.length);
      bytes.set(held);
      bytes.set(chunk, held.length);
      let from = 0;
      let at = 0;
      while (at < bytes.length) {
        const swap = swaps.find(([value]) => starts(bytes, at, value));
        if (!swap) {
          at++;
          continue;
        }
        const [value, instead] = swap;
        if (bytes.length - at < value.length) break;
        if (at > from) controller.enqueue(bytes.slice(from, at));
        controller.enqueue(instead);
        from = at += value.length;
      }
      if (at > from) controller.enqueue(bytes.slice(from, at));
      held = bytes.slice(at);
    },
    flush(controller) {
      if (held.length) controller.enqueue(held);
    },
  });
}
