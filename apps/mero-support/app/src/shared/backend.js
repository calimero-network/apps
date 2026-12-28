// How the widget and the console reach the desk. The build decides, never the page that embeds
// the widget:
//
// * the devserver (`VITE_SUPPORT_BACKEND=devserver`): plain HTTP to the devserver on this
//   origin; agents are development accounts, visitors sign `vis1` credentials themselves
//   (visitor.js). For working on the desk without a cluster (the README, "Without a cluster").
// * a cluster (the default): mero-js through @calimero-apps/connect, as every app here: a local
//   cluster under `vite` (`pnpm dev:local mero-support`), Calimero Cloud in a production build,
//   the serving cluster on a page the node serves. The client attests the node and seals every
//   request; agents sign in with a passkey (or sign up with an organization invite), visitors use
//   `useVisitor` with a seed kept in this origin's storage.

import { browserPasskey, passkeyConfirm, sseFrames } from "@calimero-network/mero-js";
import { PACKAGE, connect, connectVisitor } from "./session";
import { visitorCredential, ApiError } from "./visitor.js";
import { b64ToBytes, b64url, fileToB64, fromHex, presenceHex, presenceValue, toHex } from "./util";
import { VISITOR_BODY_BYTES, follow, linkBodiesRefused } from "./live";

export { b64ToBytes, fileToB64, presenceValue };

const store = {
  get(k, s = localStorage) { try { return s.getItem(k); } catch { return null; } },
  set(k, v, s = localStorage) { try { s.setItem(k, v); } catch { /* storage blocked */ } },
  del(k, s = localStorage) { try { s.removeItem(k); } catch { /* storage blocked */ } },
};
// Presence `seq` must grow with every new state, across reloads too: the clock, then +1.
let presenceSeq = 0;
const nextSeq = () => (presenceSeq = Math.max(presenceSeq + 1, Date.now()));

const DEVSERVER = import.meta.env.VITE_SUPPORT_BACKEND === "devserver";

/** A mero-js error as the UI shows it: the app's error code, or `field message` for Invalid. */
function messageOf(e) {
  // A passkey prompt's own failure (DOMException: NotAllowedError, SecurityError, ...).
  if (typeof DOMException !== "undefined" && e instanceof DOMException) return `${e.name}: ${e.message}`;
  const code = e?.appCode || e?.details?.code || e?.code;
  const f = e?.fields || e?.details?.fields;
  if (code === "Invalid" && f?.field) return `${f.field} ${f.message}`;
  if (code === "TooLarge" && f?.message) return f.message;
  return code && code !== "APP_ERROR" ? code : e?.message || String(e);
}
async function wrap(p) {
  try { return await p; } catch (e) { const err = new Error(messageOf(e)); err.code = e?.appCode || e?.code; err.status = e?.status; throw err; }
}

// The cluster this build talks to (see the top), a client for it with the node shield, and the
// agent's stored session (session.ts).
async function meroClient() {
  return connect();
}

// ---------------------------------------------------------------- visitors (the widget)

/** One frame of the node's event stream as `{ name, data }`, whatever the frame's shape. */
function eventOf(ev) {
  const d = ev?.data && typeof ev.data === "object" ? ev.data : {};
  return { name: d.event || d.name || ev?.kind, data: d.data ?? d.payload ?? d };
}

/**
 * The desk as a visitor through public link `token`: call, view, file downloads, and what core
 * 1.0.3 adds for visitors (live.ts): `body` (a call with a byte body), `events` (the events the
 * desk addresses to this visitor) and `presence`. Where the node refuses those (`409
 * FEATURE_NOT_ACTIVE` below cluster version 1.0.3, as the devserver does with
 * `--no-visitor-features`, or `403 VISITOR_ONLY` for a release without the opt-in) the widget
 * falls back.
 */
