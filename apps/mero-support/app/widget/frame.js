// The messenger, inside the support origin's iframe. It talks to the desk as an anonymous
// visitor through the site's public link (shared/backend.js: the devserver, or a cluster through
// mero-js), and to the host page only through postMessage: "ready", "unread", "close" and
// "restart" out; "hello", "open", "closed", "identify" and "logout" in.
//
// The browser's visitor key is one person's. When the website says they signed out, or names
// another user than the key's (the desk answers `OtherUser`), the frame forgets the key, tells
// the loader ("restart") and loads again, so nothing of theirs stays on the page.
//
// Where it is served from decides whom it trusts (shared/embedSites.ts). On the desk's own route
// of the package's host, `/app/{desk}/widget/frame.html` (cluster version 1.0.13, the page the
// signed release marks), it answers only its own parent, only on a website the desk lists, which
// it reads from the node (`/app/{desk}/.well-known/calimero.json`'s `embedSites`), and posts to
// that origin alone; the loader's "hello" is the first message that names it. Anywhere else (the
// widget's own host, the fallback below 1.0.13) it trusts the website the loader names in `host`,
// as before:
// https://calimero-network.github.io/core/build/guides/frontends/#pages-other-websites-may-frame
//
// Live updates: where the cluster lets a visitor hear the events the desk addresses to it and
// take part in presence (cluster version 1.0.3), the widget follows its event stream instead of polling,
// says "typing" through presence and shows the agent's, and sends a large file as one byte body.
// Where the node refuses (an rc.47 cluster, or the devserver with `--no-visitor-features`), it
// polls, types through the desk's `typing` call and sends files in pieces, as before
// (src/shared/live.ts).

import { visitorBackend, fileToB64, presenceValue } from "../src/shared/backend.js";
import { forgetVisitor, onVisitorChanged } from "../src/shared/visitor.js";
import { MAX_FILE, planFiles, size } from "../src/shared/util";
import { agentsTyping, uploadAll, visitorPresence } from "../src/shared/live";
import { hostPin, listedSites, packageFrameDesk, parentPin } from "../src/shared/embedSites";

