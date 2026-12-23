// The guest's way to the hosts its masked secrets go to, beside the package archives: a
// network for unkernel (its `NetBackend`) where those hosts are the only ones there are. The
// page is the server the guest talks to: it reads each HTTP/1.1 request, puts the secret in
// (masked.js), makes the request with the browser's fetch, and hands back the answer.
import { guestAuthority, join, TlsServer } from "./guest-tls.js";
import { remask, remasking, unmask } from "./masked.js";

const latin1 = new TextDecoder("latin1");
const utf8 = new TextEncoder();
const most = { head: 65536, body: 32 * 1024 * 1024 };

// The browser's own to set, or about a connection and not the request.
const kept = new Set(
  "accept-encoding connection content-length cookie expect host keep-alive origin proxy-connection referer te trailer transfer-encoding upgrade user-agent".split(
    " ",
  ),
);
const notPassedBack = new Set(
  "connection content-encoding content-length keep-alive transfer-encoding".split(" "),
);

const bad = (status, why) => Object.assign(new Error(why), { status });

/** Reads requests off a connection's bytes, whole, one after another. */
export class Requests {
  bytes = new Uint8Array();

  push(more) {
    this.bytes = this.bytes.length ? join(this.bytes, more) : more;
  }

  line(from) {
    for (let at = from; at + 1 < this.bytes.length; at++)
      if (this.bytes[at] === 13 && this.bytes[at + 1] === 10) return at;
    return -1;
  }

  /** The next request, or nothing until more of it is there. */
  next() {
    this.head ??= this.readHead();
    if (!this.head) return undefined;
    const body = this.head.chunked ? this.readChunks() : this.readBody();
    if (!body) return undefined;
    const { chunked: _, length: __, ...request } = this.head;
    this.head = undefined;
    return { ...request, body };
  }

  readHead() {
    let end = 0;
    while (this.bytes[end] === 13 && this.bytes[end + 1] === 10) end += 2;
    const lines = [];
    for (let at = end; ;) {
      const stop = this.line(at);
      if (stop < 0 || stop > most.head) {
        if (this.bytes.length > most.head) throw bad(431, "The request's headers are too long.");
        return undefined;
      }
      if (stop === at) {
        end = at + 2;
        break;
      }
      lines.push(latin1.decode(this.bytes.subarray(at, stop)));
      at = stop + 2;
    }
    const [, method, target, minor] = lines[0]?.match(/^([A-Z]+) (\S+) HTTP\/1\.([01])$/) ?? [];
    if (!method) throw bad(400, "This is not an HTTP/1.1 request.");
    const headers = lines.slice(1).map((line) => {
      const [, name, value] = line.match(/^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*(.*?)[ \t]*$/) ?? [];
      if (!name) throw bad(400, "A header could not be read.");
      return [name.toLowerCase(), value];
    });
    this.bytes = this.bytes.subarray(end);
    const all = (name) => headers.filter(([key]) => key === name).map(([, value]) => value);
    const coding = all("transfer-encoding");
    const lengths = new Set(all("content-length"));
    // Two readings of where a request ends is how one is hidden inside another.
    if (coding.length ? coding.join() !== "chunked" || lengths.size : lengths.size > 1)
      throw bad(400, "The request's length could not be read.");
    const [length = "0"] = lengths;
    if (!/^\d+$/.test(length)) throw bad(400, "The request's length could not be read.");
    if (Number(length) > most.body) throw bad(413, "The request is too long.");
    const connection = all("connection").join().toLowerCase();
    return {
      method,
      target,
      headers,
      chunked: coding.length > 0,
      length: Number(length),
      expects: all("expect").some((value) => /^100-continue$/i.test(value)),
      close: minor === "0" ? !connection.includes("keep-alive") : connection.includes("close"),
      old: minor === "0",
    };
  }

  readBody() {
    const { length } = this.head;
    if (this.bytes.length < length) return undefined;
    const body = this.bytes.slice(0, length);
    this.bytes = this.bytes.subarray(length);
    return body;
  }