export async function visitorBackend(desk, token) {
  if (DEVSERVER) {
    const post = async (route, method, args) => {
      const r = await fetch(`${location.origin}/apps/${encodeURIComponent(desk)}/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await visitorCredential(token)}` },
        body: JSON.stringify({ method, args }),
      });
      const body = await r.json().catch(() => null);
      if (!r.ok) throw new ApiError(r.status, body);
      return body.result;
    };
    return {
      mode: "devserver",
      call: (m, a = {}) => post("intents", m, a),
      view: (m, a = {}) => post("views", m, a),
      /** A view that answers with a stream (an attachment), as a Blob of type `mime`. */
      async file(method, args, mime) {
        const r = await fetch(`${location.origin}/apps/${encodeURIComponent(desk)}/views`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${await visitorCredential(token)}` },
          body: JSON.stringify({ method, args }),
        });
        if (!r.ok) throw new ApiError(r.status, await r.json().catch(() => null));
        return new Blob([await r.arrayBuffer()], { type: mime });
      },
      /** A call with `file` as its byte body (`uploadBody`); answers its result. */
      async body(method, args, file) {
        const r = await fetch(`${location.origin}/apps/${encodeURIComponent(desk)}/methods/${method}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${await visitorCredential(token)}`, "Content-Type": file.type || "application/octet-stream", "x-calimero-args": b64url(JSON.stringify(args)) },
          body: file,
        });
        const out = await r.json().catch(() => null);
        if (!r.ok) throw new ApiError(r.status, out);
        return out.result;
      },
      // The devserver serves a visitor's events and presence as a node of cluster version 1.0.3
      // does (or refuses them `409`, with `--no-visitor-features`).
      events: (onFrame, onMode) => follow({ open: () => devStream(desk, token, "events"), onFrame: (ev) => onFrame(eventOf(ev)), onMode }),
      presence: {
        publish: async (state) => {
          const r = await fetch(`${location.origin}/apps/${encodeURIComponent(desk)}/presence`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${await visitorCredential(token)}` },
            body: JSON.stringify({ seq: nextSeq(), state: presenceHex(state) }),
          });
          if (!r.ok) throw new ApiError(r.status, await r.json().catch(() => null));
        },
        follow: (onFrame, onMode) => follow({ open: () => devStream(desk, token, "presence/stream"), onFrame: (ev) => onFrame(ev.kind, ev.data), onMode }),
      },
    };
  }
  const client = await connectVisitor();
  let seed = store.get("mero.visitor.seed");
  if (!seed) { seed = toHex(crypto.getRandomValues(new Uint8Array(32))); store.set("mero.visitor.seed", seed); }
  await client.useVisitor({ link: token, seed: fromHex(seed) });
  // A server-sent stream of the instance as this visitor: resolves once the node accepted it.
  // mero-js's own `events` resolves only with the first frame, too late to know it is open.
  const stream = async (route, signal) => {
    const res = await client.transport.request("GET", `apps/${encodeURIComponent(desk)}/${route}`, { signal });
    if (!res.body) throw new Error("the stream has no body");
    return sseFrames(res.body);
  };
  return {
    mode: "cluster",
    call: (method, args = {}) => wrap(client.apps.call({ app: desk, method, args }).then((r) => r.result)),
    view: (method, args = {}) => wrap(client.apps.view({ app: desk, method, args }).then((r) => r.result)),
    // A visitor gets file bytes only while the desk's owner has bytes egress on (else 404).
    file: (method, args, mime) => wrap(streamed(client, desk, method, args, mime)),
    // A visitor's byte body: the method takes visitors' bodies, the release declares
    // `visitors.bodies` and the link's owner set `maxBodyBytes` (cluster version 1.0.3).
    body: (method, args, file) => wrap(client.callWithBody(desk, method, args, file).then((r) => r.result ?? r)),
    // The events the desk addresses to this visitor's key (`visitors.events`).
    events: (onFrame, onMode) => follow({ open: (signal) => stream("events", signal), onFrame: (ev) => onFrame(eventOf(ev)), onMode }),
    // Presence (`visitors.presence`): this visitor's entry, which agents see, and the agents'
    // entries addressed to it.
    presence: {
      publish: (state) => wrap(client.apps.presencePublish({ app: desk, seq: nextSeq(), state: presenceHex(state) })),
      follow: (onFrame, onMode) => follow({ open: (signal) => stream("presence/stream", signal), onFrame: (ev) => onFrame(ev.kind, ev.data), onMode }),
    },
  };
}