const q = new URLSearchParams(location.search);
// On the package's route the desk is the route's; the query's `host` is never read there.
const routeDesk = packageFrameDesk(location.pathname);
const desk = routeDesk ?? q.get("desk"), link = q.get("link");
const pin = routeDesk ? parentPin(listedSites(routeDesk), window.parent) : hostPin(q.get("host"), window.parent);
document.documentElement.dataset.frame = routeDesk ? "package" : "host"; // for tests: which frame this is
const app = document.getElementById("app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const time = (ms) => new Date(Number(ms)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const framed = window.parent !== window;
// What waits for the parent's origin: the frame posts only once a message of the parent's was
// accepted (pin), and then only to its origin. The newest of each kind is enough.
const waiting = new Map();
const toParent = (msg) => {
  if (!framed) return;
  const target = pin.target();
  if (target) window.parent.postMessage(msg, target);
  else waiting.set(msg.type, msg);
};

let api = null;
let info = null;           // widgetInfo
let isOpen = !framed;      // standalone (opened directly): always open
let view = { name: "home" };
let poll = null;
let thread = null;         // the open conversation: { id, messages, lastSeq, status, rating }
let files = [];            // attachments waiting to be sent: File objects
const urls = new Map();    // "id/seq/n" -> object URL of a downloaded attachment
let events = null;         // the desk's events for this visitor (live.ts follow), or null
const agentsHere = new Map(); // agent account -> { conv, writing, name } they addressed to us
let polledTyping = null;   // { name, until }: the agent typing, from the last read of the conversation
let here = null;           // visitorPresence: on the desk's presence, else typing through calls
const caps = {};           // { bodies }: what this cluster and link turned out to take
let lastUnread = 0;        // when the unread badge was last read
let leaving = false;       // the page is loading again for another visitor

/** Starts afresh: the page loads again. `why`: `logout`, `other-user`, or `other-tab` (it forgot the key). */
function startAfresh(why) {
  if (leaving) return;
  leaving = true;
  if (why !== "other-tab") forgetVisitor();
  app.innerHTML = "";
  toParent({ type: "restart", why });
  location.reload();
}
onVisitorChanged(() => startAfresh("other-tab"));

async function loadInfo() {
  info = await api.view("widgetInfo", { at: String(Date.now()) });
  document.documentElement.style.setProperty("--c", info.config.color);
}

function backAt() {
  const t = Number(info.nextOpen);
  if (!t) return "";
  const d = new Date(t), today = new Date();
  const day = d.toDateString() === today.toDateString() ? "today" : d.toLocaleDateString([], { weekday: "long" });
  return ` We're back ${day} at ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;
}
const status = () => (info.online ? "We're online and usually reply in minutes." : `${info.config.offlineMessage}${info.inHours ? "" : backAt()}`);

function header(small, title, sub) {
  const x = framed ? '<button class="x" data-close aria-label="Close">×</button>' : "";
  if (small) return `<div class="head small"><button class="back" data-go="home" aria-label="Back">‹</button><div><h1>${esc(title)}</h1><p>${sub}</p></div>${x}</div>`;
  return `<div class="head"><h1>${esc(info.config.title)}</h1><p><span class="dot ${info.online ? "" : "off"}"></span>${esc(status())}</p>${x}</div>`;
}

const foot = '<div class="foot">Private support · conversations stay inside attested nodes</div>';
const articleList = (list) => `<ul class="articles">${list.map((a) => `<li data-article="${esc(a.id)}"><b>${esc(a.title)}</b><span>${esc(a.excerpt)}</span></li>`).join("")}</ul>`;

async function renderHome() {
  stopPolling();
  let convs = [], kb = [];
  try { [convs, kb] = await Promise.all([api.view("myConversations"), info.helpCenter ? api.view("kbList") : []]); } catch (e) { console.error(e); }
  const unread = convs.reduce((n, c) => n + Number(c.unread), 0);
  toParent({ type: "unread", count: unread });
  const you = info.you;
  if (leaving) return;
  app.innerHTML = `${header(false)}<div class="body home">
    <div class="card"><h2>Send us a message</h2>
      <p style="margin:0 0 10px;color:var(--muted)">${esc(info.config.greeting)}</p>
      <button class="btn" data-go="new-chat">Start a conversation</button></div>
    ${convs.length ? `<div class="card"><h2>Your conversations</h2><ul class="convs">${convs.map((c) => `
      <li data-open="${esc(c.id)}"><div class="t"><div class="s">${esc(c.subject)}</div><div class="p">${c.lastFrom === "customer" ? "You: " : ""}${esc(c.preview)}</div></div>
      ${Number(c.unread) ? `<span class="unread">${esc(c.unread)}</span>` : `<span class="pill">${esc(c.status)}</span>`}</li>`).join("")}</ul></div>` : ""}
    ${info.helpCenter ? `<div class="card"><h2>Find an answer</h2><input id="kbq" type="search" placeholder="Search our help center" aria-label="Search the help center">
      <div id="kbres">${articleList(kb.slice(0, 4))}</div></div>` : ""}
    <div class="card"><h2>Not urgent?</h2><p style="margin:0 0 10px;color:var(--muted)">Submit a ticket and we'll reply by email.</p>
      <button class="btn ghost" data-go="ticket">Submit a ticket</button></div>
    ${you?.verified ? `<p class="note verified">✓ Signed in as ${esc(you.name || you.email)}</p>` : ""}
  </div>${foot}`;
  const kbq = document.getElementById("kbq");
  if (kbq) {
    let t = null;
    kbq.addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const text = kbq.value.trim();
        const list = text.length < 2 ? kb.slice(0, 4) : await api.view("kbSearch", { text }).catch(() => []);
        const res = document.getElementById("kbres");
        if (res) res.innerHTML = list.length ? articleList(list) : '<p class="note" style="text-align:left">No articles match. Start a conversation and we\'ll help.</p>';
      }, 250);
    });
  }
}

async function renderArticle(id) {
  stopPolling();
  const a = await api.view("kbArticle", { id: String(id) });
  app.innerHTML = `${header(true, "Help center", esc(a.category || "Article"))}
    <div class="body"><article class="article"><h2>${esc(a.title)}</h2>${a.body.split(/\n{2,}/).map((p) => `<p>${esc(p)}</p>`).join("")}</article>
      <div class="card helpful" id="helpful"><h2>Did this answer your question?</h2>
        <div class="opts"><button data-helpful="yes" aria-label="Yes">👍</button><button data-helpful="no" aria-label="No">👎</button></div></div>
      <button class="btn ghost" data-go="new-chat">Still need help? Start a conversation</button></div>${foot}`;
  document.querySelectorAll("[data-helpful]").forEach((b) => (b.onclick = async () => {
    await api.call("kbFeedback", { id: String(id), helpful: b.dataset.helpful === "yes" }).catch(() => {});
    document.getElementById("helpful").innerHTML = `<p class="note">${b.dataset.helpful === "yes" ? "Glad it helped!" : "Sorry about that. Start a conversation and we'll help."}</p>`;
  }));
}

function attachButton() {
  return `<label class="clip" title="Attach a file (up to ${MAX_FILE >> 20} MB each)" aria-label="Attach a file"><input type="file" id="file" multiple hidden>
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 11.5 12.5 20a5.5 5.5 0 0 1-7.8-7.8l9-9a3.7 3.7 0 0 1 5.2 5.2l-9 9a1.8 1.8 0 0 1-2.6-2.6l8.3-8.3"/></svg></label>`;
}
function chips() {
  return files.length ? `<div class="chips">${files.map((f, i) => `<span class="chip">📎 ${esc(f.name)} <small>${size(f.size)}</small><button type="button" data-unfile="${i}" aria-label="Remove">×</button></span>`).join("")}</div>` : "";
}

function renderNewChat(error = "") {
  const needEmail = info.config.requireEmail && !info.you?.email;
  app.innerHTML = `${header(true, info.config.title, info.online ? "Online" : "We'll reply when we're back")}
    <div class="body"><div class="msgs"><div class="m agent">${esc(info.config.greeting)}</div></div>
    ${info.online ? "" : `<p class="note">${esc(status())}</p>`}
    ${needEmail ? `<div class="card" style="margin-top:12px"><label>Your email, so we can follow up</label><input id="email" type="email" placeholder="you@example.com"></div>` : ""}
    <div id="suggest"></div>
    ${error ? `<p class="err">${esc(error)}</p>` : ""}</div>
    ${chips()}<form class="compose" id="send">${attachButton()}<textarea id="text" rows="1" placeholder="Write a message…" aria-label="Message"></textarea><button class="btn">Send</button></form>${foot}`;
  // Deflection: articles that may answer what the customer is writing, before they send it.
  const text = document.getElementById("text");
  let t = null;
  text.addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const v = text.value.trim();
      const list = v.length >= 12 && info.helpCenter ? await api.view("kbSuggest", { text: v }).catch(() => []) : [];
      const box = document.getElementById("suggest");  // gone once the chat has started
      if (box) box.innerHTML = list.length ? `<div class="card suggest"><h2>These might help</h2>${articleList(list)}</div>` : "";
    }, 450);
  });
  wireCompose(async (body, attachments, big) => {
    const email = document.getElementById("email")?.value || "";
    try {
      const id = await api.call("start", { kind: "chat", subject: "", body: body || "(attachment)", name: info.you?.name || "", email, attachments });
      // Large files need the conversation: they follow in a message of their own.
      const note = big.length ? await sendBig(id, big) : "";
      files = [];
      await loadInfo();
      openThread(id, note);
    } catch (e) { renderNewChat(e.message); }
  });
}

