// The page's end of HTTPS for programs in the guest: enough of TLS 1.3 (RFC 8446) to be the
// server an ordinary client talks to, and the certificates it shows.
//
// This keeps nothing secret and is not meant to. Both ends are in this tab, and the request
// goes out again over the browser's own HTTPS, which checks the real server. It is here
// because programs speak HTTPS to the hosts a masked secret goes to, and the page has to read
// a request to put the secret in. The authority is made anew for each guest, only the guest
// trusts it, and its key never leaves the worker. The cryptography is the browser's.

const { subtle } = crypto;
const utf8 = new TextEncoder();
const none = new Uint8Array();
const ecdsa = { name: "ECDSA", namedCurve: "P-256" };
const signing = { name: "ECDSA", hash: "SHA-256" };

export function join(...parts) {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

// -- Certificates --

const hash = async (bytes) => new Uint8Array(await subtle.digest("SHA-256", bytes));

/** One DER value: a tag, a length, and what it holds. */
function der(tag, ...parts) {
  const body = join(...parts.map((part) => (Array.isArray(part) ? Uint8Array.from(part) : part)));
  const { length } = body;
  const size =
    length < 128 ? [length] : length < 256 ? [129, length] : [130, length >> 8, length & 255];
  return join(Uint8Array.of(tag, ...size), body);
}
const sequence = (...parts) => der(0x30, ...parts);
const octets = (...parts) => der(4, ...parts);
const bits = (bytes, unused = 0) => der(3, [unused], bytes);
const yes = der(1, [255]);
const ecdsaWithSha256 = sequence(der(6, [0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2]));
const commonName = (text) =>
  sequence(der(0x31, sequence(der(6, [0x55, 4, 3]), der(12, utf8.encode(text)))));
const extension = (id, value, critical = false) =>
  sequence(der(6, [0x55, 0x1d, id]), critical ? yes : none, octets(value));
const time = (date) =>
  der(
    0x17,
    utf8.encode(
      date
        .toISOString()
        .slice(2)
        .replace(/[-:T]|\.\d+/g, ""),
    ),
  );

/** An unsigned number's DER, without leading zeros and never read as negative. */
function integer(bytes) {
  let from = 0;
  while (from < bytes.length - 1 && bytes[from] === 0) from++;
  const rest = bytes.subarray(from);
  return der(2, rest[0] & 0x80 ? [0] : [], rest);
}

/** WebCrypto gives an ECDSA signature as two numbers side by side; TLS and X.509 want DER. */
async function sign(key, bytes) {
  const raw = new Uint8Array(await subtle.sign(signing, key, bytes));
  return sequence(integer(raw.subarray(0, 32)), integer(raw.subarray(32)));
}

const day = 86400000;

async function certificate({ subject, names, publicKey, issuer, issuerId, issuerKey }) {
  const spki = new Uint8Array(await subtle.exportKey("spki", publicKey));
  const id = (await hash(spki)).subarray(0, 20);
  const authority = !names;
  const body = sequence(
    der(0xa0, der(2, [2])),
    integer(join(Uint8Array.of(1), crypto.getRandomValues(new Uint8Array(15)))),
    ecdsaWithSha256,
    commonName(issuer),
    sequence(time(new Date(Date.now() - day)), time(new Date(Date.now() + 90 * day))),
    commonName(subject),
    spki,
    der(
      0xa3,
      sequence(
        extension(0x13, sequence(authority ? yes : none), true),
        // It signs certificates, or it signs handshakes.
        extension(0x0f, authority ? bits([6], 1) : bits([0x80], 7), true),
        extension(0x0e, octets(id)),
        extension(0x23, sequence(der(0x80, issuerId ?? id))),
        ...(authority
          ? []
          : [
              extension(0x11, sequence(...names.map((name) => der(0x82, utf8.encode(name))))),
              extension(0x25, sequence(der(6, [0x2b, 6, 1, 5, 5, 7, 3, 1]))),
            ]),
      ),
    ),
  );
  return { bytes: sequence(body, ecdsaWithSha256, bits(await sign(issuerKey, body))), id };
}

/** A certificate authority for one guest: its certificate, and those it gives host names. */
export async function guestAuthority() {
  const issuer = "Corduroy workbench (this tab)";
  const keys = await subtle.generateKey(ecdsa, false, ["sign", "verify"]);
  const root = await certificate({
    subject: issuer,
    issuer,
    publicKey: keys.publicKey,
    issuerKey: keys.privateKey,
  });
  const text = btoa(String.fromCharCode(...root.bytes)).replace(/.{64}(?=.)/g, "$&\n");
  const made = new Map();
  const make = async (name) => {
    const own = await subtle.generateKey(ecdsa, false, ["sign", "verify"]);
    const { bytes } = await certificate({
      subject: name.slice(0, 64),
      names: [name],
      publicKey: own.publicKey,
      issuer,
      issuerId: root.id,
      issuerKey: keys.privateKey,
    });
    return { bytes, key: own.privateKey };
  };
  return {
    pem: `-----BEGIN CERTIFICATE-----\n${text}\n-----END CERTIFICATE-----\n`,
    certify(name) {
      if (!made.has(name)) made.set(name, make(name));
      return made.get(name);
    },
  };
}

// -- The handshake --

const u16 = (value) => Uint8Array.of(value >> 8, value & 255);
const u24 = (value) => Uint8Array.of(value >> 16, (value >> 8) & 255, value & 255);
const sized8 = (bytes) => join(Uint8Array.of(bytes.length), bytes);
const sized16 = (bytes) => join(u16(bytes.length), bytes);
const handshake = (type, body) => join(Uint8Array.of(type), u24(body.length), body);
const record = (type, body) => join(Uint8Array.of(type, 3, 3), u16(body.length), body);

async function hmac(key, bytes) {
  const made = await subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return new Uint8Array(await subtle.sign("HMAC", made, bytes));
}

/** HKDF-Expand-Label. Nothing here needs more than one block of it. */
async function expand(secret, label, context, length) {
  const info = join(u16(length), sized8(utf8.encode("tls13 " + label)), sized8(context));
  return (await hmac(secret, join(info, Uint8Array.of(1)))).subarray(0, length);
}

/** One direction's encryption. */
async function cipher(secret) {
  const usage = ["encrypt", "decrypt"];
  const raw = await expand(secret, "key", none, 16);
  const key = await subtle.importKey("raw", raw, "AES-GCM", false, usage);
  const iv = await expand(secret, "iv", none, 12);
  let count = 0;
  const parameters = (additionalData) => {
    const nonce = iv.slice();
    new DataView(nonce.buffer).setUint32(8, new DataView(nonce.buffer).getUint32(8) ^ count++);
    return { name: "AES-GCM", iv: nonce, additionalData };
  };
  return {
    secret,
    async seal(type, body) {
      const inner = join(body, Uint8Array.of(type));
      const header = join(Uint8Array.of(23, 3, 3), u16(inner.length + 16));
      return join(header, new Uint8Array(await subtle.encrypt(parameters(header), key, inner)));
    },
    async open(header, body) {
      const inner = new Uint8Array(await subtle.decrypt(parameters(header), key, body));
      let end = inner.length - 1;
      while (end >= 0 && inner[end] === 0) end--;
      if (end < 0) throw alert(10, "a record with no type");
      return { type: inner[end], body: inner.subarray(0, end) };
    },
  };
}

const alert = (code, why) => Object.assign(new Error("TLS: " + why), { code });

/** Reads what a message holds, field by field. */
class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.at = 0;
  }
  get left() {
    return this.bytes.length - this.at;
  }
  take(length) {
    if (length > this.left) throw alert(50, "a message that is cut short");
    return this.bytes.subarray(this.at, (this.at += length));
  }
  number(size) {
    return this.take(size).reduce((sum, byte) => sum * 256 + byte, 0);
  }
  sized(size) {
    return new Reader(this.take(this.number(size)));
  }
}