/** A devserver stream as a visitor, once the devserver accepted it; rejects with its refusal. */
async function devStream(desk, token, route) {
  const r = await fetch(`${location.origin}/apps/${encodeURIComponent(desk)}/${route}`, {
    headers: { Authorization: `Bearer ${await visitorCredential(token)}` },
  });
  if (!r.ok || !r.body) throw new ApiError(r.status, await r.json().catch(() => null));
  return sseFrames(r.body);
}

async function streamed(client, app, method, args, mime) {
  const parts = [];
  for await (const chunk of client.viewStream(app, method, args)) parts.push(chunk);
  return new Blob(parts, { type: mime });
}

// ---------------------------------------------------------------- agents (the console)

/**
 * The console's backend. Devserver: `desks()`/`accounts()` and `use(desk, account)`. Cluster:
 * `restore()`, `signIn()`, `signUp(name, invite)`, `signOut()`, `desks()` (the instances this
 * session reaches) and `use(desk)`.
 */
export async function agentBackend() {
  return DEVSERVER ? devAgent() : clusterAgent();
}

/** A devserver refusal as the console's errors carry it: its message, `status` and `code`. */
async function devRefusal(r) {
  const out = await r.json().catch(() => null);
  return Object.assign(new Error(out?.message || out?.error || String(r.status)), { status: r.status, code: out?.error });
}