/** Sends a new conversation's large files. It has started either way: answers why they did not go, or "". */
async function sendBig(id, big) {
  try {
    await api.call("send", { id, body: "", attachments: [], uploads: await uploadBig(id, big) });
    return "";
  } catch (e) { return `Your message is in, but not the attachment: ${e.message}`; }
}

function renderTicket(error = "", values = {}) {
  stopPolling();
  // Who the website says they are is not theirs to change here.
  const fixed = info.you?.verified ? "readonly" : "";
  app.innerHTML = `${header(true, "Submit a ticket", "We reply by email")}
    <form class="body" id="ticket">
      <label>Your name</label><input name="name" ${info.you?.name ? fixed : ""} value="${esc(values.name ?? info.you?.name ?? "")}" autocomplete="name">
      <label>Email</label><input name="email" type="email" required ${fixed} value="${esc(values.email ?? info.you?.email ?? "")}" autocomplete="email">
      <label>Subject</label><input name="subject" required value="${esc(values.subject ?? "")}">
      <label>How can we help?</label><textarea class="f" name="body" rows="6" required>${esc(values.body ?? "")}</textarea>
      <label>Attachments <small>(up to ${MAX_FILE >> 20} MB each)</small></label><input type="file" name="files" multiple>
      ${error ? `<p class="err">${esc(error)}</p>` : ""}
      <button class="btn">Submit</button>
    </form>${foot}`;
  document.getElementById("ticket").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const v = Object.fromEntries([...fd].filter(([k]) => k !== "files"));
    e.target.querySelector("button").disabled = true;
    try {
      const { attachments, big } = await split([...e.target.elements.namedItem("files").files]);
      const id = await api.call("start", { kind: "ticket", subject: v.subject, body: v.body, name: v.name, email: v.email, attachments });
      const note = big.length ? await sendBig(id, big) : "";
      await loadInfo();
      openThread(id, note || "Thanks! Your ticket is in. We'll reply here and by email.");
    } catch (err) { renderTicket(err.message, v); }
  };
}