function readClientHello(body) {
  const hello = new Reader(body);
  hello.take(34);
  const session = hello.sized(1).bytes;
  const list = (reader, size = 2) => {
    const all = [];
    while (reader.left) all.push(reader.number(size));
    return all;
  };
  const suites = list(hello.sized(2));
  hello.sized(1);
  const found = { session, suites, versions: [], shares: new Map(), signatures: [] };
  const extensions = hello.left ? hello.sized(2) : hello;
  while (extensions.left) {
    const type = extensions.number(2);
    const value = extensions.sized(2);
    if (type === 0 && value.left) {
      const names = value.sized(2);
      while (names.left) {
        const kind = names.number(1);
        const name = names.sized(2).bytes;
        if (kind === 0) found.name = new TextDecoder().decode(name).toLowerCase();
      }
    } else if (type === 13) found.signatures = list(value.sized(2));
    else if (type === 16) found.protocols = new TextDecoder().decode(value.sized(2).bytes);
    else if (type === 43) found.versions = list(value.sized(1));
    else if (type === 51) {
      const shares = value.sized(2);
      while (shares.left) {
        const group = shares.number(2);
        found.shares.set(group, shares.sized(2).bytes);
      }
    }
  }
  return found;
}

// The key exchanges on offer: every client in use sends a share for one of them.
const groups = [
  [29, { name: "X25519" }],
  [23, { name: "ECDH", namedCurve: "P-256" }],
];

