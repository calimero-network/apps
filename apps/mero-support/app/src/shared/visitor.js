// A website visitor's identity: an Ed25519 key of its own (kept in this origin's storage), and
// the credential a node checks on every request through a public link:
//   Authorization: Bearer vis1.<token>.<key>.<at>.<signature>
// where the key signs "calimero.visitor.v1\0" || link || 0 || key || 0 || at, and `link` is the
// token's public key (Ed25519 with seed SHA-256("calimero.public-link.v1\0" || token)).

const hexOf = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const PKCS8_ED25519 = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage blocked: a key for this page only */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* storage blocked: nothing was kept */ } },
};
const SEED = "mero.visitor.seed";

async function edKey(seed) {
  const key = await crypto.subtle.importKey("pkcs8", new Uint8Array([...PKCS8_ED25519, ...seed]), { name: "Ed25519" }, true, ["sign"]);
  const { x } = await crypto.subtle.exportKey("jwk", key);
  return { key, pub: hexOf(unb64u(x)) };
}

let mine = null;
let memorySeed = null;

/** The seed of this browser's visitor key (64 hex), made on first use. */
export function visitorSeed() {
  let seed = store.get(SEED) || memorySeed;
  if (!seed) {
    seed = hexOf(crypto.getRandomValues(new Uint8Array(32)));
    memorySeed = seed;
    store.set(SEED, seed);
  }
  return seed;
}

/**
 * Forgets this browser's visitor key, and with it its conversations: the next visitor here gets
 * a key of their own. The page goes on with the old one until it loads again.
 */
export function forgetVisitor() {
  memorySeed = null;
  store.del(SEED);
}

/** Calls `on` when another tab forgot or replaced the visitor key this page uses. */
export function onVisitorChanged(on) {
  addEventListener("storage", (e) => { if (e.key === SEED && e.oldValue && e.newValue !== e.oldValue) on(); });
}

export async function visitorKey() {
  if (!mine) mine = await edKey(Uint8Array.from(visitorSeed().match(/../g), (h) => parseInt(h, 16)));
  return mine;
}

const linkKeys = new Map();
export async function visitorCredential(token) {
  const me = await visitorKey();
  if (!linkKeys.has(token)) {
    const seed = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`calimero.public-link.v1\0${token}`)));
    linkKeys.set(token, (await edKey(seed)).pub);
  }
  const at = Math.floor(Date.now() / 1000);
  const msg = new TextEncoder().encode(`calimero.visitor.v1\0${linkKeys.get(token)}\0${me.pub}\0${at}`);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, me.key, msg));
  return `vis1.${token}.${me.pub}.${at}.${hexOf(sig)}`;
}

export class ApiError extends Error {
  constructor(status, body) {
    const code = body?.details?.code || body?.error || String(status);
    const f = body?.details?.fields;
    super(code === "Invalid" && f ? `${f.field} ${f.message}` : (code === "TooLarge" || code === "LimitReached") && f?.message ? f.message : code);
    this.status = status;
    this.code = code;
  }
}

/** A desk's routes as a visitor: `call` and `view` of its public methods. */
export function visitorClient(server, desk, token) {
  const post = async (route, method, args) => {
    const r = await fetch(`${server}/apps/${encodeURIComponent(desk)}/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await visitorCredential(token)}` },
      body: JSON.stringify({ method, args }),
    });
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new ApiError(r.status, body);
    return body.result;
  };
  return { call: (m, a = {}) => post("intents", m, a), view: (m, a = {}) => post("views", m, a) };
}