// Small files go inline in the call itself. A larger one (up to 10 MB) goes as one byte body
// (`uploadBody`) where the node takes a visitor's (cluster version 1.0.3, and a link whose owner set
// `maxBodyBytes`); elsewhere, as a call's arguments are at most 512 KiB, in pieces of the size
// the desk names, one call each (`beginUpload`, `uploadPart`). `send` names the upload.
async function split(list) {
  const plan = planFiles(list.map((f) => f.size));
  const attachments = await Promise.all(plan.inline.map(async (i) => {
    const f = list[i];
    return { name: f.name, mime: f.type || "application/octet-stream", data: await fileToB64(f) };
  }));
  return { attachments, big: plan.pieces.map((i) => list[i]) };
}

async function uploadBig(conv, list) {
  const mime = (f) => f.type || "application/octet-stream";
  try {
    return await uploadAll(list, {
      caps,
      body: api.body && (async (f) => {
        progress(`Uploading ${f.name}…`);
        return (await api.body("uploadBody", { id: String(conv), name: f.name, mime: mime(f) }, f)).upload;
      }),
      pieces: async (f) => {
        const up = await api.call("beginUpload", { id: String(conv), name: f.name, mime: mime(f), size: String(f.size) });
        const step = Number(up.partBytes), parts = Number(up.parts);
        for (let k = 0; k < parts; k++) {
          progress(`Uploading ${f.name}: ${Math.round((100 * k) / parts)}%`);
          const data = await fileToB64(f.slice(k * step, (k + 1) * step));
          await api.call("uploadPart", { upload: up.upload, k: String(k), data });
        }
        return up.upload;
      },
    });
  } finally {
    progress("");
    // For tests: how this widget sends large files now ("body" once a body went through).
    document.body.dataset.upload = caps.bodies === true ? "body" : "pieces";
  }
}

function progress(text) {
  let el = document.getElementById("progress");
  if (!el && text) {
    el = document.createElement("p");
    el.id = "progress";
    el.className = "note";
    document.querySelector(".body")?.append(el);
  }
  if (el) { el.textContent = text; el.hidden = !text; }
}

async function openThread(id, banner = "") {
  view = { name: "thread", id, banner };
  thread = null;
  polledTyping = null;
  if (isOpen) here?.open(String(id));
  await refreshThread(true);
  startPolling();
}

/** Back to the home page: the open conversation was deleted. */
async function leaveThread() {
  view = { name: "home" };
  files = [];
  here?.close();
  await renderHome();
}

async function refreshThread(full = false) {
  const id = view.id;
  const after = full || !thread ? 0 : thread.lastSeq;
  let t;
  try { t = await api.view("myConversation", { id, after: String(after) }); } catch (e) {
    // The desk deleted it.
    if (e.code === "NoSuchConversation" && view.name === "thread" && view.id === id) return leaveThread();
    throw e;
  }
  if (view.name !== "thread" || view.id !== id) return;
  const fresh = !thread || full;
  if (fresh) thread = { id, messages: [], lastSeq: 0 };
  const added = t.messages.filter((m) => Number(m.seq) > thread.lastSeq);
  thread.messages.push(...added);
  thread.lastSeq = Math.max(thread.lastSeq, ...thread.messages.map((m) => Number(m.seq)), 0);
  // A view runs at the time of the desk's last entry: judge "typing" by this browser's clock.
  polledTyping = t.agentTyping ? { name: t.agentTyping.name, until: Number(t.agentTyping.until) } : null;
  const changed = fresh || added.length || thread.status !== t.status || thread.rating !== Number(t.rating);
  Object.assign(thread, { status: t.status, rating: Number(t.rating), subject: t.subject, agent: t.agent, kind: t.kind });
  if (changed) renderThread();
  showTyping();
  if ((isOpen && added.some((m) => m.kind === "agent")) || (isOpen && fresh)) {
    api.call("markRead", { id, seq: String(thread.lastSeq) }).catch(() => {});
  }
}

