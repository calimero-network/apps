// The agent console. Agents are the organization's members. Against the devserver they pick a
// development account; on a cluster (config.json, mode "cluster") they sign in with a passkey
// through mero-js, which attests the node and seals every request (shared/backend.js).

import { agentBackend, presenceValue } from "../src/shared/backend.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* */ } } };
const enc = encodeURIComponent;
const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const short = (a) => (a && a.length > 20 ? `${a.slice(0, 8)}…${a.slice(-4)}` : a || "");
// An agent as people see them: their display name, else the account (shortened when an id).
// The desk's name for an agent, else the organization's (its member metadata), else the account.
let orgNames = {};
const nameOf = (a) => settings?.names?.[a] || orgNames[a] || short(a);
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

let be = null;             // the backend: devserver or cluster
let accounts = [];         // devserver: development accounts
let settings = null;
let stopEvents = null;
let state = { view: "open", id: null, search: "" };
let typingNow = new Map(); // conversation -> Map(name -> until), from Typing events and views
let replyFiles = [];       // files waiting to go with the next reply
let signUpName = "";       // a new agent's name, set on the desk once they reach it
const urls = new Map();    // "id/seq/n" -> object URL

function ago(ms) {
  const s = Math.max(0, (Date.now() - Number(ms)) / 1000);
  for (const [u, n] of [["d", 86400], ["h", 3600], ["m", 60]]) if (s >= n) return `${Math.floor(s / n)}${u}`;
  return "now";
}
const when = (ms) => new Date(Number(ms)).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
// A view runs at the time of the desk's last entry, so overdue is judged by this browser's clock.
const breached = (c) => c.status === "open" && c.dueAt !== "0" && Number(c.dueAt) < Date.now();
const view = (m, a) => be.view(m, a);
const call = (m, a) => be.call(m, a);

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 4000);
}

// ---------------------------------------------------------------- shell

async function boot() {
  be = await agentBackend();
  window.addEventListener("hashchange", () => route());
  $("#available").onchange = async (e) => { await call("setAvailable", { available: e.target.checked }); toast(e.target.checked ? "You'll get new chats" : "You won't get new chats"); };
  if (be.mode === "devserver") return bootDev();
  return bootCluster();
}

async function bootDev() {
  const [desks, accs] = await Promise.all([be.desks(), be.accounts()]);
  accounts = accs.filter((x) => x.role !== "guest");
  let desk = store.get("support.desk") || "", account = store.get("support.account") || "bob";
  if (!desks.includes(desk)) desk = desks[0];
  if (!accounts.some((x) => x.account === account)) account = accounts.find((x) => x.role !== "owner")?.account || "owner";
  be.use(desk, account);
  $("#desk").innerHTML = desks.map((x) => `<option ${x === desk ? "selected" : ""}>${esc(x)}</option>`).join("");
  $("#account").innerHTML = accounts.map((x) => `<option value="${esc(x.account)}" ${x.account === account ? "selected" : ""}>${esc(x.account)} · ${esc(x.role)}</option>`).join("");
  $("#desk").onchange = (e) => { be.use(e.target.value); store.set("support.desk", e.target.value); restart(); };
  $("#account").onchange = (e) => { be.use(be.desk, e.target.value); store.set("support.account", e.target.value); restart(); };
  restart();
}

async function bootCluster() {
  $("#account").hidden = true;
  if (!(await be.restore())) return signInPage();
  return chooseDesk();
}

function signInPage(error = "") {
  $("#nav").innerHTML = "";
  $("#main").className = "";
  const invite = new URLSearchParams(location.search).get("invite") || "";
  $("#main").innerHTML = `<div class="page signin"><h2>Sign in to the help desk</h2>
    <p class="muted">Agents are members of the desk's organization. Your passkey stays on this device; the console checks the node's attestation before it sends anything.</p>
    <div class="box"><button class="btn primary" id="si">Sign in with your passkey</button></div>
    <form class="box" id="su"><h3>New agent? Sign up with your invite</h3>
      <div class="row"><label>Your name</label><input type="text" name="name" required></div>
      <div class="row"><label>Invite</label><input type="text" name="invite" value="${esc(invite)}" placeholder="the invite token an admin gave you"></div>
      <div class="row"><span class="grow"></span><button class="btn">Create a passkey and join</button></div></form>
    ${error ? `<p class="err">${esc(error)}</p>` : ""}</div>`;
  const go = (p) => p.then(() => chooseDesk()).catch((e) => signInPage(e.message));
  $("#si").onclick = () => go(be.signIn());
  $("#su").onsubmit = (e) => { e.preventDefault(); const f = new FormData(e.target); signUpName = f.get("name"); go(be.signUp(f.get("name"), f.get("invite"))); };
}

async function chooseDesk() {
  $("#who").hidden = false;
  $("#who").textContent = short(be.me);  // replaced by the display name once the desk answers
  $("#who").title = be.me;
  $("#signout").hidden = false;
  $("#signout").onclick = async () => { stopEvents?.(); await be.signOut(); location.reload(); };
  const want = new URLSearchParams(location.search).get("app") || store.get("support.app");
  let desks = [];
  try { desks = await be.desks(); } catch (e) { toast(e.message); }
  if (want && !desks.includes(want)) desks.unshift(want);
  if (!desks.length) { $("#main").innerHTML = '<div class="empty">No desk reaches this account yet. Ask an admin to add you to the organization.</div>'; return; }
  // The desk in the link, else the one chosen last time, else the first this account reaches.
  const desk = want || (desks.includes(store.get("support.app")) ? store.get("support.app") : desks[0]);
  store.set("support.app", desk);
  be.use(desk);
  $("#desk").innerHTML = desks.map((x) => `<option value="${esc(x)}" ${x === desk ? "selected" : ""}>${esc(short(x))}</option>`).join("");
  $("#desk").onchange = (e) => { be.use(e.target.value); store.set("support.app", e.target.value); restart(); };
  restart();
}

