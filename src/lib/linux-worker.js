// A Linux of the session's own, in a worker so that a busy guest never holds up the page:
// unkernel's kernel under Alpine's user space (public/linux/, from scripts/linux.mjs).
//
// Nothing of the computer is in reach. The guest has its own files, in memory, and no network
// but this: plain HTTP to the package archives below, answered here with the browser's fetch,
// reading only, and the hosts of the secrets the person lets the shell use (guest-gateway.js).
// Everything else has no address.
import { guestGateway } from "./guest-gateway.js";

const alpineMirrors = [
  // Of Alpine's mirrors, those that let a web page read them. apk checks what it gets against
  // Alpine's own keys, so a mirror is not trusted with anything.
  "https://mirror.tux.si/alpine",
  "https://mirror.xtom.com.hk/alpine",
  "https://mirrors.sdu.edu.cn/alpine",
];

/** `url`, from the browser's cache where a package was fetched before: one never changes. */
async function fetched(url, lasting) {
  const cache = lasting
    ? await globalThis.caches?.open("corduroy-packages").catch(() => null)
    : null;
  const kept = await cache?.match(url);
  if (kept) return kept;
  const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
  if (cache && response.ok) await cache.put(url, response.clone()).catch(() => {});
  return response;
}

const answer = (response, body = response.body) =>
  new Response(body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/octet-stream" },
  });

async function alpine({ pathname }) {
  let failure;
  for (const mirror of alpineMirrors) {
    try {
      const url = mirror + pathname.replace(/^\/alpine/, "");
      const response = await fetched(url, pathname.endsWith(".apk"));
      if (response.ok) return answer(response);
      failure = answer(response);
    } catch {
      // The next mirror may be reachable.
    }
  }
  return failure ?? new Response("No Alpine mirror could be reached.\n", { status: 502 });
}

async function pypi({ pathname }) {
  // The index names each file at https://files.pythonhosted.org, which the guest cannot reach;
  // over plain HTTP the request comes here.
  const response = await fetched("https://pypi.org" + pathname);
  const page = await response.text();
  return answer(
    response,
    page.replaceAll("https://files.pythonhosted.org/", "http://files.pythonhosted.org/"),
  );
}

const straight = (host, lasting) => async (url) =>
  answer(await fetched("https://" + host + url.pathname + url.search, lasting(url.pathname)));

const archives = {
  "dl-cdn.alpinelinux.org": alpine,
  "pypi.org": pypi,
  "files.pythonhosted.org": straight("files.pythonhosted.org", () => true),
  "registry.npmjs.org": straight("registry.npmjs.org", (path) => path.endsWith(".tgz")),
};

const readOnly = (handler) => async (request) => {
  if (!["GET", "HEAD"].includes(request.method))
    return new Response("This network only reads packages.\n", { status: 405 });
  try {
    return await handler(new URL(request.url));
  } catch (error) {
    return new Response("Could not fetch it: " + error.message + "\n", { status: 502 });
  }
};

// Point the package managers at the archives over plain HTTP, and take away the image's
// stand-ins for tools it would download from elsewhere: a command that is not installed says so.
const setup = `
v=$(cut -d. -f1,2 /etc/alpine-release)
printf 'http://dl-cdn.alpinelinux.org/alpine/v%s/%s\\n' "$v" main "$v" community >/etc/apk/repositories
cat >/etc/pip.conf <<'END'
[global]
index-url = http://pypi.org/simple
trusted-host = pypi.org
  files.pythonhosted.org
break-system-packages = true
disable-pip-version-check = true
END
printf 'registry=http://registry.npmjs.org/\\naudit=false\\nfund=false\\nupdate-notifier=false\\n' |
  tee /root/.npmrc >/home/user/.npmrc
mkdir -p /usr/local/share/ca-certificates
printf '%s' "$1" | tee /usr/local/share/ca-certificates/corduroy.crt >>/etc/ssl/certs/ca-certificates.crt
cd /usr/lib/kw/bin && rm -f node npm npx bun bunx uv uvx claude opencode fx
mkdir -p /workspace && chown user: /workspace
uname -sr; cat /etc/alpine-release
`;