function devAgent() {
  let desk = "", account = "";
  const api = async (route, method, args) => {
    const r = await fetch(`/apps/${encodeURIComponent(desk)}/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${account}` },
      body: JSON.stringify({ method, args }),
    });
    const body = await r.json().catch(() => null);
    if (!r.ok) {
      const f = body?.details?.fields;
      throw new Error(f?.field ? `${f.field} ${f.message}` : f?.message || body?.details?.code || body?.error || r.status);
    }
    return body.result;
  };
  return {
    mode: "devserver",
    get me() { return account; },
    get desk() { return desk; },
    async desks() { return (await fetch("/dev/desks").then((r) => r.json())).desks; },
    async accounts() { return (await fetch("/dev/accounts").then((r) => r.json())).accounts; },
    use(d, a) { desk = d; if (a) account = a; },
    view: (m, a = {}) => api("views", m, a),
    call: (m, a = {}) => api("intents", m, a),
    /** Uploads a file as the byte body of `uploadFile`; answers its id, which `reply` names. */
    async upload(file) {
      const mime = file.type || "application/octet-stream";
      const r = await fetch(`/apps/${encodeURIComponent(desk)}/methods/uploadFile`, {
        method: "POST",
        headers: { Authorization: `Bearer ${account}`, "Content-Type": mime, "x-calimero-args": b64url(JSON.stringify({ name: file.name, mime })) },
        body: file,
      });
      const out = await r.json();
      if (!r.ok) throw new Error(out.details?.fields?.message || out.details?.code || out.message || out.error || "upload refused");
      return out.result.blob;
    },
    async file(method, args, mime) {
      const r = await fetch(`/apps/${encodeURIComponent(desk)}/views`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${account}` }, body: JSON.stringify({ method, args }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || r.status);
      return new Blob([await r.arrayBuffer()], { type: mime });
    },
    /** Whether visitors may download files: the devserver models it as always on (--no-bytes-egress). */
    async egress() { return { declared: true, on: true, canChange: false, devserver: true }; },
    /** Names from the organization's member metadata; development accounts are names already. */
    async orgNames() { return {}; },
    async setOrgName() {},
    presence: {
      /**
       * Publishes this device's state (any JSON, or null to leave); `again` re-sends the last one
       * as a heartbeat. `to`: the visitor keys it is addressed to, as on a node of cluster
       * version 1.0.3 (refused `409 FEATURE_NOT_ACTIVE` with `--no-visitor-features`, and the
       * console then publishes without it).
       */
      async publish(state, again = false, to = []) {
        if (!again) nextSeq();
        const r = await fetch(`/apps/${encodeURIComponent(desk)}/presence`, {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${account}` },
          body: JSON.stringify({ seq: presenceSeq, state: presenceHex(state), ...(to.length ? { to } : {}) }),
        });
        if (!r.ok) throw await devRefusal(r);
      },
      /** Follows who is present: `on(kind, data)` with "snapshot" (a list) or "presence" (one entry). */
      stream(on) {
        const es = new EventSource(`/apps/${encodeURIComponent(desk)}/presence/stream?as=${encodeURIComponent(account)}`);
        es.addEventListener("snapshot", (e) => on("snapshot", JSON.parse(e.data)));
        es.addEventListener("presence", (e) => on("presence", JSON.parse(e.data)));
        return () => es.close();
      },
    },
    /** Live events: `on(name, data)` for each; returns a stop function. */
    events(on, status) {
      const es = new EventSource(`/apps/${encodeURIComponent(desk)}/events?as=${encodeURIComponent(account)}`);
      es.onopen = () => status(true);
      es.onerror = () => status(false);
      for (const n of ["Started", "Message", "Updated", "Rated", "Typing", "Article"]) es.addEventListener(n, (e) => on(n, JSON.parse(e.data)));
      return () => es.close();
    },
    // As on a cluster (below): with `maxBodyBytes`, and without where the devserver stands in
    // for a cluster below 1.0.3 (`--no-visitor-features`).
    async createPublicLink() {
      const make = async (extra) => {
        const r = await fetch(`/apps/${encodeURIComponent(desk)}/public-links`, {
          method: "POST", headers: { Authorization: `Bearer ${account}`, "Content-Type": "application/json" },
          body: JSON.stringify({ label: "website", ratePerMinute: 120, ...extra }),
        });
        if (!r.ok) throw await devRefusal(r);
        return (await r.json()).token;
      };
      try {
        return await make({ maxBodyBytes: VISITOR_BODY_BYTES });
      } catch (e) {
        if (!linkBodiesRefused(e)) throw e;
        return make({});
      }
    },
    async publicLinks() {
      const r = await fetch(`/apps/${encodeURIComponent(desk)}/public-links`, { headers: { Authorization: `Bearer ${account}` } });
      if (!r.ok) throw await devRefusal(r);
      return (await r.json()).items || [];
    },
    async allowLinkUploads(link) {
      const r = await fetch(`/apps/${encodeURIComponent(desk)}/public-links/${encodeURIComponent(link)}`, {
        method: "POST", headers: { Authorization: `Bearer ${account}`, "Content-Type": "application/json" },
        body: JSON.stringify({ maxBodyBytes: VISITOR_BODY_BYTES }),
      });
      if (!r.ok) throw await devRefusal(r);
    },
    // As on a cluster (below); the devserver asks for no passkey, and refuses the list `409`
    // where it stands in for a cluster below 1.0.13 (`--no-embed-sites`).
    async embedSites() {
      const r = await fetch(`/apps/${encodeURIComponent(desk)}/embed-sites`, { headers: { Authorization: `Bearer ${account}` } });
      if (!r.ok) throw await devRefusal(r);
      return r.json();
    },
    async setEmbedSites(sites) {
      const r = await fetch(`/apps/${encodeURIComponent(desk)}/embed-sites`, {
        method: "PUT", headers: { Authorization: `Bearer ${account}`, "Content-Type": "application/json" },
        body: JSON.stringify({ sites }),
      });
      if (!r.ok) throw await devRefusal(r);
      return r.json();
    },
  };
}

async function clusterAgent() {
  const { client, sessions, restored } = await meroClient();
  return clusterAgentOf(client, { restored, sync: () => sessions.sync(client), clear: () => sessions.clear() });
}

/**
 * The console's backend on a client the page already signed in (the React console: the shared
 * passkey session of `@calimero-apps/passkey` holds the client and its stored session). `me` is
 * the signed-in account; `sync` keeps the stored session current after each request (refresh
 * tokens are single-use). Answers the same object `agentBackend()` does on a cluster.
 */
export function agentBackendFor(client, { me: account = "", sync = () => {} } = {}) {
  const be = clusterAgentOf(client, { restored: true, sync, clear: () => {} });
  be.setMe(account);
  return be;
}