  readChunks() {
    const parts = [];
    let size = 0;
    for (let at = 0; ;) {
      const stop = this.line(at);
      if (stop < 0) break;
      const [, digits] =
        latin1.decode(this.bytes.subarray(at, stop)).match(/^([0-9a-f]{1,8})\s*(?:;.*)?$/i) ?? [];
      if (!digits) throw bad(400, "The request's body could not be read.");
      const length = parseInt(digits, 16);
      at = stop + 2;
      if (length === 0) {
        // Trailers, of which there are none in use, end with an empty line.
        for (let end; (end = this.line(at)) >= 0; at = end + 2) {
          if (end !== at) continue;
          this.bytes = this.bytes.subarray(end + 2);
          return join(...parts);
        }
        break;
      }
      if ((size += length) > most.body) throw bad(413, "The request is too long.");
      if (this.bytes.length < at + length + 2) break;
      parts.push(this.bytes.slice(at, at + length));
      at += length + 2;
    }
    return undefined;
  }
}

/** Make one request of the guest's to `origin`, with its secrets put in, and answer it. */
export async function forward(
  request,
  origin,
  { masked, reveal, refused, fetch = globalThis.fetch, signal },
) {
  const { method, target, headers, body } = request;
  const path = target.replace(/^https?:\/\/[^/?#]*/i, "") || "/";
  if (!path.startsWith("/")) throw bad(400, "The request names no path.");
  const url = origin + path;
  const sent = headers.filter(([name]) => !kept.has(name));
  let put;
  try {
    put = await unmask({ url, headers: sent }, masked(), reveal);
  } catch (error) {
    refused?.(error.message);
    throw bad(403, `Not sent: ${error.message}.`);
  }
  const { used } = put;
  if (!origin.startsWith("https:"))
    throw bad(403, `Not sent: ${new URL(origin).hostname} is reached over HTTPS alone.`);
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: put.headers,
      body: body.length ? body : undefined,
      // Another address is not the one the secret was checked for.
      redirect: used.length ? "manual" : "follow",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal,
    });
  } catch (error) {
    const why = "It may be down, or not let a web page call it this way.";
    throw bad(502, `Could not reach ${new URL(url).host}: ${remask(error.message, used)}. ${why}`);
  }
  if (response.type === "opaqueredirect")
    throw bad(502, "It answers with a redirect, which a request holding a secret does not follow.");
  return {
    status: response.status,
    headers: [...response.headers]
      .filter(([name]) => !notPassedBack.has(name))
      .map(([name, value]) => [name, remask(value, used)]),
    body: used.length ? response.body?.pipeThrough(remasking(used)) : response.body,
  };
}

/** One connection's requests, answered in order: `write` and `end` are its other side. */
class Exchange {
  requests = new Requests();
  stopping = new AbortController();
  answering = false;

  constructor({ origin, options, write, end, room }) {
    Object.assign(this, { origin, options, write, end, room });
  }

  receive(bytes) {
    this.requests.push(bytes);
    if (!this.answering) this.answer();
  }

  async answer() {
    this.answering = true;
    let request;
    try {
      for (;;) {
        request = undefined;
        request = this.requests.next();
        if (!request) {
          if (!this.requests.head?.expects || this.went) break;
          this.went = true;
          await this.write(utf8.encode("HTTP/1.1 100 Continue\r\n\r\n"));
          continue;
        }
        const signal = this.stopping.signal;
        const answer = await forward(request, this.origin, { ...this.options, signal });
        await this.say(request, answer);
        this.went = false;
        if (request.close) return this.end();
      }
    } catch (error) {
      if (this.stopping.signal.aborted) return undefined;
      // Once an answer has begun, ending short is the only way left to say it failed.
      if (!this.begun) {
        const text = utf8.encode(error.message + "\n");
        const headers = [["content-type", "text/plain; charset=utf-8"]];
        const body = new Blob([text]).stream();
        await this.say(
          { close: true, method: request?.method },
          { status: error.status ?? 500, headers, body },
        );
      }
      return this.end();
    } finally {
      this.answering = false;
    }
    return undefined;
  }