async function agree(shares) {
  for (const [group, algorithm] of groups) {
    const theirs = shares.get(group);
    if (!theirs) continue;
    const own = await subtle.generateKey(algorithm, false, ["deriveBits"]);
    const key = await subtle.importKey("raw", theirs, algorithm, false, []);
    const shared = await subtle.deriveBits(
      { name: algorithm.name, public: key },
      own.privateKey,
      256,
    );
    const share = new Uint8Array(await subtle.exportKey("raw", own.publicKey));
    return { group, share, shared: new Uint8Array(shared) };
  }
  throw alert(40, "no key exchange in common");
}

/**
 * The server's end of one connection. `receive(bytes)` takes what the client sent and
 * `write(bytes)` answers it; `send(bytes)` is given what goes back, `onData(bytes)` what the
 * client said, and `onEnd(error)` that it is over. `certify(name)` gives a host name's
 * certificate, and is where a name may be refused.
 */
export class TlsServer {
  state = "hello";
  waiting = none;
  messages = none;
  // Everything is done in the order it came, though the cryptography answers later.
  turn = Promise.resolve();

  constructor({ certify, send, onData, onEnd }) {
    Object.assign(this, { certify, send, onData, onEnd });
  }

  next(act) {
    this.turn = this.turn.then(async () => {
      if (this.state === "closed") return;
      try {
        await act();
      } catch (error) {
        this.fail(error);
      }
    });
    return this.turn;
  }

  receive(bytes) {
    return this.next(async () => {
      this.waiting = join(this.waiting, bytes);
      while (this.waiting.length >= 5 && this.state !== "closed") {
        const length = this.waiting[3] * 256 + this.waiting[4];
        if (length > 16640) throw alert(22, "a record that is too long");
        if (this.waiting.length < 5 + length) return;
        const header = this.waiting.subarray(0, 5);
        const body = this.waiting.subarray(5, 5 + length);
        this.waiting = this.waiting.subarray(5 + length);
        await this.record(header, body);
      }
    });
  }

  write(bytes) {
    return this.next(async () => {
      for (let at = 0; at < bytes.length; at += 16384)
        this.send(await this.out.seal(23, bytes.subarray(at, at + 16384)));
    });
  }

  /** Say that nothing more is coming. */
  end() {
    return this.next(async () => {
      if (this.out) this.send(await this.out.seal(21, Uint8Array.of(1, 0)));
      this.state = "closed";
      this.onEnd(null);
    });
  }

  async fail(error) {
    this.state = "closed";
    const told = Uint8Array.of(2, error.code ?? 80);
    try {
      this.send(this.out ? await this.out.seal(21, told) : record(21, told));
    } finally {
      this.onEnd(error);
    }
  }

  async record(header, sealed) {
    let type = header[0];
    let body = sealed;
    if (type === 20) return;
    if (type === 23) {
      if (!this.in) throw alert(10, "data before the handshake");
      const opened = await this.in.open(header, sealed).catch((error) => {
        throw error.code ? error : alert(20, "a record that does not open");
      });
      ({ type, body } = opened);
    } else if (this.in && type !== 21) throw alert(10, "a record in the clear");
    if (type === 21) {
      this.state = "closed";
      const why = body[1] === 0 ? null : new Error("TLS: the client ended it, alert " + body[1]);
      return this.onEnd(why);
    }
    if (type === 23) {
      if (this.state !== "open") throw alert(10, "data before the handshake is done");
      if (body.length) this.onData(body);
      return undefined;
    }
    if (type !== 22) throw alert(10, "a record of an unknown type");
    this.messages = join(this.messages, body);
    while (this.messages.length >= 4) {
      const length = 4 + this.messages[1] * 65536 + this.messages[2] * 256 + this.messages[3];
      if (length > 65536) throw alert(50, "a message that is too long");
      if (this.messages.length < length) return undefined;
      const message = this.messages.slice(0, length);
      this.messages = this.messages.slice(length);
      await this.message(message);
    }
    return undefined;
  }