/** Who is typing in the open conversation: the agents' presence addressed to us, else the desk's view. */
function showTyping() {
  const names = thread ? agentsTyping(agentsHere, thread.id) : [];
  const name = names[0] || (polledTyping && polledTyping.until > Date.now() ? polledTyping.name : "");
  const el = document.getElementById("typing");
  // Which way it came, for tests: the agent's presence (cluster version 1.0.3), or the desk's view.
  if (el) el.dataset.via = names.length ? "presence" : name ? "desk" : "";
  if (el) { el.hidden = !name; el.innerHTML = name ? `<span class="dots"><i></i><i></i><i></i></span> ${esc(name)} is typing` : ""; }
}

function attachmentsHtml(m) {
  return (m.attachments || []).map((a) => {
    const key = `${thread.id}/${m.seq}/${a.n}`;
    return a.image
      ? `<button class="att img" data-att="${key}" data-mime="${esc(a.mime)}" data-name="${esc(a.name)}" data-image="1"><img alt="${esc(a.name)}" data-src="${key}" data-mime="${esc(a.mime)}"></button>`
      : `<button class="att" data-att="${key}" data-mime="${esc(a.mime)}" data-name="${esc(a.name)}">📄 ${esc(a.name)} <small>${size(Number(a.size))}</small></button>`;
  }).join("");
}

// Agents may point to an article with [article:ID]; it opens in the help center.
const withArticles = (body) => esc(body).replace(/\[article:(\d+)\]/g, (_, id) => `<button class="artlink" data-article="${id}">📘 Read the article</button>`);

function renderThread() {
  if (leaving) return;
  const t = thread;
  const solved = t.status === "solved" || t.status === "closed";
  let lastWho = "";
  const msgs = t.messages.map((m) => {
    const who = m.kind === "customer" ? "You" : m.kind === "agent" ? m.author : "";
    const label = who && who !== lastWho ? `<div class="who ${m.kind === "customer" ? "r" : ""}">${esc(who)} · ${time(m.at)}</div>` : "";
    lastWho = who;
    const body = m.body ? `<div class="m ${esc(m.kind)}">${m.kind === "agent" ? withArticles(m.body) : esc(m.body)}</div>` : "";
    const atts = m.attachments?.length ? `<div class="atts ${m.kind === "customer" ? "r" : ""}">${attachmentsHtml(m)}</div>` : "";
    return `${label}${body}${atts}`;
  }).join("");
  const rating = solved && !t.rating ? `<div class="card rate" style="margin-top:14px"><h2>How did we do?</h2>
      <div class="opts"><button data-rate="good" aria-label="Good">👍</button><button data-rate="bad" aria-label="Bad">👎</button></div>
      <input id="rc" placeholder="Anything to add? (optional)"></div>`
    : solved && t.rating ? `<p class="note">Thanks for your feedback ${t.rating === 2 ? "👍" : "👎"}</p>` : "";
  const sub = t.agent ? `${esc(t.agent)} is helping you` : info.online ? "Someone will be with you shortly" : "We'll reply when we're back";
  const b0 = document.querySelector(".body");
  const atBottom = !b0 || b0.scrollHeight - b0.scrollTop - b0.clientHeight < 60;
  const draft = document.getElementById("text")?.value || "";
  app.innerHTML = `${header(true, t.kind === "ticket" ? t.subject : info.config.title, sub)}
    <div class="body">${view.banner ? `<p class="note" style="margin:0 0 12px">${esc(view.banner)}</p>` : ""}<div class="msgs">${msgs}</div>
    <div class="typing" id="typing" hidden></div>${rating}
    ${solved ? '<p class="note">This conversation is marked solved. Reply to reopen it.</p>' : ""}</div>
    ${chips()}<form class="compose" id="send">${attachButton()}<textarea id="text" rows="1" placeholder="Reply…" aria-label="Reply"></textarea><button class="btn">Send</button></form>${foot}`;
  if (draft) document.getElementById("text").value = draft;
  if (atBottom) { const b = document.querySelector(".body"); b.scrollTop = b.scrollHeight; }
  loadImages();
  wireCompose(async (body, attachments, big) => {
    const uploads = big.length ? await uploadBig(t.id, big) : [];
    await api.call("send", { id: t.id, body, attachments, uploads });
    here?.stopped();
    files = [];
    view.banner = "";
    await refreshThread();
    renderThread();
  }, () => here?.typed());
  document.querySelectorAll("[data-rate]").forEach((b) => (b.onclick = async () => {
    await api.call("rate", { id: t.id, rating: b.dataset.rate, comment: document.getElementById("rc")?.value || "" });
    await refreshThread(true);
  }));
}