// Programs with a list of authorities of their own are pointed to the guest's.
const trust = {
  NODE_EXTRA_CA_CERTS: "/usr/local/share/ca-certificates/corduroy.crt",
  REQUESTS_CA_BUNDLE: "/etc/ssl/certs/ca-certificates.crt",
  SSL_CERT_FILE: "/etc/ssl/certs/ca-certificates.crt",
};

let vm;
const running = new Map();

let masked = [];
const asked = new Map();
/** Ask the page for a secret's value for a request to `url`. It is held for that request only. */
function reveal(name, url) {
  const ref = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    asked.set(ref, { resolve, reject });
    postMessage({ type: "reveal", ref, name, url });
  });
}
function revealed({ ref, value, error }) {
  const { resolve, reject } = asked.get(ref);
  asked.delete(ref);
  if (error === undefined) resolve(value);
  else reject(new Error(error));
}

async function boot({ base, packages, network }) {
  const { createKernel, fetchRoutes } = await import(/* @vite-ignore */ base + "web.mjs");
  const routes = Object.fromEntries(
    Object.entries(network ? archives : {}).map(([host, handler]) => [host, readOnly(handler)]),
  );
  const gateway = await guestGateway({
    masked: () => masked,
    reveal,
    refused: (why) => postMessage({ type: "refused", why }),
  });
  postMessage({ type: "progress", text: "Starting Linux…" });
  vm = await createKernel({
    distro: base + "alpine.erofs",
    net: fetchRoutes(gateway.backend, routes),
  });
  vm.exited.then(({ reason }) => postMessage({ type: "exited", reason: String(reason ?? "") }));
  const root = (script, args = []) =>
    vm.exec("sh", ["-c", script, "sh", ...args], { user: "root" });
  const [system, alpineRelease] = (await root(setup, [gateway.pem])).stdout.trim().split("\n");
  let missing = "";
  if (network && packages.length) {
    postMessage({ type: "progress", text: "Installing " + packages.join(", ") + "…" });
    const added = await root('apk add --no-progress "$@" 2>&1', packages);
    if (added.exitCode !== 0) missing = added.stdout.trim().split("\n").slice(-4).join("\n");
  }
  const bash = (await root("command -v bash")).exitCode === 0;
  return { system: system + " · Alpine " + alpineRelease, shell: bash ? "bash" : "sh", missing };
}

/**
 * Run a program. One with a `limit`, in seconds, is ended by it or by a stop together with
 * all it started, and what it wrote until then is still its output.
 */
async function run(id, { file, args, cwd, input, user, limit, binary, env }) {
  const options = {
    cwd,
    env: { ...trust, ...env },
    input,
    user,
    encoding: binary ? "buffer" : "utf8",
    maxBuffer: 8 * 1024 * 1024,
  };
  if (!limit) return result(await vm.exec(file, args, options));
  // Each program the guest is asked to run leads a session of its own. It says its number
  // first, so that all of the session can be ended at once.
  const pid = "/tmp/.run-" + id;
  let ended = "";
  const end = (why) => {
    ended ||= why;
    const kill = 'read p <"$1" && kill -KILL -- "-$p"';
    vm.exec("sh", ["-c", kill, "sh", pid], { user: "root" }).catch(() => {});
  };
  running.set(id, end);
  const timer = setTimeout(end, limit * 1000, "limit");
  const lead = 'echo $$ >"$1"; shift; exec "$@"';
  try {
    const leading = ["-c", lead, "sh", pid, file, ...args];
    return { ...result(await vm.exec("sh", leading, options)), ended };
  } finally {
    clearTimeout(timer);
    running.delete(id);
    vm.exec("rm", ["-f", pid], { user: "root" }).catch(() => {});
  }
}

const result = ({ stdout, stderr, exitCode, signal }) => ({
  stdout,
  stderr,
  exitCode: exitCode ?? 128 + signal,
});

globalThis.onmessage = async ({ data: { id, type, ...message } }) => {
  if (type === "end") return running.get(message.of)?.("stop");
  if (type === "revealed") return revealed(message);
  if (message.masked) masked = message.masked;
  if (type === "mask") return undefined;
  try {
    const value = await (type === "boot" ? boot(message) : run(id, message));
    postMessage({ id, value });
  } catch (error) {
    postMessage({ id, error: error?.message ?? String(error) });
  }
};