function clusterAgentOf(client, sessions) {
  const m = { browserPasskey, passkeyConfirm };
  const { restored } = sessions;
  let desk = "", me = "";
  const remember = (s) => { sessions.sync(); return s; };
  const synced = (p) => p.finally(() => { try { sessions.sync(); } catch { /* storage blocked */ } });
  const who = async () => {
    try { const r = await client.auth.me(); me = r.account || r.accountId || r.id || ""; } catch { me = client.session?.account || ""; }
    return me;
  };
  let orgId = null;
  const orgOf = async () => {
    if (!orgId) {
      const a = await wrap(client.apps.get({ app: desk }));
      orgId = a.org || a.orgId || null;
    }
    return orgId;
  };
  return {
    mode: "cluster",
    get me() { return me; },
    get desk() { return desk; },
    setMe(account) { me = account || me; },
    async restore() {
      if (!restored) return false;
      try { await who(); sessions.sync(); return true; } catch { sessions.clear(); return false; }
    },
    async signIn() { remember(await wrap(client.signIn(m.browserPasskey()))); return who(); },
    async signUp(name, invite) { remember(await wrap(client.signUp(m.browserPasskey(), name, invite ? { invite } : {}))); return who(); },
    async useApiKey(key) { client.useApiKey(key); sessions.clear(); return who(); },
    async signOut() { try { await client.signOut(); } catch { /* signed out here either way */ } sessions.clear(); },
    async desks() {
      // `items` since 1.0.0-rc.47 (`apps` before); only this package's instances are desks.
      const r = await wrap(client.apps.list());
      const list = r.items || r.apps || r;
      return list.filter((a) => !a.package || a.package === PACKAGE).map((a) => a.appId || a.id || a.app).filter(Boolean);
    },
    use(d) { if (d !== desk) orgId = null; desk = d; },
    view: (method, args = {}) => wrap(synced(client.apps.view({ app: desk, method, args })).then((r) => r.result)),
    call: (method, args = {}) => wrap(synced(client.apps.call({ app: desk, method, args })).then((r) => r.result)),
    async upload(file) {
      const mime = file.type || "application/octet-stream";
      const r = await wrap(client.callWithBody(desk, "uploadFile", { name: file.name, mime }, file));
      return (r.result ?? r).blob;
    },
    file: (method, args, mime) => wrap(streamed(client, desk, method, args, mime)),
    /** Bytes egress: whether visitors may download files (`on`), and whether this agent may switch it. */
    egress: () => wrap(client.apps.bytesEgressRead({ app: desk })),
    /** People's names as the organization keeps them: its member metadata `{ name }`, the
     * convention Mero Chat and Calimero Home use. Answers {account: name}. */
    async orgNames() {
      const org = await orgOf();
      if (!org) return {};
      const o = await wrap(client.orgs.get({ org }));
      const out = {};
      for (const [acc, md] of Object.entries(o.memberMetadata || {})) {
        if (md && typeof md.name === "string" && md.name.trim()) out[acc] = md.name.trim();
      }
      return out;
    },
    /** Sets the caller's own name there, keeping the rest of their metadata. */
    async setOrgName(name) {
      const org = await orgOf();
      if (!org || !me) return;
      const o = await wrap(client.orgs.get({ org }));
      const mine = (o.memberMetadata || {})[me];
      const metadata = { ...(mine && typeof mine === "object" ? mine : {}), name };
      await wrap(client.orgs.memberMetadata({ org, account: me, metadata }));
    },
    presence: {
      // `to`: the visitor keys the entry is addressed to (the customer an agent answers), who
      // then see it too; a node before cluster version 1.0.3 refuses it `409 FEATURE_NOT_ACTIVE`.
      async publish(state, again = false, to = []) {
        if (!again) nextSeq();
        const args = { app: desk, seq: presenceSeq, state: presenceHex(state), ...(to.length ? { to } : {}) };
        await wrap(client.apps.presencePublish(args));
      },
      stream(on) {
        const ctl = new AbortController();
        (async () => {
          for (;;) {
            try {
              for await (const ev of client.presenceStream(desk, ctl.signal)) on(ev.kind, ev.data);
            } catch (e) { if (ctl.signal.aborted) return; console.warn("presence:", e?.message || e); }
            if (ctl.signal.aborted) return;
            await new Promise((r) => setTimeout(r, 3000));
          }
        })();
        return () => ctl.abort();
      },
    },
    setEgress: (on) => wrap(client.apps.bytesEgressSet({ app: desk, on }, { confirm: m.passkeyConfirm(m.browserPasskey()) })),
    events(on, status) {
      const ctl = new AbortController();
      (async () => {
        let from;
        for (;;) {
          try {
            status(true);
            for await (const ev of client.events(desk, from, ctl.signal)) {
              from = Number(ev.id) + 1 || from;
              const d = ev.data && typeof ev.data === "object" ? ev.data : {};
              const name = d.event || d.name || ev.kind;
              on(name, d.data ?? d.payload ?? d);
            }
          } catch (e) { if (ctl.signal.aborted) return; console.warn("events:", e?.message || e); }
          status(false);
          await new Promise((r) => setTimeout(r, 2000));
          if (ctl.signal.aborted) return;
        }
      })();
      return () => ctl.abort();
    },
    // The node asks the instance's manager to confirm with their passkey (412 CONFIRM_REQUIRED).
    // A console served as the package's frontend holds a package-bound session, which may not
    // make public links at all (403): there, use meroctl or a console on the cluster's origin.
    //
    // The link takes visitors' byte bodies up to `VISITOR_BODY_BYTES` (`maxBodyBytes`, core
    // 1.0.3), so the widget sends a file in one request. A node before cluster version 1.0.3
    // refuses that (`409 FEATURE_NOT_ACTIVE`; rc.47 does not know the field, `400`), before any
    // passkey prompt; the link is then made without it, and the widget sends files in pieces.
    async createPublicLink() {
      // The widget polls every 2 s while open where it cannot follow events; leave room above that.
      const make = (extra) => wrap(client.apps.publicLinkCreate({ app: desk, label: "website", ratePerMinute: 120, ...extra }, { confirm: m.passkeyConfirm(m.browserPasskey()) }));
      try {
        return (await make({ maxBodyBytes: VISITOR_BODY_BYTES })).token;
      } catch (e) {
        if (!linkBodiesRefused(e)) throw e;
        return (await make({})).token;
      }
    },
    /** The desk's public links (`items`), for whoever may change its access; never their tokens. */
    async publicLinks() {
      const r = await wrap(client.apps.publicLinkList({ app: desk }));
      return r.items || [];
    },
    // A link made before `maxBodyBytes` (or without it) takes the widget's files as one body
    // from here on: `POST /apps/{app}/public-links/{link}` (`SetPublicLinkBodies`, cluster version 1.0.3,
    // https://calimero-network.github.io/core/protocol/blobs/#bodies-from-visitors). mero-js
    // rc.47 has no method for the route, so it goes through its transport, which answers the
    // node's `412 CONFIRM_REQUIRED` with the manager's passkey. Below cluster version 1.0.3 the
    // node refuses it `409 FEATURE_NOT_ACTIVE` before the prompt; rc.47 has no such route (`405`).
    async allowLinkUploads(link) {
      const path = `apps/${encodeURIComponent(desk)}/public-links/${encodeURIComponent(link)}`;
      await wrap(client.transport.json("POST", path, { body: { maxBodyBytes: VISITOR_BODY_BYTES }, passkey: m.browserPasskey() }));
    },
    // The websites that show the widget from the desk's package, and the organization's
    // `allowEmbedding`: `GET` and `PUT /apps/{app}/embed-sites` (cluster version 1.0.13,
    // https://calimero-network.github.io/core/build/guides/frontends/#pages-other-websites-may-frame).
    // mero-js rc.47 has no method for the route, so it goes through its transport, as
    // `allowLinkUploads` does; `PUT` is answered `412 CONFIRM_REQUIRED` and the transport steps
    // up with the manager's passkey. The node judges the list (`400 BAD_EMBED_SITE`,
    // `TOO_MANY_EMBED_SITES`) and its version (`409 FEATURE_NOT_ACTIVE`) before the prompt; a
    // node without the route answers `404` or `405`.
    embedSites: () => wrap(client.transport.json("GET", `apps/${encodeURIComponent(desk)}/embed-sites`)),
    setEmbedSites: (sites) =>
      wrap(client.transport.json("PUT", `apps/${encodeURIComponent(desk)}/embed-sites`, { body: { sites }, passkey: m.browserPasskey() })),
  };
}