  async say(request, { status, headers, body }) {
    this.begun = true;
    const bare = request.method === "HEAD" || status === 204 || status === 304;
    // A client of version 1.0 knows no chunks: the end of the connection ends the answer.
    if (request.old) request.close = true;
    const lines = headers.map(([name, value]) => `${name}: ${value}`);
    if (!bare && !request.old) lines.push("transfer-encoding: chunked");
    if (request.close) lines.push("connection: close");
    const head = `HTTP/1.1 ${status} ${status < 400 ? "OK" : "Error"}\r\n${lines.join("\r\n")}\r\n\r\n`;
    await this.write(Uint8Array.from(head, (letter) => letter.charCodeAt(0)));
    if (bare) await body?.cancel();
    else {
      const end = utf8.encode("\r\n");
      const reader = body?.getReader();
      for (let read; reader && !(read = await reader.read()).done;) {
        const { value } = read;
        if (!value.length) continue;
        await this.room();
        await this.write(
          request.old ? value : join(utf8.encode(value.length.toString(16) + "\r\n"), value, end),
        );
      }
      if (!request.old) await this.write(utf8.encode("0\r\n\r\n"));
    }
    this.begun = false;
  }

  stop() {
    this.stopping.abort();
  }
}

/**
 * The network: `masked()` lists the secrets the guest holds stand-ins for, each with the
 * `hosts` it may go to, and `reveal(name, url)` asks Corduroy for a value. A host is there
 * while some masked secret names it, and no other host is. `refused(why)` hears of a secret
 * that was not sent.
 */
export async function guestGateway({ masked, reveal, refused, fetch }) {
  const authority = await guestAuthority();
  const served = (name) => masked().some(({ hosts }) => hosts.includes(name));
  // Addresses set aside for examples (RFC 5737), so none is a real host's.
  const names = [];
  const lookup = async (asked) => {
    const name = asked.toLowerCase().replace(/\.$/, "");
    if (!served(name)) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    if (!names.includes(name)) names.push(name);
    return ["203.0.113." + (names.indexOf(name) + 1)];
  };
  const named = (host) => names[Number(host.match(/^203\.0\.113\.(\d+)$/)?.[1]) - 1] ?? host;

  const connect = ({ host, port }, events) => {
    const name = named(host);
    let over = false;
    let resume;
    const close = (error) => {
      if (over) return;
      over = true;
      exchange?.stop();
      resume?.();
      if (!error) events.onEnd();
      events.onClose(error);
    };
    let exchange;
    if (!served(name) || ![80, 443].includes(port)) {
      const refused = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
      queueMicrotask(() => close(refused));
      return {
        write() {},
        end() {},
        destroy: () => (over = true),
        pause() {},
        resume() {},
        buffered: 0,
      };
    }
    const deliver = (bytes) => over || events.onData(bytes);
    let paused;
    const room = () => paused;
    const options = { masked, reveal, refused, fetch };
    let secure;
    if (port === 443) {
      secure = new TlsServer({
        // The name in the handshake is the one the secret is checked for, so it is the one
        // that was looked up.
        certify: async (asked) => {
          if (asked !== name) throw new Error("another host's name");
          return authority.certify(name);
        },
        send: deliver,
        onData: (bytes) => exchange.receive(bytes.slice()),
        onEnd: () => close(null),
      });
    }
    exchange = new Exchange({
      origin: (secure ? "https://" : "http://") + name,
      options,
      room,
      write: (bytes) => (secure ? secure.write(bytes) : deliver(bytes)),
      end: () => (secure ? secure.end() : close(null)),
    });
    queueMicrotask(() => over || events.onConnect());
    return {
      write: (bytes) => (secure ?? exchange).receive(bytes.slice()),
      // A client may finish asking and still wait for the answer.
      end: () => exchange.answering || close(null),
      destroy() {
        over = true;
        exchange.stop();
        resume?.();
      },
      pause: () => (paused ??= new Promise((go) => (resume = go))),
      resume() {
        paused = undefined;
        resume?.();
      },
      buffered: 0,
    };
  };
  return { pem: authority.pem, backend: { lookup, connect } };
}