// An attachment's bytes come as a streamed view. A visitor gets them only while the desk's
// owner has bytes egress on; otherwise the node answers 404.
async function fileOf(key, mime) {
  if (!urls.has(key)) {
    const [id, seq, n] = key.split("/");
    urls.set(key, URL.createObjectURL(await api.file("myAttachment", { id, seq, n }, mime)));
  }
  return urls.get(key);
}
function loadImages() {
  document.querySelectorAll("img[data-src]").forEach(async (img) => {
    try { img.src = await fileOf(img.dataset.src, img.dataset.mime); } catch { img.alt = "image unavailable"; img.closest(".att")?.classList.add("off"); }
  });
}

function wireCompose(onSend, onTyping) {
  const form = document.getElementById("send"), text = document.getElementById("text");
  text.addEventListener("input", () => {
    text.style.height = "auto"; text.style.height = `${Math.min(text.scrollHeight, 120)}px`;
    // visitorPresence says it on presence, or through a `typing` call (a log entry) every 4 s.
    if (onTyping && text.value.trim()) onTyping();
  });
  text.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
  document.getElementById("file").onchange = (e) => {
    files.push(...e.target.files);
    const fresh = document.createElement("div");
    fresh.innerHTML = chips();
    document.querySelector(".chips")?.remove();
    if (fresh.firstElementChild) form.before(fresh.firstElementChild);
    wireChips();
  };
  wireChips();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = text.value.trim();
    if (!body && !files.length) return;
    form.querySelector("button.btn").disabled = true;
    // Cleared first: a re-render keeps whatever is still in the box as a draft.
    text.value = "";
    try {
      const { attachments, big } = await split(files);
      await onSend(body, attachments, big);
    } catch (err) {
      const box = document.getElementById("text");
      if (box && !box.value) box.value = body;
      const p = document.createElement("p"); p.className = "err"; p.textContent = err.message;
      document.querySelector(".body")?.append(p);
    } finally { const b = form.querySelector("button.btn"); if (b) b.disabled = false; }
  };
  if (isOpen) text.focus();
}
function wireChips() {
  document.querySelectorAll("[data-unfile]").forEach((b) => (b.onclick = () => {
    files.splice(Number(b.dataset.unfile), 1);
    const c = document.querySelector(".chips");
    if (c) { const fresh = document.createElement("div"); fresh.innerHTML = chips(); c.replaceWith(fresh.firstElementChild || document.createTextNode("")); wireChips(); }
  }));
}

function startPolling() {
  stopPolling();
  // While the event stream is open the desk tells this visitor what changed (`Customer`), so the
  // open conversation is not polled. Without it (a cluster before cluster version 1.0.3, a dropped stream)
  // it is: every 2 s while the messenger is open, every 15 s otherwise.
  poll = setInterval(() => {
    if (events?.live || view.name !== "thread") return;
    if (isOpen || Date.now() % 15000 < 2000) refreshThread().catch(() => {});
  }, 2000);
}
function stopPolling() { if (poll) clearInterval(poll); poll = null; }
// "Typing" from a read lapses at its `until`, with no new read to say so.
setInterval(() => { if (view.name === "thread") showTyping(); }, 1000);

async function readUnread() {
  lastUnread = Date.now();
  try {
    const convs = await api.view("myConversations");
    toParent({ type: "unread", count: convs.reduce((n, c) => n + Number(c.unread), 0) });
  } catch { /* offline */ }
}

// While closed, keep the launcher's unread badge current; while open on the home page, the list.
// With the event stream open an event does that, and this only checks once a minute.
setInterval(async () => {
  if (isOpen && view.name === "home") { await loadInfo().catch(() => {}); return renderHome(); }
  if (isOpen) return;
  if (events?.live && Date.now() - lastUnread < 60000) return;
  await readUnread();
}, 15000);