  async message(message) {
    const [type] = message;
    if (this.state === "hello" && type === 1) return this.hello(message);
    if (this.state === "finish" && type === 20) return this.finish(message);
    if (this.state === "open" && type === 24) return this.renew(message);
    throw alert(10, "a message out of its place");
  }

  async hello(message) {
    const asked = readClientHello(message.subarray(4));
    if (!asked.versions.includes(0x0304)) throw alert(70, "only version 1.3 is spoken here");
    if (!asked.suites.includes(0x1301) || !asked.signatures.includes(0x0403))
      throw alert(40, "no cipher in common");
    if (!asked.name) throw alert(112, "the client names no host");
    const { bytes, key } = await this.certify(asked.name).catch(() => {
      throw alert(112, "a host name that is not served");
    });
    const { group, share, shared } = await agree(asked.shares);
    this.name = asked.name;

    const hello = handshake(
      2,
      join(
        u16(0x0303),
        crypto.getRandomValues(new Uint8Array(32)),
        sized8(asked.session),
        u16(0x1301),
        Uint8Array.of(0),
        sized16(
          join(u16(43), sized16(u16(0x0304)), u16(51), sized16(join(u16(group), sized16(share)))),
        ),
      ),
    );
    let said = join(message, hello);
    const zeros = new Uint8Array(32);
    const empty = await hash(none);
    const early = await hmac(zeros, zeros);
    const secret = await hmac(await expand(early, "derived", empty, 32), shared);
    const heard = await hash(said);
    const theirs = await expand(secret, "c hs traffic", heard, 32);
    const ours = await expand(secret, "s hs traffic", heard, 32);
    this.in = await cipher(theirs);
    this.out = await cipher(ours);

    const flight = [];
    const say = (type, body) => {
      const made = handshake(type, body);
      flight.push(made);
      said = join(said, made);
    };
    const http = asked.protocols?.includes("http/1.1");
    const protocol = http ? join(u16(16), sized16(sized16(sized8(utf8.encode("http/1.1"))))) : none;
    say(8, sized16(protocol));
    const entry = join(u24(bytes.length), bytes, u16(0));
    say(11, join(Uint8Array.of(0), u24(entry.length), entry));
    const proof = join(
      new Uint8Array(64).fill(32),
      utf8.encode("TLS 1.3, server CertificateVerify\0"),
      await hash(said),
    );
    say(15, join(u16(0x0403), sized16(await sign(key, proof))));
    say(20, await hmac(await expand(ours, "finished", none, 32), await hash(said)));
    this.send(
      join(
        record(22, hello),
        // Said for the sake of what is between, as every server does.
        record(20, Uint8Array.of(1)),
        await this.out.seal(22, join(...flight)),
      ),
    );

    const done = await hash(said);
    this.expected = await hmac(await expand(theirs, "finished", none, 32), done);
    const master = await hmac(await expand(secret, "derived", empty, 32), zeros);
    this.theirs = await expand(master, "c ap traffic", done, 32);
    this.out = await cipher(await expand(master, "s ap traffic", done, 32));
    this.state = "finish";
  }

  async finish(message) {
    const proof = message.subarray(4);
    if (proof.length !== 32 || proof.some((byte, at) => byte !== this.expected[at]))
      throw alert(51, "a handshake that was changed on the way");
    this.in = await cipher(this.theirs);
    this.state = "open";
  }

  /** The client uses new keys from here, and may ask the same of us. */
  async renew(message) {
    this.in = await cipher(await expand(this.in.secret, "traffic upd", none, 32));
    if (message[4] !== 1) return;
    this.send(await this.out.seal(22, handshake(24, Uint8Array.of(0))));
    this.out = await cipher(await expand(this.out.secret, "traffic upd", none, 32));
  }
}