async function restart() {
  if (signUpName) {
    await call("setMyName", { name: signUpName }).catch(() => {});
    // Also in the organization's member metadata, where other apps (Chat, Home) read it.
    await be.setOrgName(signUpName).catch(() => {});
    signUpName = "";
  }
  orgNames = await be.orgNames().catch(() => ({}));
  try { settings = await view("settings", {}); } catch (e) {
    $("#main").innerHTML = `<div class="empty">This desk does not take you as an agent (${esc(e.message)}).</div>`;
    return;
  }
  // An agent the desk knows no name for, but the organization does: customers see that name.
  if (!settings.names[settings.me] && orgNames[settings.me]) {
    await call("setMyName", { name: orgNames[settings.me] }).catch(() => {});
    settings.names[settings.me] = orgNames[settings.me];
  }
  $("#available").checked = settings.available.includes(settings.me);
  if (be.mode === "cluster") $("#who").textContent = nameOf(settings.me);
  listen();
  follow();
  route();
}

// ---------------------------------------------------------------- presence (agents only)
// Which conversation each agent has open, and whether they are writing a note: the node's
// presence channel, kept in memory and never in the desk's log. Customers cannot read presence,
// so a reply's "is typing" still goes through the desk (`typing`) for the widget.

const here = new Map();   // account -> { conv, writing, at }
let mine = null;          // what this console publishes
let stopPresence = null;

function follow() {
  stopPresence?.();
  here.clear();
  stopPresence = be.presence.stream((kind, data) => {
    const list = kind === "snapshot" ? data : [data];
    if (kind === "snapshot") here.clear();
    for (const e of list || []) {
      if (!e || e.account === settings.me) continue;
      const v = presenceValue(e.state);
      if (v) here.set(e.account, { ...v, at: Date.now() }); else here.delete(e.account);
      if (v && !settings.names[e.account] && !orgNames[e.account]) refreshNames();
    }
    showHere();
  });
}

// An agent seen for the first time (one who joined after this console loaded): read the names
// again, at most every 10 s.
async function refreshNames() {
  if (Date.now() - (refreshNames.at || 0) < 10000) return;
  refreshNames.at = Date.now();
  const [s2, o2] = await Promise.all([view("settings", {}).catch(() => null), be.orgNames().catch(() => null)]);
  if (s2) settings = s2;
  if (o2) orgNames = o2;
  showHere();
}

function publishHere(conv, writing = null) {
  if (!be?.desk) return;
  const next = { conv: conv ? String(conv) : null, writing };
  if (mine && mine.conv === next.conv && mine.writing === next.writing) return;
  mine = next;
  be.presence.publish(next.conv ? next : null).catch(() => {});
}
// The node drops an entry not refreshed for 7 s; a writing flag lapses after 6 s of quiet.
setInterval(() => {
  if (mine?.writing && Date.now() - (publishHere.lastKey || 0) > 6000) publishHere(mine.conv, null);
  if (mine?.conv) be.presence.publish(mine, true).catch(() => {});
}, 3000);

function othersOn(conv) {
  return [...here].filter(([, v]) => String(v.conv) === String(conv));
}

function showHere() {
  const el = $("#here");
  if (el) {
    const list = othersOn(state.id);
    el.hidden = !list.length;
    el.innerHTML = list.map(([a, v]) => `<span class="pill here" title="${esc(a)}">👀 ${esc(nameOf(a))}${v.writing === "note" ? " · writing a note" : v.writing === "reply" ? " · replying" : ""}</span>`).join("");
  }
  document.querySelectorAll(".item[data-conv]").forEach((item) => {
    const n = othersOn(item.dataset.conv).length;
    item.querySelector(".viewing")?.remove();
    if (n) item.querySelector(".l1")?.insertAdjacentHTML("beforeend", `<span class="pill viewing" title="Other agents have it open">👀 ${n}</span>`);
  });
  showTyping();
}