/** One event the desk addressed to this visitor: a conversation of theirs changed. */
function onEvent({ name, data }) {
  if (name !== "Customer" || !data?.id) return;
  if (view.name === "thread" && String(view.id) === String(data.id)) (data.what === "deleted" ? leaveThread() : refreshThread()).catch(() => {});
  else if (isOpen && view.name === "home") renderHome().catch(() => {});
  else if (!isOpen) readUnread();
}

/**
 * What cluster version 1.0.3 gives a visitor, each tried once and left for good when the node refuses it
 * (live.ts): the event stream, the agents' presence addressed to this visitor, and "typing"
 * through presence.
 */
function startLive() {
  here = visitorPresence({
    publish: (state) => (api.presence ? api.presence.publish(state) : Promise.reject({ status: 404 })),
    call: (conv) => api.call("typing", { id: conv }),
  });
  if (api.events) {
    events = api.events(onEvent, (mode) => {
      document.body.dataset.events = mode; // for tests: "live", or "unsupported" and polling
      // Open again after a drop: catch up on what the stream missed.
      if (mode === "live" && view.name === "thread") refreshThread().catch(() => {});
    });
  }
  if (api.presence) {
    api.presence.follow((kind, data) => {
      if (kind === "snapshot") agentsHere.clear();
      for (const e of kind === "snapshot" ? data || [] : [data]) {
        if (!e?.account) continue;
        const v = presenceValue(e.state);
        if (v) agentsHere.set(e.account, v); else agentsHere.delete(e.account);
      }
      showTyping();
    }, (mode) => {
      document.body.dataset.presence = mode;
      if (mode !== "live") { agentsHere.clear(); showTyping(); }
    });
  }
}

document.addEventListener("click", async (e) => {
  const go = e.target.closest("[data-go]")?.dataset.go;
  // Leaving the conversation: off the desk's presence.
  if (go || e.target.closest("[data-article]")) here?.close();
  if (go === "home") { view = { name: "home" }; files = []; renderHome(); }
  else if (go === "new-chat") { view = { name: "new" }; renderNewChat(); }
  else if (go === "ticket") { view = { name: "ticket" }; renderTicket(); }
  const id = e.target.closest("[data-open]")?.dataset.open;
  if (id) openThread(id);
  const art = e.target.closest("[data-article]")?.dataset.article;
  if (art) { view = { name: "article", id: art }; renderArticle(art).catch((err) => alert(err.message)); }
  const att = e.target.closest("[data-att]");
  if (att) {
    const url = await fileOf(att.dataset.att, att.dataset.mime).catch(() => null);
    if (!url) { att.title = "Downloads are switched off for this desk"; att.classList.add("off"); return; }
    const a = document.createElement("a");
    a.href = url; a.download = att.dataset.name; document.body.append(a); a.click(); a.remove();
  }
  if (e.target.closest("[data-close]")) toParent({ type: "close" });
});

window.addEventListener("message", async (e) => {
  if (!e.data || !(await pin.accept(e)) || leaving) return;
  const m = e.data;
  for (const msg of waiting.values()) toParent(msg);
  waiting.clear();
  if (m.type === "open") {
    isOpen = true;
    if (view.name === "home") renderHome();
    else if (thread) { if (view.name === "thread") here?.open(String(thread.id)); refreshThread(true); }
  } else if (m.type === "closed") { isOpen = false; here?.close(); }
  else if (m.type === "logout") startAfresh("logout");
  else if (m.type === "identify" && m.who) {
    try {
      await api.call("identify", { userId: String(m.who.userId), name: m.who.name || "", email: m.who.email || "", expires: String(m.who.expires ?? 0), hash: m.who.hash || "" });
      await loadInfo();
      if (view.name === "home") renderHome();
    } catch (err) {
      if (err.code === "OtherUser") { startAfresh("other-user"); return; }
      console.warn("mero support: identify refused:", err.message);
    }
  }
});

(async () => {
  if (!desk || !link) { app.innerHTML = '<p class="note">This widget needs a desk and a public link.</p>'; return; }
  try {
    api = await visitorBackend(desk, link);
    startLive();
    await loadInfo();
    toParent({ type: "ready", color: info.config.color });
    await renderHome();
  } catch (e) {
    app.innerHTML = `<div class="body"><p class="err">Support is unavailable right now (${esc(e.message)}).</p></div>`;
    toParent({ type: "ready" });
  }
})();