function listen() {
  stopEvents?.();
  // A live event redraws lists and conversations, never Settings or New ticket: they hold forms
  // being filled and results shown once (a public link's token).
  const refresh = () => {
    clearTimeout(listen.t);
    listen.t = setTimeout(() => { if (!/^#\/?(settings|new)\b/.test(location.hash)) route(true); }, 250);
  };
  stopEvents = be.events((name, d) => {
    if (name === "Started") { toast(`New ${d.kind} #${d.id}`); refresh(); }
    else if (name === "Message") { if (d.kind === "customer" && String(d.id) !== String(state.id)) toast(`New message in #${d.id}`); dropTyping(d.id, d.kind === "customer" ? null : d.author); refresh(); }
    else if (name === "Rated") { toast(`#${d.id} rated ${d.rating === "good" ? "👍" : "👎"}`); refresh(); }
    else if (name === "Typing") { if (d.who !== settings.me && String(d.id) === String(state.id)) refreshTyping(); }
    else if (name === "Updated" || name === "Article") refresh();
  }, (on) => $("#live").classList.toggle("on", on));
}

// Each route bumps this; a page drawn after its data came back checks it is still the current
// route, so a slow render (an event's refresh, say) never overwrites the page the agent moved to.
let routeSeq = 0;
const stale = (gen) => gen !== routeSeq;

function route(quiet = false) {
  // Nothing to draw until the desk answered (`restart`), which routes once it has.
  if (!settings) return;
  routeSeq += 1;
  // Not on a conversation: this agent is in none (a conversation sets it once drawn).
  if (!/^#\/?[a-z]+\/[^/?]+/.test(location.hash) || /^#\/?(kb|reports|settings|new)/.test(location.hash)) publishHere(null);
  const h = location.hash.replace(/^#\/?/, "");
  const [path, qs] = h.split("?");
  const parts = path.split("/").filter(Boolean);
  const params = new URLSearchParams(qs || "");
  if (parts[0] === "reports") return pageReports();
  if (parts[0] === "settings") return pageSettings();
  if (parts[0] === "new") return pageNewTicket();
  if (parts[0] === "kb") return pageKb(parts[1]);
  if (!quiet || String(parts[1] || "") !== String(state.id)) replyFiles = [];
  state.view = parts[0] || "open";
  state.id = parts[1] || null;
  state.search = params.get("q") || "";
  return pageInbox(quiet).catch((e) => toast(e.message));
}

const VIEWS = [["open", "Open"], ["pending", "Pending"], ["mine", "Assigned to me"], ["unassigned", "Unassigned"], ["solved", "Solved"], ["closed", "Closed"], ["all", "All"]];

function nav(counts = {}) {
  const active = location.hash.replace(/^#\/?/, "").split(/[/?]/)[0] || "open";
  $("#nav").innerHTML = `
    <form id="sf"><input name="q" placeholder="Search conversations" value="${esc(state.search)}" aria-label="Search"></form>
    ${VIEWS.map(([v, l]) => `<a href="#/${v}" class="${active === v && !state.search ? "on" : ""}">${l}<span class="n">${counts[v] ?? ""}</span></a>`).join("")}
    <h4>Desk</h4>
    <a href="#/new" class="${active === "new" ? "on" : ""}">New ticket</a>
    <a href="#/kb" class="${active === "kb" ? "on" : ""}">Knowledge base</a>
    <a href="#/reports" class="${active === "reports" ? "on" : ""}">Reports</a>
    <a href="#/settings" class="${active === "settings" ? "on" : ""}">Settings</a>`;
  $("#sf").onsubmit = (e) => { e.preventDefault(); const q = new FormData(e.target).get("q"); location.hash = q ? `#/search?q=${enc(q)}` : "#/open"; };
}
const navCounts = async () => nav((await view("inbox", { filter: "open", cursor: null })).counts);

// ---------------------------------------------------------------- inbox

function itemHtml(c, snippet = "") {
  const waiting = c.status === "open" && c.lastFrom === "customer";
  return `<a class="item ${String(c.id) === String(state.id) ? "on" : ""}" data-conv="${esc(c.id)}" href="#/${state.view}/${c.id}${state.search ? `?q=${enc(state.search)}` : ""}">
    <div class="l1">${waiting ? '<span class="waiting" title="Waiting for an agent"></span>' : ""}<span class="name">${esc(c.requesterName || c.requesterEmail || "Visitor")}</span>
      <span class="t">${ago(c.updatedAt)}</span></div>
    <div class="subj">${esc(c.subject)}</div>
    <div class="prev">${snippet ? snippet.replace(/<(?!\/?b>)[^>]*>/g, "") : `${c.lastFrom === "agent" ? "You: " : ""}${esc(c.preview)}`}</div>
    <div class="l3">${c.kind === "chat" ? '<span class="pill chat">chat</span>' : '<span class="pill">ticket</span>'}
      <span class="pill st-${c.status}">${c.status}</span>
      ${c.priority !== "normal" ? `<span class="pill ${c.priority}">${c.priority}</span>` : ""}
      ${breached(c) ? '<span class="pill breach">SLA breached</span>' : c.dueAt !== "0" && c.status === "open" ? `<span class="pill" title="First response due">due ${new Date(Number(c.dueAt)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>` : ""}
      ${c.verified ? '<span class="pill verified">✓ verified</span>' : ""}
      ${c.assignee ? `<span class="pill">@${esc(nameOf(c.assignee))}</span>` : ""}
      ${c.tags.map((t) => `<span class="pill">#${esc(t)}</span>`).join("")}</div></a>`;
}

async function pageInbox(quiet) {
  const gen = routeSeq;
  const main = $("#main");
  let items = [], counts = {};
  if (state.view === "search" && state.search) {
    const hits = await view("search", { text: state.search });
    items = hits.map((h) => itemHtml(h.conversation, h.snippet));
    counts = (await view("inbox", { filter: "open", cursor: null })).counts;
  } else {
    const inbox = await view("inbox", { filter: state.view, cursor: null });
    counts = inbox.counts;
    items = inbox.conversations.map((c) => itemHtml(c));
  }
  if (stale(gen)) return;
  nav({ ...counts });
  const listHtml = `<div class="list">${items.join("") || `<div class="empty">${state.view === "search" ? "No matches." : "Nothing here. Inbox zero!"}</div>`}</div>`;
  if (!state.id) {
    main.className = "";
    main.innerHTML = `${listHtml}<div class="conv"><div class="empty">Pick a conversation.<br><span class="small">New ones appear live as customers write in.</span></div></div>`;
    return;
  }
  main.className = "has-conv";
  const draft = $("#reply")?.value;
  const wasNote = $("#compose")?.classList.contains("note");
  const scroll = $(".msgs")?.scrollTop;
  const [t, suggestions] = await Promise.all([view("conversation", { id: state.id }), view("suggest", { id: state.id }).catch(() => [])]);
  const cust = t.conversation.requester.startsWith("agent:") ? null : await view("customer", { key: t.conversation.requester });
  if (stale(gen)) return;
  main.innerHTML = `${listHtml}<div class="conv">${threadHtml(t)}${infoHtml(t, cust, suggestions)}</div>`;
  setTyping(t.conversation.id, t.typing);
  wireThread(t, suggestions);
  if (quiet && draft) $("#reply").value = draft;
  if (quiet && wasNote) $('[data-tab="note"]').click();
  const box = $(".msgs");
  box.scrollTop = quiet && scroll != null && box.scrollHeight - scroll - box.clientHeight > 80 ? scroll : box.scrollHeight;
  loadImages();
  publishHere(state.id, mine?.conv === String(state.id) ? mine.writing : null);
  showHere();
}

// ---------------------------------------------------------------- typing

function setTyping(id, list) {
  const m = new Map();
  for (const t of list || []) m.set(t.name, Number(t.until));
  typingNow.set(String(id), m);
  showTyping();
}
function dropTyping(id, who) {
  const m = typingNow.get(String(id));
  if (!m) return;
  if (who === null) for (const k of [...m.keys()]) { if (!k.includes("@")) m.delete(k); }
  showTyping();
}
async function refreshTyping() {
  if (!state.id) return;
  const t = await view("conversation", { id: state.id }).catch(() => null);
  if (t) setTyping(t.conversation.id, t.typing);
}
function showTyping() {
  const el = $("#typing");
  if (!el) return;
  const m = typingNow.get(String(state.id)) || new Map();
  const names = [...m].filter(([, until]) => until > Date.now()).map(([n]) => n);
  for (const [a, v] of othersOn(state.id)) if (v.writing && !names.includes(nameOf(a))) names.push(nameOf(a));
  el.hidden = !names.length;
  el.innerHTML = names.length ? `<span class="dots"><i></i><i></i><i></i></span> ${esc(names.join(", "))} ${names.length > 1 ? "are" : "is"} typing…` : "";
}
setInterval(showTyping, 1000);

// ---------------------------------------------------------------- one conversation

function attachmentsHtml(id, m) {
  return (m.attachments || []).map((a) => {
    const key = `${id}/${m.seq}/${a.n}`;
    return a.image
      ? `<button class="att img" data-att="${key}" data-mime="${esc(a.mime)}" data-name="${esc(a.name)}" title="${esc(a.name)}"><img alt="${esc(a.name)}" data-src="${key}" data-mime="${esc(a.mime)}"></button>`
      : `<button class="att" data-att="${key}" data-mime="${esc(a.mime)}" data-name="${esc(a.name)}">📄 ${esc(a.name)} <small>${size(Number(a.size))}</small></button>`;
  }).join("");
}

function agentOptions(c) {
  if (be.mode === "devserver") return [["", "Unassigned"], ...accounts.map((a) => [a.account, a.account])];
  const set = new Set([settings.me, ...settings.available, c.assignee].filter(Boolean));
  return [["", "Unassigned"], ...[...set].map((a) => [a, a === settings.me ? `${nameOf(a)} (me)` : nameOf(a)])];
}

function threadHtml(t) {
  const c = t.conversation;
  const sel = (id, opts, cur) => `<select id="${id}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  const macros = Object.keys(settings.macros);
  return `<section class="thread">
    <div class="thead"><h2>${esc(c.subject)} <span class="muted small">#${c.id}</span></h2><span id="here" hidden></span>
      ${sel("st", [["open", "Open"], ["pending", "Pending"], ["solved", "Solved"], ["closed", "Closed"]], c.status)}
      ${sel("pr", [["low", "Low"], ["normal", "Normal"], ["high", "High"], ["urgent", "Urgent"]], c.priority)}
      ${sel("as", agentOptions(c), c.assignee || "")}</div>
    <div class="msgs">${t.messages.map((m) => `<div class="msg ${esc(m.kind)}">
      ${m.kind === "system" ? `<div class="body">${esc(m.body)}</div>` : `<div class="meta">${m.kind === "note" ? "🔒 Internal note · " : ""}<b>${esc(m.kind === "customer" ? (c.requesterName || "Visitor") : nameOf(m.author))}</b> · ${when(m.at)}</div>${m.body ? `<div class="body">${esc(m.body)}</div>` : ""}${m.attachments?.length ? `<div class="atts">${attachmentsHtml(c.id, m)}</div>` : ""}`}</div>`).join("")}
      ${c.rating !== "0" ? `<div class="msg system"><div class="body">Customer rated this ${c.rating === "2" ? "👍 good" : "👎 bad"}${c.ratingComment ? `: “${esc(c.ratingComment)}”` : ""}</div></div>` : ""}</div>
    <div class="typing" id="typing" hidden></div>
    <form class="compose" id="compose">
      <div class="tabs"><button type="button" data-tab="reply" class="on">Reply to customer</button><button type="button" data-tab="note">Internal note</button>
        <span class="grow"></span>${macros.length ? `<select id="macro"><option value="">Insert saved reply…</option>${macros.map((m) => `<option>${esc(m)}</option>`).join("")}</select>` : ""}</div>
      <textarea id="reply" placeholder="Write a reply… (Ctrl+Enter sends)"></textarea>
      <div class="files" id="files">${filesHtml()}</div>
      <div class="row"><label class="btn attach" title="Attach files (up to 16 MB each)"><input type="file" id="attach" multiple hidden>📎 Attach</label>
        <span class="muted small" id="hint">The customer sees this in the widget.</span><span class="grow"></span>
        <button class="btn" type="submit" data-status="">Send</button>
        <button class="btn primary" type="submit" data-status="pending" id="send-pending">Send · pending</button>
        <button class="btn green" type="submit" data-status="solved" id="send-solved">Send · solved</button></div>
    </form></section>`;
}
const filesHtml = () => replyFiles.map((f, i) => `<span class="chip">📎 ${esc(f.name)} <small>${size(f.size)}</small><button type="button" data-unfile="${i}" aria-label="Remove">×</button></span>`).join("");

function infoHtml(t, cust, suggestions) {
  const c = t.conversation;
  const cv = cust?.[0];
  return `<aside class="info">
    <h4>Suggested answers</h4>
    ${suggestions.length ? `<div class="sugg">${suggestions.map((s) => `<div class="s">
        <div class="st"><b>${esc(s.article.title)}</b>${s.article.published ? "" : ' <span class="pill">draft</span>'}</div>
        <div class="small muted">matches ${s.matched.map((w) => `<i>${esc(w)}</i>`).join(", ")}</div>
        <div class="sb"><button class="btn small" data-draft="${esc(s.article.id)}">Use as draft</button>${s.article.published ? `<button class="btn small" data-link="${esc(s.article.id)}">Send the article</button>` : ""}</div></div>`).join("")}</div>`
      : '<p class="small muted">Nothing in the knowledge base matches the customer\'s latest message.</p>'}
    <h4>Customer</h4>
    <div class="kv"><span>Name</span><span>${esc(c.requesterName || "—")}</span><span>Email</span><span>${esc(c.requesterEmail || "—")}</span>
      ${cv ? `<span>Identity</span><span>${cv.verified ? `<span class="pill verified">✓ verified</span> ${esc(cv.userId || "")}` : '<span class="muted">not verified</span>'}</span>
      <span>First seen</span><span>${when(cv.firstSeen)}</span><span>Last seen</span><span>${ago(cv.lastSeen)} ago</span>` : "<span>Source</span><span>created by an agent</span>"}</div>
    <h4>Conversation</h4>
    <div class="kv"><span>Channel</span><span>${c.kind === "chat" ? "Live chat" : "Ticket"}</span><span>Created</span><span>${when(c.createdAt)}</span>
      <span>First reply</span><span>${c.firstResponseAt !== "0" ? `${Math.round((c.firstResponseAt - c.createdAt) / 60000)} min` : breached(c) ? '<span class="pill breach">overdue</span>' : `due ${when(c.dueAt)}`}</span></div>
    <h4>Tags</h4>
    <form id="tags"><input name="t" value="${esc(c.tags.join(", "))}" placeholder="billing, bug" style="width:100%"></form>
    ${cust && cust[1].length > 1 ? `<h4>Other conversations</h4><ul>${cust[1].filter((o) => o.id !== c.id).map((o) => `<li><a href="#/all/${o.id}">#${o.id} ${esc(o.subject)} <span class="pill st-${o.status}">${o.status}</span></a></li>`).join("")}</ul>` : ""}
  </aside>`;
}

// An attachment's bytes come as a streamed view (agents always get them).
async function fileOf(key, mime) {
  if (!urls.has(key)) {
    const [id, seq, n] = key.split("/");
    urls.set(key, URL.createObjectURL(await be.file("attachment", { id, seq, n }, mime)));
  }
  return urls.get(key);
}
function loadImages() {
  document.querySelectorAll("img[data-src]").forEach(async (img) => {
    try { img.src = await fileOf(img.dataset.src, img.dataset.mime); } catch { img.alt = "image unavailable"; }
  });
}

function wireThread(t, suggestions) {
  const c = t.conversation;
  let note = false;
  const form = $("#compose");
  form.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => {
    note = b.dataset.tab === "note";
    form.classList.toggle("note", note);
    form.querySelectorAll("[data-tab]").forEach((x) => x.classList.toggle("on", x === b));
    $("#hint").textContent = note ? "Only agents see notes." : "The customer sees this in the widget.";
    $("#send-pending").hidden = $("#send-solved").hidden = note;
  }));
  $("#macro") && ($("#macro").onchange = (e) => { if (e.target.value) { $("#reply").value += settings.macros[e.target.value]; e.target.value = ""; $("#reply").focus(); } });
  let lastTyping = 0;
  $("#reply").oninput = () => {
    if (!$("#reply").value.trim()) return;
    // Other agents see it through presence, which costs nothing in the log.
    publishHere.lastKey = Date.now();
    publishHere(c.id, note ? "note" : "reply");
    // The customer sees a reply being written only through the desk: a log entry, so at most
    // one every 4 s, and never for a note.
    if (!note && Date.now() - lastTyping > 4000) { lastTyping = Date.now(); call("typing", { id: String(c.id) }).catch(() => {}); }
  };
  $("#reply").onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) form.requestSubmit(); };
  const wireFiles = () => document.querySelectorAll("[data-unfile]").forEach((b) => (b.onclick = () => { replyFiles.splice(Number(b.dataset.unfile), 1); $("#files").innerHTML = filesHtml(); wireFiles(); }));
  $("#attach").onchange = (e) => { replyFiles.push(...e.target.files); e.target.value = ""; $("#files").innerHTML = filesHtml(); wireFiles(); };
  wireFiles();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = $("#reply").value.trim();
    if (!body && !replyFiles.length) return;
    const status = e.submitter?.dataset.status || null;
    form.querySelectorAll("button[type=submit]").forEach((b) => (b.disabled = true));
    try {
      // Agents' files are blobs of the app, uploaded first; the reply names them.
      const attachments = [];
      for (const f of replyFiles) {
        if (f.size > 16 * 1048576) throw new Error(`${f.name} is over 16 MB`);
        attachments.push({ blob: await be.upload(f), name: f.name });
      }
      await call("reply", { id: String(c.id), body, note, status: note ? null : status || null, attachments });
      $("#reply").value = "";
      replyFiles = [];
      route(true);
    } catch (err) { toast(err.message); form.querySelectorAll("button[type=submit]").forEach((b) => (b.disabled = false)); }
  };
  const upd = (args) => call("update", { id: String(c.id), status: null, priority: null, assignee: null, ...args }).then(() => route(true)).catch((e) => toast(e.message));
  $("#st").onchange = (e) => upd({ status: e.target.value });
  $("#pr").onchange = (e) => upd({ priority: e.target.value });
  $("#as").onchange = (e) => upd({ assignee: e.target.value });
  $("#tags").onsubmit = async (e) => {
    e.preventDefault();
    await call("setTags", { id: String(c.id), tags: new FormData(e.target).get("t").split(",") });
    route(true);
  };
  const byId = (id) => suggestions.find((s) => String(s.article.id) === String(id))?.article;
  document.querySelectorAll("[data-draft]").forEach((b) => (b.onclick = () => {
    const a = byId(b.dataset.draft);
    $("#reply").value = `${$("#reply").value ? `${$("#reply").value}\n\n` : ""}${a.body}`;
    $("#reply").focus();
  }));
  document.querySelectorAll("[data-link]").forEach((b) => (b.onclick = () => {
    const a = byId(b.dataset.link);
    $("#reply").value = `${$("#reply").value ? `${$("#reply").value}\n\n` : ""}This article should help: ${a.title} [article:${a.id}]`;
    $("#reply").focus();
  }));
  document.querySelectorAll("[data-att]").forEach((b) => (b.onclick = async () => {
    const url = await fileOf(b.dataset.att, b.dataset.mime).catch((e) => toast(e.message));
    if (!url) return;
    const a = document.createElement("a");
    a.href = url; a.download = b.dataset.name; document.body.append(a); a.click(); a.remove();
  }));
}

// ---------------------------------------------------------------- knowledge base

async function pageKb(id) {
  const gen = routeSeq;
  await navCounts();
  const list = await view("articles", {});
  if (stale(gen)) return;
  const cur = id === "new" ? { id: null, title: "", body: "", category: "", published: true } : list.find((a) => String(a.id) === String(id));
  const cats = [...new Set(list.map((a) => a.category || "General"))];
  $("#main").className = "";
  $("#main").innerHTML = `<div class="page kb"><h2>Knowledge base</h2>
    <p class="muted">Published articles appear in the widget's help center, are suggested to customers while they write, and to you next to every conversation. Drafts are for agents only.</p>
    <div class="kbgrid"><div class="box kblist"><div class="row"><a class="btn primary" href="#/kb/new">New article</a></div>
      ${cats.map((cat) => `<h4>${esc(cat)}</h4>${list.filter((a) => (a.category || "General") === cat).map((a) => `<a class="ka ${String(a.id) === String(id) ? "on" : ""}" href="#/kb/${a.id}">${esc(a.title)}${a.published ? "" : ' <span class="pill">draft</span>'}<span class="small muted">👍 ${a.helpful} · 👎 ${a.unhelpful}</span></a>`).join("")}`).join("") || '<p class="muted">No articles yet.</p>'}</div>
    ${cur ? `<form class="box" id="af"><h3>${cur.id ? "Edit article" : "New article"}</h3>
      <div class="row"><label>Title</label><input type="text" name="title" value="${esc(cur.title)}" required></div>
      <div class="row"><label>Category</label><input type="text" name="category" value="${esc(cur.category)}" list="cats"><datalist id="cats">${cats.map((c) => `<option>${esc(c)}</option>`).join("")}</datalist></div>
      <div class="row"><label>Body</label><textarea name="body" rows="14" required>${esc(cur.body)}</textarea></div>
      <div class="row"><label>Published</label><input type="checkbox" name="published" ${cur.published ? "checked" : ""}> <span class="small muted">visible to customers</span></div>
      <div class="row">${cur.id ? '<button type="button" class="btn" id="adel">Delete</button>' : ""}<span class="grow"></span><button class="btn primary">Save</button></div></form>`
      : '<div class="box"><p class="muted">Pick an article, or write a new one.</p></div>'}</div></div>`;
  if (!cur) return;
  $("#af").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const nid = await call("saveArticle", { id: cur.id ? String(cur.id) : null, title: f.get("title"), body: f.get("body"), category: f.get("category"), published: f.get("published") === "on" });
      toast("Saved");
      location.hash = `#/kb/${nid}`;
      if (String(nid) === String(id)) pageKb(id);
    } catch (err) { toast(err.message); }
  };
  $("#adel") && ($("#adel").onclick = async () => { if (confirm("Delete this article?")) { await call("deleteArticle", { id: String(cur.id) }); location.hash = "#/kb"; } });
}

// ---------------------------------------------------------------- new ticket, reports, settings

async function pageNewTicket() {
  const gen = routeSeq;
  await navCounts();
  if (stale(gen)) return;
  $("#main").className = "";
  $("#main").innerHTML = `<div class="page"><h2>New ticket</h2><p class="muted">For a customer who reached you another way (phone, email). The description is kept as an internal note.</p>
    <form class="box" id="nt"><div class="row"><label>Customer name</label><input type="text" name="name"></div>
      <div class="row"><label>Customer email</label><input type="text" name="email"></div>
      <div class="row"><label>Subject</label><input type="text" name="subject" required></div>
      <div class="row"><label>Description</label><textarea name="body" rows="5" required></textarea></div>
      <div class="row"><span class="grow"></span><button class="btn primary">Create ticket</button></div></form></div>`;
  $("#nt").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const id = await call("createTicket", Object.fromEntries(new FormData(e.target)));
      location.hash = `#/all/${id}`;
    } catch (err) { toast(err.message); }
  };
}

async function pageReports() {
  const gen = routeSeq;
  const s = await view("stats", { days: 14 });
  if (stale(gen)) return;
  nav({ ...s.counts });
  const days = Object.entries(s.createdPerDay);
  const max = Math.max(1, ...days.map(([, n]) => n));
  const W = 560, H = 120, bw = W / Math.max(1, days.length);
  const chart = `<svg class="chart" viewBox="0 0 ${W} ${H + 16}" width="100%">${days.map(([d, n], i) => `<rect x="${i * bw + 3}" y="${H - (n / max) * H}" width="${bw - 6}" height="${(n / max) * H || 1}" rx="2"><title>${d}: ${n}</title></rect>
    ${i % 2 === 0 ? `<text x="${i * bw + bw / 2}" y="${H + 12}" text-anchor="middle">${d.slice(5)}</text>` : ""}`).join("")}</svg>`;
  const csat = s.rated ? `${Math.round((100 * s.ratedGood) / s.rated)}%` : "—";
  const mins = (m) => (m == null ? "—" : m < 60 ? `${m} min` : `${(m / 60).toFixed(1)} h`);
  $("#main").className = "";
  $("#main").innerHTML = `<div class="page"><h2>Reports</h2>
    <div class="cards">
      ${[["Open", s.counts.open], ["Pending", s.counts.pending], ["Solved", s.counts.solved], ["Median first reply", mins(s.medianFirstResponseMinutes)],
        ["Median resolution", mins(s.medianResolutionMinutes)], ["Satisfaction", `${csat} <span class="small muted">(${s.rated} rated)</span>`], ["SLA breaches", s.slaBreaches]]
        .map(([k, v]) => `<div class="card"><div class="v">${v}</div><div class="k">${k}</div></div>`).join("")}</div>
    <div class="box"><h3>New conversations, last 14 days</h3>${chart}</div>
    <div class="box"><h3>Assigned per agent</h3>${Object.entries(s.byAgent).map(([a, n]) => `<div class="row"><label title="${esc(a)}">${esc(nameOf(a))}</label><b>${n}</b></div>`).join("") || '<span class="muted">No assignments yet.</span>'}</div></div>`;
}

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const mins = (s) => { const [h, m] = String(s).split(":").map(Number); return h * 60 + (m || 0); };

async function pageSettings() {
  const gen = routeSeq;
  settings = await view("settings", {});
  await navCounts();
  if (stale(gen)) return;
  const w = settings.widget, dis = settings.admin ? "" : "disabled", hours = settings.hours;
  const win = (d) => hours.windows.find((x) => x.day === d);
  $("#main").className = "";
  $("#main").innerHTML = `<div class="page"><h2>Settings</h2>
    ${settings.admin ? "" : `<p class="muted">Only the organization's admins change the widget, hours, targets and identity verification. You are <b>${esc(nameOf(settings.me))}</b>.</p>`}
    <form class="box" id="nf"><h3>You</h3>
      <div class="row"><label>Your name</label><input type="text" name="name" value="${esc(settings.names[settings.me] || "")}" placeholder="what customers see, e.g. Sam"><button class="btn">Save</button></div>
      <p class="small muted">Customers see this name on your replies and when you're typing. Without one they see ${esc(settings.me.length > 20 ? "“Support”" : `“${settings.me.split(/[@. ]/)[0]}”`)}.</p></form>
    <form class="box" id="wf"><h3>Widget</h3>
      <div class="row"><label>Title</label><input type="text" name="title" value="${esc(w.title)}" ${dis}></div>
      <div class="row"><label>Greeting</label><input type="text" name="greeting" value="${esc(w.greeting)}" ${dis}></div>
      <div class="row"><label>Away message</label><input type="text" name="offlineMessage" value="${esc(w.offlineMessage)}" ${dis}></div>
      <div class="row"><label>Color</label><input type="color" name="color" value="${esc(w.color)}" ${dis}></div>
      <div class="row"><label>Ask for an email</label><input type="checkbox" name="requireEmail" ${w.requireEmail ? "checked" : ""} ${dis}> <span class="small muted">before a chat starts</span></div>
      <div class="row"><span class="grow"></span><button class="btn primary" ${dis}>Save widget</button></div></form>
    <form class="box" id="hf"><h3>Business hours</h3>
      <p class="small muted">Outside these hours the widget shows the away message and when you're back, even if an agent is marked available. Customers can still write.</p>
      <div class="row"><label>Use business hours</label><input type="checkbox" name="enabled" ${hours.enabled ? "checked" : ""} ${dis}></div>
      <div class="row"><label>Time zone</label><select name="offset" ${dis}>${Array.from({ length: 105 }, (_, i) => (i - 48) * 15).filter((m) => m % 30 === 0 || [345, 525, 765, 825].includes(Math.abs(m)))
        .map((m) => `<option value="${m}" ${m === hours.utcOffsetMinutes ? "selected" : ""}>UTC${m < 0 ? "−" : "+"}${hhmm(Math.abs(m))}</option>`).join("")}</select>
        <span class="small muted">your browser: UTC${-new Date().getTimezoneOffset() < 0 ? "−" : "+"}${hhmm(Math.abs(new Date().getTimezoneOffset()))}</span></div>
      ${DAYS.map((d, i) => { const x = win(i); return `<div class="row day"><label>${d}</label><input type="checkbox" name="on${i}" ${x ? "checked" : ""} ${dis}>
        <input type="time" name="open${i}" value="${hhmm(x?.open ?? 540)}" ${dis}> – <input type="time" name="close${i}" value="${x?.close === 1440 ? "23:59" : hhmm(x?.close ?? 1020)}" ${dis}></div>`; }).join("")}
      <div class="row"><span class="grow"></span><button class="btn primary" ${dis}>Save hours</button></div></form>
    <div class="box"><h3>Put the widget on your website</h3>
      <p class="small muted">Visitors reach this desk through a public link: anyone holding it may call the desk's customer methods, nothing else, and each visitor only ever sees their own conversations.</p>
      <div class="row"><button class="btn" id="mk" ${dis}>Create a public link and embed code</button></div><div id="embed"></div></div>
    <div class="box" id="eg"><h3>Files for customers</h3>
      <p class="small muted">Customers download the files agents attach only while <b>bytes egress</b> is on: the release declares it, and the desk's owner or an admin switches it on with a passkey. It is off on every new desk. Agents always get files.</p>
      <div class="row"><label>Status</label><b id="egs">…</b><span class="grow"></span><button class="btn" id="egb" hidden></button></div></div>
    <form class="box" id="sla"><h3>First-response targets (minutes)</h3>
      ${["urgent", "high", "normal", "low"].map((p) => `<div class="row"><label>${p}</label><input type="number" min="1" name="${p}" value="${settings.sla[p]}" ${dis}></div>`).join("")}
      <div class="row"><span class="grow"></span><button class="btn primary" ${dis}>Save targets</button></div></form>
    <form class="box" id="idv"><h3>Identity verification</h3>
      <p class="small muted">Your server signs a signed-in user's id with this secret, <code>HMAC-SHA256(secret, userId)</code>, and the page passes it to <code>MeroSupport.identify({ userId, name, email, hash })</code>. Agents then see the customer as verified, and their name and email come from you. The secret is write-only: nobody reads it back, and only attested nodes hold it.</p>
      <div class="row"><label>Status</label><b>${settings.identityVerification ? "On" : "Off"}</b></div>
      <div class="row"><label>New secret</label><input type="text" name="secret" placeholder="at least 16 characters; empty turns it off" ${dis}><button class="btn" ${dis}>Set</button></div></form>
    <div class="box"><h3>Saved replies</h3>
      ${Object.entries(settings.macros).map(([k, v]) => `<div class="row"><label>${esc(k)}</label><span class="grow small">${esc(v)}</span><button class="btn" data-del="${esc(k)}">Delete</button></div>`).join("")}
      <form id="mf" class="row"><input type="text" name="name" placeholder="Name" style="max-width:160px"><input type="text" name="text" placeholder="Text"><button class="btn">Add</button></form></div>
    <div class="box"><h3>Agents taking chats</h3><p>${settings.available.map((a) => esc(nameOf(a))).join(", ") || '<span class="muted">Nobody: new chats wait unassigned, and the widget shows the away message.</span>'}</p></div></div>`;
  const act = (p) => p.then(() => { toast("Saved"); pageSettings(); }).catch((e) => toast(e.message));
  $("#nf").onsubmit = (e) => { e.preventDefault(); act(call("setMyName", { name: new FormData(e.target).get("name") })); };
  $("#wf").onsubmit = (e) => { e.preventDefault(); const f = new FormData(e.target); act(call("setWidget", { config: { title: f.get("title"), greeting: f.get("greeting"), offlineMessage: f.get("offlineMessage"), color: f.get("color"), requireEmail: f.get("requireEmail") === "on" } })); };
  $("#hf").onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const windows = DAYS.map((_, i) => i).filter((i) => f.get(`on${i}`) === "on").map((i) => {
      const close = f.get(`close${i}`) === "23:59" ? 1440 : mins(f.get(`close${i}`));
      return { day: i, open: mins(f.get(`open${i}`)), close };
    });
    act(call("setHours", { hours: { enabled: f.get("enabled") === "on", utcOffsetMinutes: Number(f.get("offset")), windows } }));
  };
  $("#sla").onsubmit = (e) => { e.preventDefault(); const f = new FormData(e.target); act(call("setSla", { sla: Object.fromEntries(["low", "normal", "high", "urgent"].map((p) => [p, Number(f.get(p))])) })); };
  $("#idv").onsubmit = (e) => { e.preventDefault(); act(call("setIdentitySecret", { secret: new FormData(e.target).get("secret") })); };
  $("#mf").onsubmit = (e) => { e.preventDefault(); const f = new FormData(e.target); act(call("setMacro", { name: f.get("name"), text: f.get("text") })); };
  document.querySelectorAll("[data-del]").forEach((b) => (b.onclick = () => act(call("setMacro", { name: b.dataset.del, text: "" }))));
  be.egress().then((e) => {
    $("#egs").textContent = e.on ? "On: customers download files" : e.declared === false ? "Not declared by this release" : "Off: customers cannot download files";
    if (be.setEgress && e.canChange && e.declared !== false) {
      $("#egb").hidden = false;
      $("#egb").textContent = e.on ? "Turn off" : "Turn on";
      $("#egb").onclick = () => be.setEgress(!e.on).then(() => { toast("Saved"); pageSettings(); }).catch((err) => toast(err.message));
    }
  }).catch((err) => { $("#egs").textContent = `Unknown (${err.message})`; });
  $("#mk").onclick = async () => {
    try {
      const token = await be.createPublicLink();
      const loader = new URL("../widget/widget.js", location.href).href;
      $("#embed").innerHTML = `<p class="small">Paste before <code>&lt;/body&gt;</code> on every page (the token is shown once):</p>
        <pre class="code">${esc(`<script src="${loader}" data-desk="${be.desk}" data-link="${token}" async></script>`)}</pre>`;
    } catch (e) { $("#embed").innerHTML = `<p class="small err">${esc(e.message)}</p>`; }
  };
}

boot().catch((e) => { $("#main").innerHTML = `<div class="empty">Cannot reach the desk: ${esc(e.message)}</div>`; });
