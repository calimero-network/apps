import type {
  ActionDef,
  ActionInput,
  ActionSetView,
  AiView,
  AppCount,
  Ask,
  Attachment,
  CheckpointInput,
  CheckpointView,
  FeedItem,
  FeedPage,
  LensView,
  NotificationInput,
  PolicyView,
  RuleProposalView,
  RuleView,
  SettingsView,
  Step,
  TurnStep,
  Verdict,
} from "./hyperfeedTypes";
import { PAGE_SIZE, type ActionMode, type AgentMode, type Decision, type FeedBackend, type Filter, type NotificationMode } from "./backend";
import { MAX_ATTACHMENTS, refuseImage, type BlobStore } from "./attachments";
import { mergeWatchInput, moveWatch, newWatch } from "./watches";
import { replySubject, splitSubject } from "./subject";
import type {
  AccessView,
  AgentAccountView,
  AgentRuleView,
  AssignmentView,
  AutorunView,
  Folder,
  LinkView,
  PrInput,
  PrView,
  ReachLine,
  ReachView,
  SituationInput,
  SituationView,
  WatchInput,
  WatchView,
} from "./hyperfeedTypes";
import chatLens from "./lens/fixtures/chat.json";
import voteLens from "./lens/fixtures/vote.json";
import chatActions from "./actions/fixtures/chat.json";
import docsActions from "./actions/fixtures/docs.json";
import calendarActions from "./actions/fixtures/calendar.json";
import sheetsActions from "./actions/fixtures/sheets.json";
import issuesActions from "./actions/fixtures/issues.json";
import crmActions from "./actions/fixtures/crm.json";
import signActions from "./actions/fixtures/sign.json";
import passActions from "./actions/fixtures/pass.json";
import nodeActions from "./actions/fixtures/node.json";

/**
 * The Hyperfeed contract's rules, in memory, so the app can be tried without a
 * node. It answers every call the way `logic/src/lib.rs` does — the same
 * verdicts, status transitions, chains, asks and refusals — and `demo.test.ts`
 * holds it to the cases the contract's own tests assert.
 *
 * It also plays the agent: an approval, a retry, an undo or an answer is
 * carried out a moment later, the way a real agent watching the feed would
 * report back with `complete_action` or `complete_answer`.
 */

const GUARDS: [string, boolean][] = [
  ["sign", true],
  ["money", true],
  ["new_contact", true],
  ["delete", true],
  ["invite", false],
  ["secret", false],
];

export const NO_ASK: Ask = { kind: "", prompt: "", options: [], draft: "" };

/** The contract's limits on a message, a long one with a headline, a headline and a title. */
const MAX_MESSAGE = 2_000;
const MAX_LONG_MESSAGE = 32_000;
const MAX_HEADLINE = 80;
const MAX_TITLE = 200;
/** How private a message of yours is, as the contract's `MESSAGE_MODES`. */
const MESSAGE_MODES = ["private", "public"];

/** The contract's `check_message`: the headline to keep, or "" for none. A headline lets the text run long. */
function checkMessage(text: string, headline = ""): string {
  const h = headline.trim();
  if (h && [...h].length > MAX_HEADLINE) throw new Error(`headline is ${[...h].length} characters, limit is ${MAX_HEADLINE}`);
  if (/[\r\n]/.test(h)) throw new Error("headline must be one line");
  const max = h ? MAX_LONG_MESSAGE : MAX_MESSAGE;
  if (new TextEncoder().encode(text).length > max) throw new Error(`text is longer than ${max} bytes`);
  return h;
}

/** A message's first line, cut to a title's length (the contract's `headline`). */
export function headline(text: string): string {
  const line = (text.split("\n")[0] ?? "").trim();
  return line.length <= MAX_TITLE ? line : `${line.slice(0, MAX_TITLE - 1)}…`;
}

type Listener = () => void;

const MINUTE = 60_000;
/** Mirrors the contract's `SESSION_GRANT` and `GRANT_WINDOW_MS`. */
const SESSION_GRANT = "Allow for this session";
/** The note on a message whose turn you stopped, as the contract writes it. */
export const STOPPED_BY_YOU = "Stopped by you";
const GRANT_WINDOW_MS = 12 * 60 * MINUTE;

const CHANGED_SINCE = "your agent changed this since you were shown it: look at it again";

export class DemoBackend implements FeedBackend {
  readonly kind = "demo" as const;
  private items = new Map<string, FeedItem>();
  /** Notifications' "flagged" bit, which `needs_you` is derived from. */
  private flagged = new Map<string, boolean>();
  /** Breaches you have not kept yet (an item's `breach` is what is shown). */
  private breaches = new Map<string, string>();
  private policies = new Map<string, PolicyView>();
  private guards = new Map<string, boolean>();
  private paused = false;
  /** Your standing rules, oldest first, and the ones the pretend agent suggested. Nothing is seeded. */
  private rules: RuleView[] = [];
  /** Your rules for one agent only, oldest first. */
  private agentRules: AgentRuleView[] = [];
  private agentAccounts: AgentAccountView[] = [];
  /** What each agent may reach, and what each reported it can, by agent name. */
  private access = new Map<string, AccessView>();
  private reach = new Map<string, ReachView>();
  private assignments = new Map<string, AssignmentView>();
  private ruleProposals: RuleProposalView[] = [];
  /** Chains put away: the chain's latest activity then, and when "later" brings it back (0: never). */
  private archivedChains = new Map<string, { at: number; until: number }>();
  private lensRows = new Map<string, LensView>();
  /** Each app version's actions, by `<app>@<application id>`, and your setting for each action, by `<app>/<action>`. */
  private actionRows = new Map<string, ActionSetView>();
  private actionModes = new Map<string, ActionMode>();
  /** The chain that last touched each subject, by its key; see `subject.ts`. */
  private subjectChains = new Map<string, string>();
  /** What the feed sent into other apps, newest last: the demo's stand-in for them. */
  readonly sent: { contextId: string; method: string; args: Record<string, unknown> }[] = [];
  private listeners = new Set<Listener>();
  private nextId = 1;
  private clock = 0;

  constructor(
    seed = true,
    /** How long the pretend agent takes to carry out a decision. 0 = never. */
    private readonly agentDelayMs = 1_400,
    private readonly now: () => number = () => Date.now(),
  ) {
    if (seed) this.seed();
    if (seed) this.seedLenses();
    if (seed) this.seedActions();
  }

  /** Called whenever the feed changes, as a node's event stream would. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    for (const l of this.listeners) l();
  }

  /** Strictly increasing, like the contract's `next_at`. */
  private tick(at = this.now()): number {
    this.clock = Math.max(this.clock + 1, at);
    return this.clock;
  }

  // ── rules (mirrors `Hyperfeed::verdict`) ──────────────────────────────────

  private policy(app: string): PolicyView {
    return this.policies.get(app) ?? { app, agent: "ask", notifications: "feed" };
  }

  private guardOn(category: string): boolean {
    if (!category) return false;
    return this.guards.get(category) ?? GUARDS.find(([name]) => name === category)?.[1] ?? false;
  }

  /** Mirrors `Hyperfeed::resolve_call`: what a call is, once the app's approved actions have had their say. */
  private resolveCall(app: string, method: string, category: string, writes: boolean): Resolved {
    const said: Resolved = { category, writes, mode: "", uncovered: false };
    if (!method) return said;
    const set = this.activeSet(app);
    if (!set) return said;
    const action = set.actions.find((a) => a.methods.includes(method));
    // Nobody described it, so nothing says it only reads.
    if (!action) return { ...said, writes: true, uncovered: true };
    return {
      // The action's guard when it names one; otherwise the agent's stands.
      category: action.category || category,
      writes: action.writes,
      action,
      mode: this.actionModes.get(`${app}/${action.id}`) ?? "",
      uncovered: false,
    };
  }

  /** The app's set in force: its newest approved one. */
  private activeSet(app: string): ActionSetView | undefined {
    let best: ActionSetView | undefined;
    for (const s of this.actionRows.values()) {
      if (s.app === app && s.status === "approved" && (!best || s.updated_at > best.updated_at)) best = s;
    }
    return best;
  }

  /** `method`: the app method the call makes; the app's approved actions then decide what it is. */
  verdict(app: string, category: string, writes: boolean, method = ""): Verdict {
    return this.verdictFor(app, this.resolveCall(app, method, category, writes));
  }

  /** Mirrors `Hyperfeed::verdict_for`. */
  private verdictFor(app: string, call: Resolved): Verdict {
    const mode = this.policy(app).agent;
    const label = call.action?.label;
    const answer = (decision: string, reason: string): Verdict => ({ decision, reason });
    if (mode === "off") return answer("refuse", `your agent is off in ${app}`);
    if (label && call.mode === "off") return answer("refuse", `you turned off "${label}" in ${app}`);
    // A guard covers reads too: "Reading a secret" is about nothing else.
    if (!call.writes && this.guardOn(call.category)) return answer("ask", `"${call.category}" always needs you`);
    if (!call.writes) return answer("act", `reading in ${app} is allowed`);
    if (mode === "read") return answer("refuse", `your agent may only read in ${app}`);
    if (this.paused) return answer("ask", "your agent is paused");
    if (this.guardOn(call.category)) return answer("ask", `"${call.category}" always needs you`);
    if (call.uncovered) return answer("ask", `this isn't one of ${app}'s actions yet`);
    if (label && call.mode === "ask") return answer("ask", `"${label}" asks first in ${app}`);
    if (label && call.mode === "act") return answer("act", `you let your agent "${label}" in ${app}`);
    if (mode === "ask") return answer("ask", `your agent asks first in ${app}`);
    return answer("act", `your agent may act in ${app}`);
  }

  /**
   * Mirrors `Hyperfeed::granted`: a session you allowed in this app, for the
   * same action when the app has actions, where only a mode asked for you.
   */
  private granted(grant: string, app: string, call: Resolved): boolean {
    if (!grant || this.policy(app).agent === "off" || call.mode === "off" || call.uncovered || this.paused || this.guardOn(call.category)) return false;
    const proposal = this.items.get(grant);
    if (proposal?.kind !== "action" || proposal.app !== app) return false;
    if (call.action && this.resolveCall(app, proposal.method, "", true).action?.id !== call.action.id) return false;
    const now = this.now();
    return proposal.history.some((s) => s.status === "approved" && s.note === SESSION_GRANT && now - s.at <= GRANT_WINDOW_MS);
  }

  private needsYou(item: FeedItem): boolean {
    // In a conversation, only your agent's open question needs you.
    // A question a newer one replaced no longer waits on you.
    if (item.kind === "message") return item.from === "agent" && item.status === "asked" && !item.superseded_by;
    if (item.kind === "notification") {
      if (item.ask.kind) return (item.status === "received" && !item.superseded_by) || item.status === "failed";
      return (this.flagged.get(item.id) ?? false) && !item.seen;
    }
    return item.status === "pending" || item.status === "failed" || item.breach !== "";
  }

  private settledByYou(item: FeedItem): boolean {
    if (item.kind !== "notification") return false;
    if (item.ask.kind) return item.status === "answered" || item.status === "delivered";
    return (this.flagged.get(item.id) ?? false) && item.seen;
  }

  /** Store a row, deriving what the contract derives from its history. */
  private put(item: FeedItem): FeedItem {
    const last = item.history[item.history.length - 1]!;
    const stored: FeedItem = {
      ...item,
      breach: this.breaches.get(item.id) ?? "",
      status: last.status,
      status_at: last.at,
      note: last.note,
      chain_len: 1,
      chain_at: last.at,
    };
    stored.needs_you = this.needsYou(stored);
    stored.settled_by_you = this.settledByYou(stored);
    // A step shows only while the message is being worked on.
    if (stored.kind === "message" && stored.status !== "thinking") {
      stored.doing = "";
      stored.doing_at = 0;
      // The steps stay with the message; the answer replaces the draft.
      stored.draft = "";
    }
    this.items.set(stored.id, stored);
    return copy(stored);
  }

  private get(id: string, kind: FeedItem["kind"]): FeedItem {
    const item = this.items.get(id);
    if (!item || item.kind !== kind) throw new Error(`no ${kind} ${id}`);
    return item;
  }

  private step(item: FeedItem, status: string, note = ""): FeedItem {
    const at = this.tick();
    return this.put({ ...item, history: [...item.history, { status, note, at }] });
  }

  private static checkAnswer(ask: Ask, answer: string): string {
    switch (ask.kind) {
      case "choose":
        if (!ask.options.includes(answer)) throw new Error(`answer must be one of ${ask.options.join(", ")}`);
        return answer;
      case "reply":
        if (!answer.trim()) throw new Error("answer must not be empty");
        return answer;
      default:
        if (answer) throw new Error("this takes no answer");
        return "";
    }
  }

  // ── FeedBackend ────────────────────────────────────────────────────────────

  private visible(includeMuted: boolean): FeedItem[] {
    const muted = new Set([...this.policies.values()].filter((p) => p.notifications === "mute").map((p) => p.app));
    return [...this.items.values()].filter((i) => includeMuted || i.kind === "action" || !muted.has(i.app));
  }

  async feed(filter: Filter, appKey: string): Promise<FeedPage> {
    const chains = new Map<string, FeedItem[]>();
    for (const i of this.visible(false)) chains.set(i.chain, [...(chains.get(i.chain) ?? []), i]);

    const counts = { all: 0, agent: 0, notifications: 0, needs_you: 0, archived: 0 };
    const apps = new Map<string, number>();
    const rows: { lead: FeedItem; action: boolean; notification: boolean; apps: Set<string> }[] = [];
    for (const items of chains.values()) {
      const byTime = (a: FeedItem, b: FeedItem) => a.at - b.at || (a.id < b.id ? -1 : 1);
      const sorted = [...items].sort(byTime);
      const needing = sorted.filter((i) => i.needs_you);
      const running = sorted.filter(underway);
      const lead = copy(needing[needing.length - 1] ?? running[running.length - 1] ?? sorted[sorted.length - 1]!);
      lead.chain_len = items.length;
      lead.chain_at = Math.max(...items.map((i) => i.chain_at));
      lead.needs_you = needing.length > 0;
      lead.settled_by_you = !lead.needs_you && sorted.some((i) => i.settled_by_you);
      const chainApps = new Set(items.map((i) => i.app).filter(Boolean));
      // A conversation with your agent counts as agent activity.
      const action = items.some((i) => i.kind === "action" || i.kind === "message");
      const notification = items.some((i) => i.kind === "notification");
      const put = this.archivedChains.get(lead.chain);
      const archived = Boolean(put && lead.chain_at <= put.at && (put.until === 0 || this.now() < put.until));
      counts.archived += archived ? 1 : 0;
      if (archived !== (filter === "archived")) continue;
      if (archived) {
        rows.push({ lead, action, notification, apps: chainApps });
        continue;
      }
      counts.all += 1;
      counts.agent += action ? 1 : 0;
      counts.notifications += notification ? 1 : 0;
      counts.needs_you += lead.needs_you ? 1 : 0;
      for (const a of chainApps) apps.set(a, (apps.get(a) ?? 0) + 1);
      rows.push({ lead, action, notification, apps: chainApps });
    }
    const items = rows
      .filter((r) =>
        filter === "agent" ? r.action : filter === "notifications" ? r.notification : filter === "needs_you" ? r.lead.needs_you : true,
      )
      .filter((r) => !appKey || r.apps.has(appKey))
      .map((r) => r.lead)
      .sort((a, b) => b.chain_at - a.chain_at || (b.chain < a.chain ? -1 : 1));
    const appCounts: AppCount[] = [...apps.entries()]
      .map(([app, count]) => ({ app, count }))
      .sort((a, b) => b.count - a.count || a.app.localeCompare(b.app));
    return {
      items: items.slice(0, PAGE_SIZE),
      counts,
      apps: appCounts,
      next_before: items.length > PAGE_SIZE ? (items[PAGE_SIZE - 1]?.chain_at ?? 0) : 0,
    };
  }

  async chain(chain: string): Promise<FeedItem[]> {
    const items = this.visible(true)
      .filter((i) => i.chain === chain)
      .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
      .map(copy);
    const chainAt = Math.max(0, ...items.map((i) => i.chain_at));
    for (const i of items) {
      i.chain_len = items.length;
      i.chain_at = chainAt;
    }
    return items;
  }

  async settings(): Promise<SettingsView> {
    return {
      owner: "demo-account",
      paused: this.paused,
      policies: [...this.policies.values()].sort((a, b) => a.app.localeCompare(b.app)),
      guards: GUARDS.map(([category]) => ({ category, enabled: this.guardOn(category) })),
      // The pretend agent is "there" whenever it answers.
      agents: this.agentDelayMs > 0 ? [{ name: "demo agent", seen_at: this.now() }] : [],
      rules: this.rules.map((r) => ({ ...r })),
      rule_proposals: this.ruleProposals
        .filter((p) => p.status === "proposed")
        .sort((a, b) => b.created_at - a.created_at)
        .map((p) => ({ ...p })),
      // No client offers a mode any more: which agent works where is set per app.
      message_modes: [],
      access: [...this.access.values()].map((a) => ({ ...a, folders: a.folders.map((f) => ({ ...f })) })).sort((a, b) => a.agent.localeCompare(b.agent)),
      reach: [...this.reach.values()].map((r) => ({ ...r, lines: r.lines.map((l) => ({ ...l })) })).sort((a, b) => a.agent.localeCompare(b.agent)),
      assignments: [...this.assignments.values()].filter((a) => a.agent).map((a) => ({ ...a })).sort((a, b) => a.app.localeCompare(b.app)),
      agent_rules: this.agentRules.map((r) => ({ ...r })).sort((a, b) => a.agent.localeCompare(b.agent) || a.created_at - b.created_at),
      action_modes: [...this.actionModes.entries()]
        .filter(([, mode]) => mode)
        .map(([key, mode]) => ({ app: key.slice(0, key.indexOf("/")), action: key.slice(key.indexOf("/") + 1), mode }))
        .sort((a, b) => a.app.localeCompare(b.app) || a.action.localeCompare(b.action)),
      agent_accounts: this.agentAccounts.map((a) => ({ ...a })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /** The contract's `check_rule`: one short line, trimmed. */
  private static checkRule(text: string): string {
    const t = text.trim();
    if (!t) throw new Error("rule must not be empty");
    if (/[\r\n]/.test(t)) throw new Error("a rule is one line");
    if (new TextEncoder().encode(t).length > 280) throw new Error("rule is longer than 280 bytes");
    return t;
  }

  private insertRule(text: string): RuleView {
    const same = this.rules.find((r) => r.text.toLowerCase() === text.toLowerCase());
    if (same) return { ...same };
    if (this.rules.length >= 30) throw new Error("you have 30 rules, the limit; remove one first");
    const rule = { id: `rule-${this.nextId++}`, text, created_at: this.tick() };
    this.rules.push(rule);
    this.changed();
    return { ...rule };
  }

  async addRule(text: string): Promise<RuleView> {
    return this.insertRule(DemoBackend.checkRule(text));
  }

  async removeRule(id: string): Promise<void> {
    if (!this.rules.some((r) => r.id === id)) throw new Error(`no rule ${id}`);
    this.rules = this.rules.filter((r) => r.id !== id);
    this.changed();
  }

  async addAgentRule(agent: string, text: string): Promise<AgentRuleView> {
    const name = agent.trim();
    if (!name) throw new Error("agent must not be empty");
    const t = DemoBackend.checkRule(text);
    const mine = this.agentRules.filter((r) => r.agent === name);
    const same = mine.find((r) => r.text.toLowerCase() === t.toLowerCase());
    if (same) return { ...same };
    if (mine.length >= 30) throw new Error(`${name} has 30 rules, the limit; remove one first`);
    const rule = { id: `agent-rule-${this.nextId++}`, agent: name, text: t, created_at: this.tick() };
    this.agentRules.push(rule);
    this.changed();
    return { ...rule };
  }

  async addAgentAccount(account: string, name: string): Promise<void> {
    const acc = account.trim();
    const n = name.trim();
    if (!acc) throw new Error("account must not be empty");
    if (!n) throw new Error("name must not be empty");
    const other = this.agentAccounts.find((a) => a.name === n && a.account !== acc);
    if (other) throw new Error(`"${n}" is already the name of agent account ${other.account}; remove it first`);
    this.agentAccounts = [...this.agentAccounts.filter((a) => a.account !== acc), { account: acc, name: n, added_at: this.tick() }];
    this.changed();
  }

  async removeAgentAccount(account: string): Promise<void> {
    if (!this.agentAccounts.some((a) => a.account === account)) throw new Error(`no agent account ${account}`);
    this.agentAccounts = this.agentAccounts.filter((a) => a.account !== account);
    this.changed();
  }

  async removeAgentRule(id: string): Promise<void> {
    if (!this.agentRules.some((r) => r.id === id)) throw new Error(`no agent rule ${id}`);
    this.agentRules = this.agentRules.filter((r) => r.id !== id);
    this.changed();
  }

  /** The agent suggests a rule after a correction, as `propose_rule` takes it. */
  proposeRule(text: string, why = "", chain = ""): RuleProposalView {
    const t = DemoBackend.checkRule(text);
    if (chain && !this.chainExists(chain)) throw new Error(`no chain ${chain}`);
    if (this.rules.some((r) => r.text.toLowerCase() === t.toLowerCase())) throw new Error("that is already one of the user's rules");
    const same = this.ruleProposals.find((p) => p.status === "proposed" && p.text.toLowerCase() === t.toLowerCase());
    if (same) return { ...same };
    const p = { id: `suggested-${this.nextId++}`, text: t, why, chain, status: "proposed", created_at: this.tick() };
    this.ruleProposals.push(p);
    this.changed();
    return { ...p };
  }

  private waitingProposal(id: string): RuleProposalView {
    const p = this.ruleProposals.find((x) => x.id === id);
    if (!p) throw new Error(`no suggested rule ${id}`);
    if (p.status !== "proposed") throw new Error(`suggested rule ${id} is already ${p.status}`);
    return p;
  }

  async approveRule(id: string): Promise<RuleView> {
    const p = this.waitingProposal(id);
    const rule = this.insertRule(p.text);
    p.status = "approved";
    this.changed();
    return rule;
  }

  async dismissRule(id: string): Promise<RuleProposalView> {
    const p = this.waitingProposal(id);
    p.status = "dismissed";
    this.changed();
    return { ...p };
  }

  async archive(chains: string[], until = 0): Promise<number> {
    if (until !== 0 && until <= this.now()) throw new Error("until must be in the future, or 0");
    for (const chain of chains) {
      const rows = [...this.items.values()].filter((i) => i.chain === chain);
      if (rows.length === 0) throw new Error(`no chain ${chain}`);
      this.archivedChains.set(chain, { at: Math.max(...rows.map((i) => Math.max(i.chain_at, i.at))), until });
    }
    this.changed();
    return chains.length;
  }

  async unarchive(chains: string[]): Promise<number> {
    for (const chain of chains) this.archivedChains.delete(chain);
    this.changed();
    return chains.length;
  }

  async resolveAction(id: string, decision: Decision, answer = ""): Promise<FeedItem> {
    const item = this.get(id, "action");
    if (decision === "keep") {
      if (!item.breach) throw new Error(`action ${id} has nothing to keep`);
      if (answer) throw new Error("keep takes no answer");
      this.breaches.delete(id);
      const kept = this.put({ ...item, reviewed_at: this.tick() });
      this.changed();
      return kept;
    }
    let note = "";
    if (item.status === "pending" && decision === "approve") note = DemoBackend.checkAnswer(item.ask, answer);
    else if (answer) throw new Error(`${decision} takes no answer`);
    const next =
      item.status === "pending" && decision === "approve"
        ? "approved"
        : item.status === "failed" && decision === "approve"
          ? "retrying"
          : (item.status === "pending" || item.status === "failed") && decision === "decline"
            ? "declined"
            : item.status === "done" && decision === "undo"
              ? item.undoable
                ? "undo_requested"
                : null
              : null;
    if (!next) throw new Error(`cannot ${decision} an action that is ${item.status}`);
    const reviewedAt = item.breach ? this.tick() : item.reviewed_at;
    this.breaches.delete(id);
    const updated = this.step({ ...item, reviewed_at: reviewedAt }, next, note);
    this.changed();
    // A draft with a reply call is sent by the feed itself, never by the agent.
    if (this.agentDelayMs > 0 && next !== "declined" && !item.reply_call) setTimeout(() => this.agentCompletes(id), this.agentDelayMs);
    return updated;
  }

  async answerNotification(id: string, answer: string): Promise<FeedItem> {
    const item = this.get(id, "notification");
    if (!item.ask.kind) throw new Error(`notification ${id} has nothing to answer; open it in its app`);
    if (item.status !== "received" && item.status !== "failed") throw new Error(`notification ${id} is already ${item.status}`);
    const note = DemoBackend.checkAnswer(item.ask, answer);
    const answered = this.step({ ...item, seen: true }, "answered", note);
    this.changed();
    // A typed row with a reply call is carried out by the feed itself.
    if (this.agentDelayMs > 0 && !item.reply_call) setTimeout(() => this.agentDelivers(id), this.agentDelayMs);
    return answered;
  }

  /** What the pretend agent reports after you decide on an action. */
  private agentCompletes(id: string) {
    const item = this.items.get(id);
    if (!item) return;
    const decided = item.note;
    const outcome: Record<string, [string, string]> = {
      approved: ["done", decided ? `Done: ${decided}` : "Carried out by your agent."],
      retrying: ["done", "Retried after you granted access."],
      undo_requested: ["undone", "Your agent reverted it."],
    };
    const next = outcome[item.status];
    if (!next) return;
    this.step(item, next[0], next[1]);
    this.changed();
  }

  async completeAnswer(id: string, outcome: "delivered" | "failed", note: string): Promise<FeedItem> {
    const item = this.get(id, "notification");
    if (item.status !== "answered") throw new Error(`notification ${id} is ${item.status}; nothing is waiting on the agent`);
    const done = this.step(item, outcome, note);
    this.changed();
    return done;
  }

  async completeAction(id: string, outcome: "done" | "failed", note: string): Promise<FeedItem> {
    const item = this.get(id, "action");
    const next =
      item.status === "approved" || item.status === "retrying"
        ? outcome
        : null;
    if (!next) throw new Error(`action ${id} is ${item.status}; nothing is waiting on the agent`);
    const done = this.step(item, next, note);
    this.changed();
    return done;
  }

  /** The other app, as far as the demo goes: it takes the call. */
  async callApp(contextId: string, method: string, args: Record<string, unknown>): Promise<unknown> {
    this.sent.push({ contextId, method, args });
    return null;
  }

  async lenses(): Promise<LensView[]> {
    return [...this.lensRows.values()].sort((a, b) => b.updated_at - a.updated_at).map((l) => ({ ...l }));
  }

  async decideLens(appKey: string, applicationId: string, decision: "approve" | "reject", seenAt: number): Promise<LensView> {
    const key = `${appKey}@${applicationId}`;
    const lens = this.lensRows.get(key);
    if (!lens) throw new Error(`no lens for ${appKey} at ${applicationId}`);
    if (lens.updated_at !== seenAt) throw new Error(CHANGED_SINCE);
    const next = { ...lens, status: decision === "approve" ? "approved" : "rejected", updated_at: this.tick() };
    this.lensRows.set(key, next);
    this.changed();
    return { ...next };
  }

  async actionSets(): Promise<ActionSetView[]> {
    return [...this.actionRows.values()].sort((a, b) => b.updated_at - a.updated_at).map(copySet);
  }

  /** What your agent does when it learns an app version's actions. Mirrors `propose_actions`. */
  async proposeActions(appKey: string, applicationId: string, actions: ActionDef[], summary: string): Promise<ActionSetView> {
    if (!actions.length) throw new Error("an app has 1 to 40 actions, got 0");
    const methods = actions.flatMap((a) => a.methods);
    const twice = methods.find((m, i) => methods.indexOf(m) !== i);
    if (twice) throw new Error(`"${twice}" is in two actions; a method belongs to one`);
    const key = `${appKey}@${applicationId}`;
    const set: ActionSetView = {
      app: appKey,
      application_id: applicationId,
      actions: actions.map((a) => ({ ...a, methods: [...a.methods] })),
      summary,
      status: "proposed",
      updated_at: this.tick(),
    };
    this.actionRows.set(key, set);
    this.changed();
    return copySet(set);
  }

  async decideActions(appKey: string, applicationId: string, decision: "approve" | "reject", seenAt: number): Promise<ActionSetView> {
    const key = `${appKey}@${applicationId}`;
    const set = this.actionRows.get(key);
    if (!set) throw new Error(`no actions for ${appKey} at ${applicationId}`);
    if (set.updated_at !== seenAt) throw new Error(CHANGED_SINCE);
    const next = { ...set, status: decision === "approve" ? "approved" : "rejected", updated_at: this.tick() };
    this.actionRows.set(key, next);
    this.changed();
    return copySet(next);
  }

  async setActionMode(appKey: string, action: string, mode: ActionMode): Promise<void> {
    if (!["", "act", "ask", "off"].includes(mode)) throw new Error(`mode must be one of act, ask, off, got "${mode}"`);
    this.actionModes.set(`${appKey}/${action}`, mode);
    this.changed();
  }

  /** What the pretend agent learned: Chat's actions in force (editing your messages set to act), the other core apps' and node management's waiting for you. */
  private seedActions() {
    const at = this.now();
    this.actionRows.set("chat@demo-chat", {
      app: "chat",
      application_id: "demo-chat",
      actions: chatActions as ActionDef[],
      summary: "Reading, sending, editing and deleting your messages; drafts, reactions, your profile and roles.",
      status: "approved",
      updated_at: at - 3 * 60 * MINUTE,
    });
    this.actionModes.set("chat/edit", "act");
    this.actionRows.set("docs@demo-docs", {
      app: "docs",
      application_id: "demo-docs",
      actions: docsActions as ActionDef[],
      summary: "Reading, creating, editing and commenting on documents; tags, archive, and deleting.",
      status: "proposed",
      updated_at: at - 4 * MINUTE,
    });
    // The other core apps' actions, learned and waiting for you.
    const waiting: [string, unknown, string][] = [
      ["calendar", calendarActions, "Reading, adding, changing and deleting events, and your display name."],
      ["sheets", sheetsActions, "Reading and editing workbooks, comments, charts and links; roles, protected ranges and deleting."],
      ["issues", issuesActions, "Reading, filing, triaging and commenting on issues, and deleting them."],
      ["crm", crmActions, "Reading the pipeline; contacts, deals, activities and stages; deleting."],
      ["sign", signActions, "Reading, uploading and signing documents; signers, shared spaces and deleting."],
      ["pass", passActions, "Reading the vault and its secrets; adding, trashing and purging secrets; devices and members."],
      ["node", nodeActions, "Seeing what's on your node; installing apps, making and joining spaces, inviting people, leaving and deleting."],
    ];
    waiting.forEach(([app, actions, summary], i) => {
      this.actionRows.set(`${app}@demo-${app}`, {
        app,
        application_id: `demo-${app}`,
        actions: actions as ActionDef[],
        summary,
        status: "proposed",
        updated_at: at - (5 + i) * MINUTE,
      });
    });
  }

  /** What the pretend agent learned: Chat in use, Vote waiting for you. */
  private seedLenses() {
    const at = this.now();
    this.lensRows.set("chat@demo-chat", {
      app: "chat",
      application_id: "demo-chat",
      spec: JSON.stringify(chatLens),
      summary: "DMs, mentions of you or of everyone, and your role changing; answers with send_message.",
      status: "approved",
      updated_at: at - 3 * 60 * MINUTE,
    });
    this.lensRows.set("vote@demo-vote", {
      app: "vote",
      application_id: "demo-vote",
      spec: JSON.stringify(voteLens),
      summary: "Polls you can vote in, as they open. Ballots are sealed: you vote in the Vote app.",
      status: "proposed",
      updated_at: at - 5 * MINUTE,
    });
  }

  /** What the pretend agent reports after you answer a notification. */
  private agentDelivers(id: string) {
    const item = this.items.get(id);
    if (!item || item.status !== "answered") return;
    const where = item.source_label ? ` in ${item.source_label}` : "";
    const note = item.ask.kind === "reply" ? `Sent${where}` : item.ask.kind === "choose" ? `Answered "${item.note}"${where}` : `Done${where}`;
    this.step(item, "delivered", note);
    this.changed();
  }

  /** Images live in memory: the demo has no node to keep blobs on. */
  readonly images: BlobStore = {
    upload: async (data) => {
      const blobId = fakeHash(this.nextId++);
      this.blobs.set(blobId, data);
      return { blobId, size: data.size };
    },
    read: async (blobId) => {
      const blob = this.blobs.get(blobId);
      if (!blob) throw new Error(`no blob ${blobId}`);
      return blob;
    },
  };
  private blobs = new Map<string, Blob>();

  async say(chain: string, text: string, attachments: Attachment[] = [], mode = ""): Promise<FeedItem> {
    if (mode && !MESSAGE_MODES.includes(mode)) throw new Error(`mode must be one of ${MESSAGE_MODES.join(", ")}, not ${mode}`);
    if (!text.trim() && attachments.length === 0) throw new Error("text must not be empty");
    checkMessage(text);
    if (attachments.length > MAX_ATTACHMENTS) throw new Error(`${attachments.length} attachments, limit is ${MAX_ATTACHMENTS}`);
    for (const a of attachments) {
      const refused = refuseImage({ name: a.name, type: a.mime, size: a.size }, 0);
      if (refused) throw new Error(refused);
    }
    if (chain && !this.chainExists(chain)) throw new Error(`no chain ${chain}`);
    if (chain) this.answerAsks(chain, text);
    const posted = this.post(chain, "you", text, "", "waiting", NO_ASK, attachments, "", mode);
    this.changed();
    this.agentTakesUp(posted.id);
    return posted;
  }

  /** Whatever your agent asked you in this chain, your words answer; not a question a newer one replaced. */
  private answerAsks(chain: string, text: string) {
    for (const m of [...this.items.values()]) {
      if (m.chain === chain && m.kind === "message" && m.from === "agent" && m.status === "asked" && !m.superseded_by) {
        this.step(m, "answered", text.slice(0, 250));
      }
    }
  }

  private agentTakesUp(id: string) {
    if (this.agentDelayMs > 0) {
      setTimeout(() => this.agentAck(id), this.agentDelayMs / 2);
      setTimeout(() => this.agentAnswers(id), this.agentDelayMs * 2);
    }
  }

  /**
   * You answer one of your agent's questions from its buttons, as `answer_ask`
   * takes it. A question a newer one replaced can still be answered: your
   * message is then flagged, and the newer question stays open.
   */
  async answerAsk(id: string, _chain: string, text: string): Promise<FeedItem> {
    if (!text.trim()) throw new Error("text must not be empty");
    checkMessage(text);
    const m = this.items.get(id);
    if (!m || m.kind !== "message" || m.from !== "agent" || !m.ask.kind) throw new Error(`message ${id} asks you nothing`);
    if (m.status !== "asked") throw new Error(`message ${id} is already ${m.status}`);
    const stale = Boolean(m.superseded_by);
    if (stale) this.step(m, "answered", text.slice(0, 250));
    else this.answerAsks(m.chain, text);
    const posted = this.put({ ...this.post(m.chain, "you", text, "", "waiting"), answers: id, answers_superseded: stale });
    this.changed();
    this.agentTakesUp(posted.id);
    return posted;
  }

  /** A new question in `chain` replaces the ones there you have not answered yet (the contract's `supersede_asks`). */
  private supersede(chain: string, by: string) {
    for (const i of [...this.items.values()]) {
      if (i.id === by || i.chain !== chain || i.superseded_by) continue;
      const open =
        (i.kind === "message" && i.from === "agent" && i.status === "asked") ||
        (i.kind === "notification" && i.ask.kind !== "" && i.status === "received");
      if (open) this.put({ ...i, superseded_by: by });
    }
  }

  /** Agent sessions' leases on chains, as `claim_chain` keeps them. */
  private leases = new Map<string, { session: string; agent: string; claimed_at: number; expires_at: number }>();

  /** A session takes a chain before a turn there, as `claim_chain` takes it: refused while another holds it unexpired. */
  claimChain(chain: string, session: string, ttlMs: number, agent = "") {
    const now = this.now();
    const prior = this.leases.get(chain);
    if (prior && prior.session !== session && prior.expires_at > now) throw new Error(`chain ${chain} is held by ${prior.agent || "another session"}`);
    const lease = { session, agent, claimed_at: prior?.session === session && prior.expires_at > now ? prior.claimed_at : now, expires_at: now + ttlMs };
    this.leases.set(chain, lease);
    this.markHeld(chain, agent, lease.claimed_at);
    return { chain, ...lease };
  }

  /** The session lets the chain go, as `release_chain` does. */
  releaseChain(chain: string, session: string): boolean {
    const lease = this.leases.get(chain);
    if (!lease || lease.session !== session || lease.expires_at === 0) return false;
    lease.expires_at = 0;
    this.markHeld(chain, "", 0);
    return true;
  }

  /** Where each task stands, as `set_checkpoint` keeps it: one per chain, the latest replacing the last. */
  private checkpoints = new Map<string, CheckpointView>();

  /** The agent writes where a task stands, as `set_checkpoint` takes it (same limits). */
  setCheckpoint(chain: string, input: CheckpointInput): CheckpointView {
    if (!this.chainExists(chain)) throw new Error(`no chain ${chain}`);
    const done = input.done.trim();
    const next = input.next.trim();
    if (!done && !next) throw new Error("a checkpoint says what is done or what is next");
    if (done.length > 1_000 || next.length > 1_000) throw new Error("done and next are 1000 bytes at most");
    const list = (field: string, values: string[]) => {
      const kept = values.map((v) => v.trim()).filter(Boolean);
      if (kept.length > 10 || kept.some((v) => v.length > 300 || /[\r\n]/.test(v))) throw new Error(`${field}: up to 10 one-line entries of 300 bytes`);
      return kept;
    };
    const prior = this.checkpoints.get(chain);
    const view: CheckpointView = {
      chain,
      done,
      next,
      branches: list("branches", input.branches),
      worktrees: list("worktrees", input.worktrees),
      prs: list("prs", input.prs),
      questions: list("questions", input.questions),
      author: input.author.trim().slice(0, 120),
      updated_at: Math.max(this.now(), (prior?.updated_at ?? 0) + 1),
    };
    this.checkpoints.set(chain, view);
    this.changed();
    return { ...view };
  }

  async checkpoint(chain: string): Promise<CheckpointView | null> {
    const c = this.checkpoints.get(chain);
    return c ? { ...c, branches: [...c.branches], worktrees: [...c.worktrees], prs: [...c.prs], questions: [...c.questions] } : null;
  }

  /** Each task told as one card, as `set_situation` keeps it: one per chain, the latest replacing the last. */
  private situationRows = new Map<string, SituationView>();

  /** Hyperfeed's own thinking: the demo has no model, so turning it on writes nothing. */
  private aiOn = true;

  async ai(): Promise<AiView> {
    return { on: this.aiOn, available: true, model: "demo", used_today: this.aiOn ? 6 : 0, daily_limit: 200, error: "", working: [] };
  }

  async setAi(on: boolean): Promise<AiView> {
    this.aiOn = on;
    this.changed();
    return this.ai();
  }

  /** The agent tells a chain as one card, as `set_situation` takes it (same limits). */
  setSituation(chain: string, input: SituationInput): SituationView {
    if (!this.chainExists(chain)) throw new Error(`no chain ${chain}`);
    const headline = input.headline.trim();
    const summary = input.summary.trim();
    if (!headline || !summary) throw new Error("a situation has a headline and says what is going on");
    if (headline.length > 140 || /[\r\n]/.test(headline)) throw new Error("headline is one line of 140 bytes at most");
    if (summary.length > 1_000 || input.recommend.length > 400 || input.reason.length > 240) throw new Error("a situation is over its limits");
    if (input.score > 100) throw new Error(`score is ${input.score}, limit is 100`);
    if (input.apps > input.sources) throw new Error("apps cannot be more than sources");
    const prior = this.situationRows.get(chain);
    const view: SituationView = {
      chain,
      ...input,
      headline,
      summary,
      recommend: input.recommend.trim(),
      reason: input.reason.trim(),
      author: input.author.trim(),
      draft: input.draft?.trim() ?? "",
      draft_for: input.draft_for ?? "",
      updated_at: Math.max(this.now(), (prior?.updated_at ?? 0) + 1),
    };
    this.situationRows.set(chain, view);
    this.changed();
    return { ...view };
  }

  async situations(): Promise<SituationView[]> {
    return [...this.situationRows.values()].sort((a, b) => b.updated_at - a.updated_at).map((v) => ({ ...v }));
  }

  /** Proposals that go ahead at a set time unless you stop them, as `schedule_autorun` keeps them. */
  private autorunRows = new Map<string, { chain: string; at: number; set_at: number; stopped_at: number; fired_at: number }>();

  /** Mirrors `Hyperfeed::autorun_answer`: why it may not go ahead on its own, or the answer the approval carries. */
  private autorunAnswer(item: FeedItem): { answer: string } | { why: string } {
    if (item.status !== "pending") return { why: `action ${item.id} is not waiting for you` };
    if (!item.undoable) return { why: "only a proposal your agent can undo may go ahead on its own" };
    if (item.reply_call) return { why: "a draft you send yourself never goes ahead on its own" };
    const call = this.resolveCall(item.app, item.method, item.category, true);
    if (!call.action) return { why: `only one of ${item.app}'s actions you approved may go ahead on its own` };
    if (this.guardOn(call.category)) return { why: `"${call.category}" always needs you` };
    if (this.paused) return { why: "your agent is paused" };
    const verdict = this.verdictFor(item.app, call);
    if (verdict.decision === "refuse") return { why: `not allowed: ${verdict.reason}` };
    if (!item.ask.kind || item.ask.kind === "confirm") return { answer: "" };
    if (item.ask.kind === "reply" && item.ask.draft.trim()) return { answer: item.ask.draft };
    return { why: item.ask.kind === "reply" ? "a reply goes ahead on its own only with a draft" : "a choice is yours to make: it never goes ahead on its own" };
  }

  /** The agent sets a proposal to go ahead at `at` unless you stop it, as `schedule_autorun` does. */
  scheduleAutorun(id: string, at: number): AutorunView {
    const item = this.get(id, "action");
    const check = this.autorunAnswer(item);
    if ("why" in check) throw new Error(check.why);
    const now = this.now();
    if (at < now + 10 * MINUTE) throw new Error("a default gives at least 10 minutes to stop it");
    if (at > now + 7 * 24 * 60 * MINUTE) throw new Error("a default goes ahead within a week");
    const prior = this.autorunRows.get(id);
    if (prior?.stopped_at) throw new Error("you stopped this one: it waits for you");
    this.autorunRows.set(id, { chain: item.chain, at, set_at: Math.max(now, (prior?.set_at ?? 0) + 1), stopped_at: 0, fired_at: 0 });
    // The pretend agent's runtime fires it when its time comes.
    if (this.agentDelayMs > 0) setTimeout(() => void this.fireAutorun(id).catch(() => undefined), Math.min(at - now, 2 ** 31 - 1));
    this.changed();
    return this.autorunView(id)!;
  }

  async stopAutorun(id: string): Promise<AutorunView> {
    const row = this.autorunRows.get(id);
    if (!row) throw new Error(`action ${id} has no default`);
    if (row.fired_at) throw new Error("it already went ahead: undo it instead");
    if (!row.stopped_at) row.stopped_at = Math.max(this.now(), row.set_at + 1);
    this.changed();
    return this.autorunView(id)!;
  }

  /** The agent's runtime fires a default once its time came, as `fire_autorun` does. */
  async fireAutorun(id: string): Promise<FeedItem> {
    const row = this.autorunRows.get(id);
    if (!row) throw new Error(`action ${id} has no default`);
    if (row.stopped_at) throw new Error("you stopped it: it waits for you");
    if (row.fired_at) throw new Error("it already went ahead");
    if (this.now() < row.at) throw new Error("its time has not come");
    const check = this.autorunAnswer(this.get(id, "action"));
    if ("why" in check) throw new Error(check.why);
    row.fired_at = Math.max(this.now(), row.set_at + 1);
    const approved = this.step(this.get(id, "action"), "approved", check.answer);
    this.changed();
    if (this.agentDelayMs > 0) setTimeout(() => this.agentCompletes(id), this.agentDelayMs);
    return approved;
  }

  private autorunView(id: string): AutorunView | null {
    const row = this.autorunRows.get(id);
    if (!row) return null;
    const pending = this.items.get(id)?.status === "pending";
    const status = row.stopped_at ? "stopped" : row.fired_at ? "fired" : pending ? "waiting" : "settled";
    return { id, ...row, status };
  }

  async autoruns(): Promise<AutorunView[]> {
    return [...this.autorunRows.keys()].map((id) => this.autorunView(id)!).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  }

  private markHeld(chain: string, agent: string, since: number) {
    for (const i of this.items.values()) {
      if (i.chain === chain && i.kind === "message") {
        i.held_by = agent;
        i.held_since = since;
      }
    }
    this.changed();
  }

  /** Watches ("when X, do Y"), as `add_watch` keeps them; see watches.ts for the rules. */
  private watchRows = new Map<string, WatchView>();

  /** The agent sets a watch, as `add_watch` takes it. */
  addWatch(input: WatchInput): WatchView {
    if (!this.chainExists(input.chain)) throw new Error(`no chain ${input.chain}`);
    const w = newWatch(input, `watch-${this.nextId++}`, this.now());
    this.watchRows.set(w.id, w);
    this.changed();
    return { ...w };
  }

  async watches(chain: string): Promise<WatchView[]> {
    return [...this.watchRows.values()].filter((w) => !chain || w.chain === chain).map((w) => ({ ...w }));
  }

  async cancelWatch(id: string): Promise<WatchView> {
    return this.moveWatch(id, "cancelled");
  }

  async mergeWhenGreen(chain: string, repo: string, pr: number): Promise<WatchView> {
    return this.addWatch(mergeWatchInput(chain, repo, pr));
  }

  /** PRs as the runtime last saw them on GitHub, as `record_pr` keeps them: by `owner/name#number`. */
  private prRows = new Map<string, PrView>();

  /** The runtime records a PR, as `record_pr` takes it; `chain` "" keeps the one recorded. */
  recordPr(input: PrInput): PrView {
    if (input.chain && !this.chainExists(input.chain)) throw new Error(`no chain ${input.chain}`);
    if (!/^[\w.-]+\/[\w.-]+$/.test(input.repo.trim()) || !input.pr) throw new Error("repo must be owner/name, and pr its number");
    if ((input.checks === "red") !== input.failing.length > 0) throw new Error("checks is red exactly when failing names a check");
    const key = `${input.repo.trim()}#${input.pr}`;
    const prior = this.prRows.get(key);
    const view: PrView = {
      ...input,
      repo: input.repo.trim(),
      chain: input.chain || prior?.chain || "",
      failing: [...input.failing],
      stacked_merged: input.stacked_on !== 0 && input.stacked_merged,
      seen_at: Math.max(this.now(), (prior?.seen_at ?? 0) + 1),
    };
    this.prRows.set(key, view);
    this.changed();
    return { ...view, failing: [...view.failing] };
  }

  async prs(chain: string): Promise<PrView[]> {
    return [...this.prRows.values()]
      .filter((p) => !chain || p.chain === chain)
      .sort((a, b) => b.seen_at - a.seen_at)
      .map((p) => ({ ...p, failing: [...p.failing] }));
  }

  // ── a task's links, as `logic/src/links.rs` keeps them ──

  private linkRows = new Map<string, { chain: string; subject: string; label: string; by: string; added_at: number; removed: boolean }>();

  /** Link `subject` to `chain`; one you took off comes back only when you add it. */
  private link(chain: string, subject: string, label: string, by: "agent" | "you") {
    const key = `${chain}|${subject}`;
    const prior = this.linkRows.get(key);
    if (prior?.removed && by !== "you") return;
    if (!prior && [...this.linkRows.values()].filter((l) => l.chain === chain && !l.removed).length >= 30) {
      if (by === "you") throw new Error("a task has at most 30 links; take one off first");
      return;
    }
    const added = !prior || prior.removed;
    this.linkRows.set(key, {
      chain,
      subject,
      label: label || prior?.label || "",
      by: added ? by : prior.by,
      added_at: added ? this.tick() : prior.added_at,
      removed: false,
    });
  }

  async links(chain: string): Promise<LinkView[]> {
    const about = [...this.items.values()].filter((i) => i.kind === "notification" && i.chain === chain && i.subject);
    return [...this.linkRows.values()]
      .filter((l) => l.chain === chain && !l.removed)
      .sort((a, b) => a.added_at - b.added_at)
      .map((l) => {
        const [app, context, item] = splitSubject(l.subject);
        const mine = about.filter((i) => i.subject === l.subject);
        return {
          chain,
          subject: l.subject,
          app,
          context,
          item,
          label: l.label,
          by: l.by,
          added_at: l.added_at,
          activity: mine.length,
          last_at: Math.max(0, ...mine.map((i) => i.at)),
        };
      });
  }

  async addLink(chain: string, subject: string, label: string): Promise<LinkView> {
    if (!this.chainExists(chain)) throw new Error(`no chain ${chain}`);
    if (!splitSubject(subject)[1]) throw new Error("subject must be <app>:<context>[:<id>], with a context");
    this.link(chain, subject, label.trim(), "you");
    this.subjectChains.set(subject, chain);
    this.changed();
    return (await this.links(chain)).find((l) => l.subject === subject)!;
  }

  async removeLink(chain: string, subject: string): Promise<void> {
    const row = this.linkRows.get(`${chain}|${subject}`);
    if (!row) throw new Error(`${subject} is not linked to ${chain}`);
    row.removed = true;
    if (this.subjectChains.get(subject) === chain) this.subjectChains.delete(subject);
    this.changed();
  }

  /** The runtime fires a watch, then says how it went, as `fire_watch` and `finish_watch` do. */
  moveWatch(id: string, to: "cancelled" | "firing" | "done" | "failed", note = ""): WatchView {
    const w = this.watchRows.get(id);
    if (!w) throw new Error(`no watch ${id}`);
    const moved = moveWatch(w, to, this.now(), note);
    this.watchRows.set(id, moved);
    this.changed();
    return { ...moved };
  }

  /** The agent's side of a conversation, as `agent_ack` would take it. */
  agentAck(id: string, status: "thinking" | "failed" = "thinking", note = ""): FeedItem {
    const m = this.get(id, "message");
    if (m.from !== "you") throw new Error(`message ${id} is the agent's own`);
    if (!(m.status === "waiting" || (m.status === "thinking" && status === "failed"))) {
      throw new Error(`message ${id} is ${m.status}; cannot mark it ${status}`);
    }
    const item = this.step(m, status, note);
    this.changed();
    return item;
  }

  /** What the agent is doing on a message it took up, as `agent_progress` would take it. */
  agentProgress(id: string, doing: string): FeedItem {
    const m = this.get(id, "message");
    if (m.from !== "you") throw new Error(`message ${id} is the agent's own`);
    if (m.status !== "thinking") throw new Error(`message ${id} is ${m.status}; progress is for a message being worked on`);
    if (!doing.trim()) throw new Error("doing must not be empty");
    const stored = this.items.get(id)!;
    stored.doing = doing;
    stored.doing_at = Math.max(this.now(), stored.doing_at + 1);
    this.changed();
    return copy(stored);
  }

  /** The agent's turn on a message so far, as `agent_work` would take it: every step, and the answer as written. */
  agentWork(id: string, steps: TurnStep[], draft = ""): FeedItem {
    const m = this.get(id, "message");
    if (m.from !== "you") throw new Error(`message ${id} is the agent's own`);
    if (m.status === "waiting") throw new Error(`message ${id} is waiting; take it up with agent_ack first`);
    if (steps.length > 64) throw new Error(`${steps.length} steps, limit is 64`);
    for (const s of steps) {
      if (!s.id.trim() || !s.title.trim()) throw new Error("a step needs an id and a title");
      if (!["running", "waiting", "done", "failed"].includes(s.status)) throw new Error(`step status ${s.status}`);
    }
    if (new TextEncoder().encode(draft).length > MAX_LONG_MESSAGE) throw new Error(`draft is longer than ${MAX_LONG_MESSAGE} bytes`);
    const stored = this.items.get(id)!;
    stored.steps = steps.map((s) => ({ ...s }));
    stored.draft = m.status === "thinking" ? draft : "";
    this.changed();
    return copy(stored);
  }

  /** You ask your agent to stop, as `stop` takes it: a message not taken up yet closes at once. */
  async stop(id: string): Promise<FeedItem> {
    const m = this.get(id, "message");
    if (m.from !== "you") throw new Error(`message ${id} is the agent's own; stop one of yours`);
    if (m.status !== "waiting" && m.status !== "thinking") throw new Error(`message ${id} is ${m.status}; there is no turn to stop`);
    const stored = this.items.get(id)!;
    if (stored.stop_at === 0) stored.stop_at = this.now();
    const item = m.status === "waiting" ? this.step(stored, "failed", STOPPED_BY_YOU) : copy(stored);
    this.changed();
    return item;
  }

  /** The agent's side of a conversation, as `agent_say` would take it; a long answer comes with a `headline`. */
  agentSay(chain: string, replyTo: string, text: string, ask?: Ask, headline = ""): FeedItem {
    if (!text.trim()) throw new Error("text must not be empty");
    const kept = checkMessage(text, headline);
    if (ask && ask.kind !== "reply" && ask.kind !== "choose") throw new Error("ask.kind must be one of reply, choose");
    if (ask?.kind === "choose" && ask.options.length < 2) throw new Error("a choose ask needs at least 2 options");
    if (!replyTo) {
      if (!this.chainExists(chain)) throw new Error(`no chain ${chain}`);
    } else {
      const asked = this.get(replyTo, "message");
      if (asked.from !== "you") throw new Error(`message ${replyTo} is the agent's own; answer one of yours`);
      if (asked.chain !== chain) throw new Error(`message ${replyTo} is in chain ${asked.chain}, not ${chain}`);
      if (asked.status !== "answered") this.step(asked, "answered");
    }
    const said = this.post(chain, "agent", text, replyTo, ask ? "asked" : "said", ask, [], kept);
    if (ask) this.supersede(said.chain, said.id);
    this.changed();
    return said;
  }

  /** The agent asks you something back, as `agent_ask` would take it. */
  agentAsk(chain: string, replyTo: string, text: string, ask: Ask, headline = ""): FeedItem {
    return this.agentSay(chain, replyTo, text, ask, headline);
  }

  /** A task spun off the chat in `from`, as `start_task` makes it: your message in a chain of its own, and a link each way. */
  startTask(from: string, text: string, headlineText = "", by = ""): FeedItem {
    if (!this.chainExists(from)) throw new Error(`no chain ${from}`);
    if (!text.trim()) throw new Error("text must not be empty");
    const kept = checkMessage(text, headlineText);
    const first = [...this.items.values()].filter((i) => i.chain === from && i.kind === "message").sort((a, b) => a.at - b.at)[0];
    const task = this.post("", "you", text, "", "waiting", NO_ASK, [], kept);
    const adder = by ? "agent" : "you";
    this.link(from, `hyperfeed:task:${task.chain}`, kept || headline(text), adder);
    this.link(task.chain, `hyperfeed:from:${from}`, first?.title ?? "", adder);
    const started = by ? this.put({ ...task, by }) : task;
    this.changed();
    return started;
  }

  private chainExists(chain: string): boolean {
    return [...this.items.values()].some((i) => i.chain === chain);
  }

  private post(
    chain: string,
    from: "you" | "agent",
    text: string,
    replyTo: string,
    status: string,
    ask: Ask = NO_ASK,
    attachments: Attachment[] = [],
    headlineText = "",
    mode = "",
  ): FeedItem {
    const id = `demo-${this.nextId++}`;
    const t = this.tick();
    const images = attachments.length;
    return this.put({
      ...blank(id, "message", "", t, chain || id, ask),
      title: headlineText || (text || images === 0 ? headline(text) : images === 1 ? "Sent an image" : `Sent ${images} images`),
      headline: headlineText,
      mode,
      body: text,
      from,
      reply_to: replyTo,
      history: [{ status, note: "", at: t }],
      attachments: attachments.map((a) => ({ ...a })),
    });
  }

  /**
   * The pretend agent's answer. It can only say where things stand: there is
   * no agent behind the demo to go and do anything.
   */
  private agentAnswers(id: string) {
    const asked = this.items.get(id);
    if (!asked || asked.status === "answered" || asked.status === "failed") return;
    const about = [...this.items.values()]
      .filter((i) => i.chain === asked.chain && i.kind !== "message")
      .sort((a, b) => b.at - a.at)[0];
    const text = about
      ? `On "${about.title}": it is ${about.status.replace("_", " ")}. I'm the demo's pretend agent, so this is as far as I go. ` +
        "Connect your node and your own agent answers here, and proposes or acts in this chain under your rules."
      : "I'm the demo's pretend agent, so I can't take that on. Connect your node and your own agent answers here, " +
        "and proposes or acts under your rules.";
    this.agentSay(asked.chain, id, text);
  }

  async markSeen(ids: string[]): Promise<number> {
    let count = 0;
    for (const id of ids) {
      const item = this.items.get(id);
      if (!item || item.kind !== "notification" || item.seen) continue;
      this.put({ ...item, seen: true, status_at: this.tick() });
      count += 1;
    }
    if (count) this.changed();
    return count;
  }

  async markAllSeen(): Promise<number> {
    return this.markSeen([...this.items.values()].filter((i) => i.kind === "notification").map((i) => i.id));
  }

  async setPolicy(appKey: string, agent: AgentMode, notifications: NotificationMode): Promise<PolicyView> {
    const policy = { app: appKey, agent, notifications };
    this.policies.set(appKey, policy);
    this.changed();
    return { ...policy };
  }

  async setGuard(category: string, enabled: boolean): Promise<void> {
    if (!GUARDS.some(([name]) => name === category)) throw new Error(`unknown guard ${category}`);
    this.guards.set(category, enabled);
    this.changed();
  }

  async setPaused(paused: boolean): Promise<void> {
    this.paused = paused;
    this.changed();
  }

  async setAccess(agent: string, folders: Folder[], shell: boolean, web: boolean): Promise<void> {
    if (!agent.trim()) throw new Error("agent must not be empty");
    if (folders.length > 20) throw new Error(`${folders.length} folders, limit is 20`);
    for (const f of folders) {
      if (!(f.path.startsWith("/") || f.path === "~" || f.path.startsWith("~/"))) throw new Error(`folder must be absolute or under ~, got "${f.path}"`);
      if (f.path.split("/").includes("..")) throw new Error(`folder must be one path with no '..', got "${f.path}"`);
    }
    this.access.set(agent, { agent, folders: folders.map((f) => ({ ...f })), shell, web, updated_at: this.now() });
    this.changed();
  }

  async setAssignment(app: string, agent: string): Promise<void> {
    if (!/^[a-z0-9.-]+$/.test(app)) throw new Error(`app must be lowercase letters, digits, '-' or '.', got "${app}"`);
    this.assignments.set(app, { app, agent, updated_at: this.now() });
    this.changed();
  }

  /** What an agent reports it can reach, as mero-bot's runtime does with `agent_reach`. */
  agentReach(name: string, lines: ReachLine[]): void {
    this.reach.set(name, { agent: name, lines: lines.map((l) => ({ ...l })), at: this.now() });
    this.changed();
  }

  async recordNotification(input: NotificationInput, at = this.now()): Promise<FeedItem> {
    const existing = this.items.get(input.key);
    if (existing) return copy(existing);
    // Older callers leave the typed parts out, as the contract allows.
    input = { ...input, item_type: input.item_type ?? "", fields: input.fields ?? "", reply_call: input.reply_call ?? "" };
    if (!["", "message", "assignment", "poll", "invite", "turn", "request", "change", "status", "other"].includes(input.item_type)) {
      throw new Error(`item_type must be one of the feed's types, not ${input.item_type}`);
    }
    const t = this.tick(at);
    this.flagged.set(input.key, input.needs_you);
    // About something a task of yours touched: it joins that task's chain, unless you put the task away.
    const subject = input.item_type ? replySubject(input.app, input.source_context, input.reply_call) : "";
    const task = subject ? this.subjectChains.get(subject) : undefined;
    const joins = !input.chain && task && !this.archivedChains.has(task) ? task : "";
    const item = this.put({
      ...blank(input.key, "notification", input.app, t, input.chain || joins || input.key, input.ask),
      subject,
      source_context: input.source_context,
      source_label: input.source_label,
      title: input.title,
      body: input.body,
      from: input.from,
      event: input.event,
      item_type: input.item_type,
      fields: input.fields,
      reply_call: input.reply_call,
      seen: false,
      history: [{ status: "received", note: "", at: t }],
    });
    if (item.ask.kind) this.supersede(item.chain, item.id);
    this.changed();
    return item;
  }

  /** As the contract's `check_send_call`: a JSON object naming a method and its args. */
  private static checkSendCall(call: string, shown: string, ask: Ask) {
    let value: { method?: unknown; args?: unknown };
    try {
      value = JSON.parse(call) as typeof value;
    } catch (e) {
      throw new Error(`send_call is not JSON: ${String(e)}`);
    }
    if (typeof value?.method !== "string" || !value.method.trim()) throw new Error("send_call names no method");
    if (!value.args || typeof value.args !== "object" || Array.isArray(value.args)) {
      throw new Error("send_call's args must be an object");
    }
    if (value.method !== shown) throw new Error(`send_call calls "${value.method}", but the proposal says "${shown}"`);
    if (ask.kind === "reply" && !/"=[^"]*answer/.test(JSON.stringify(value.args))) {
      throw new Error('the call does not send the reply: write "=answer" where it goes');
    }
  }

  async recordAction(input: ActionInput, at = this.now()): Promise<FeedItem> {
    if (input.ask.kind && input.outcome !== "proposed") {
      throw new Error("an ask belongs on a proposal; a done or failed action has nothing to answer");
    }
    if (input.grant && input.outcome === "proposed") {
      throw new Error("a grant belongs on a done or failed action; a proposal waits for you");
    }
    const sends = !!input.send_call;
    if (sends) {
      DemoBackend.checkSendCall(input.send_call, input.method, input.ask);
      if (input.outcome !== "proposed") throw new Error("a send_call belongs on a proposal: it is a draft you send yourself");
    }
    const call = this.resolveCall(input.app, input.method, input.category, input.writes);
    // A draft you send is the agent reading and proposing; the write is yours.
    const verdict = this.verdictFor(input.app, sends ? { ...call, writes: false } : call);
    let status: string;
    let breach = "";
    if (input.outcome === "proposed") {
      if (verdict.decision === "refuse") throw new Error(`not allowed: ${verdict.reason}`);
      status = "pending";
    } else {
      status = input.outcome === "failed" ? "failed" : "done";
      const granted = this.granted(input.grant, input.app, call);
      if (verdict.decision === "ask" && !granted) breach = `acted without asking: ${verdict.reason}`;
      if (verdict.decision === "refuse") breach = `acted where it may not: ${verdict.reason}`;
    }
    const id = `demo-${this.nextId++}`;
    if (breach) this.breaches.set(id, breach);
    const t = this.tick(at);
    const item = this.put({
      ...blank(id, "action", input.app, t, input.chain || id, input.ask),
      source_context: input.source_context,
      source_label: input.source_label,
      title: input.title,
      body: input.body,
      method: input.method,
      // What the app's actions say it is, when they name it.
      category: call.category,
      why: input.why,
      intent_hash: input.intent_hash,
      executor: input.executor,
      undoable: input.undoable && !sends,
      history: [{ status, note: input.note, at: t }],
      subject: input.subject ?? "",
      reply_call: input.send_call ?? "",
    });
    // A thing you took off this task stays off it.
    if (item.subject && !this.linkRows.get(`${item.chain}|${item.subject}`)?.removed) {
      this.subjectChains.set(item.subject, item.chain);
      this.link(item.chain, item.subject, "", "agent");
    }
    this.changed();
    return item;
  }

  // ── seed: the morning the design shows ────────────────────────────────────

  private seed() {
    const now = this.now();
    const ago = (minutes: number) => now - minutes * MINUTE;
    for (const [app, agent, n] of [
      ["chat", "act", "push"],
      ["calendar", "ask", "feed"],
      ["sheets", "act", "feed"],
      ["issues", "act", "push"],
      ["docs", "ask", "feed"],
      ["crm", "act", "feed"],
      ["sign", "ask", "push"],
      ["pass", "read", "feed"],
      ["updates", "read", "feed"],
      ["vote", "off", "feed"],
    ] as const) {
      this.policies.set(app, { app, agent, notifications: n });
    }
    const exec = { intent_hash: fakeHash(1), executor: "relay · tee-eu-3" };
    const done = (minutes: number, input: Partial<ActionInput>) =>
      void this.recordAction(action({ outcome: "done", ...exec, ...input }), ago(minutes));
    const note = (minutes: number, input: Partial<NotificationInput> & { key: string }) =>
      void this.recordNotification(notification(input), ago(minutes));

    // Earlier today: replies your agent proposed and you approved, the record
    // the brief's "Always allow" counts.
    const approved = new Map<string, number>();
    for (const [minutes, title, label] of [
      [320, "Replied to Priya about the offsite budget", "DM · Priya Nair"],
      [280, "Sent Tomás the release notes", "DM · Tomás Reid"],
      [230, "Answered Jordan's question about seats", "DM · Jordan Lee"],
    ] as const) {
      approved.set(title, ago(minutes));
      done(minutes, { app: "chat", source_label: label, method: "send_message", undoable: true, title, why: "Drafted from the thread; you approved it." });
    }
    // What your agent got on with by itself.
    done(190, { app: "issues", source_label: "Hyperfeed", method: "create_issue", title: "Filed HF-52 from Tomás's bug report", why: "Tomás reported it in #eng; you asked me to file reports like that." });
    done(170, { app: "sheets", source_label: "Metrics", method: "set_cells", undoable: true, title: "Refreshed last week's numbers in Metrics", why: "The board deck reads from it." });
    done(140, { app: "crm", source_label: "Acme · Sales", method: "add_note", undoable: true, title: "Logged the Northwind call notes on the deal", why: "From the call summary in #sales." });
    done(120, { app: "chat", source_label: "#launch", method: "send_message", undoable: true, title: "Shared the launch checklist in #launch", why: "Ronit asked for it this morning." });
    // Your team, around you: nothing here needed you, so it is filtered out.
    const general = ["Lunch order closes at 12", "Who has the HDMI adapter?", "Office closed Monday", "New coffee machine is in", "Reminder: expenses by Friday"];
    general.forEach((text, i) =>
      note(300 - i * 40, {
        key: `chat-general:${i}`,
        app: "chat",
        source_context: "chat-general",
        source_label: "#general",
        from: ["Ana Ruiz", "Ben Okafor", "People team", "Ana Ruiz", "Finance"][i]!,
        title: "Posted in #general",
        body: text,
        event: "MessageSent",
      }),
    );
    ["Edited the pricing table", "Renamed a section", "Resolved a comment"].forEach((title, i) =>
      note(200 - i * 30, { key: `docs-pricing:${i}`, app: "docs", source_context: "docs-context", source_label: "Pricing v4", from: "Maya Ortiz", title, event: "DocumentChanged" }),
    );
    note(25, { key: "chat-launch:t:0", app: "chat", source_label: "#launch", from: "Ronit Cohen", title: "Posted in #launch", body: "Board deck review moved to 2pm.", event: "MessageSent" });
    note(15, { key: "chat-launch:t:1", app: "chat", source_label: "#launch", from: "Tomás Reid", title: "Posted in #launch", body: "QA signs off the release tonight.", event: "MessageSent" });

    // The stand-up: a chain of one.
    done(105, {
      app: "chat",
      source_label: "#eng-standup",
      method: "send_message",
      undoable: true,
      title: "Posted your stand-up",
      body: "Yesterday: shipped feed grouping. Today: HF-31 and the reconnect bug. Blockers: none.",
      why: "Daily routine you set up, drafted from yesterday's closed issues.",
    });

    // Northwind: a failed CRM update, then a reply the agent drafted for you.
    void this.recordAction(
      action({
        app: "crm",
        source_label: "Acme · Sales",
        method: "update_deal",
        title: 'Couldn\'t move deal "Northwind" to Negotiation',
        why: "Jordan at Northwind asked for the contract terms.",
        outcome: "failed",
        note: "No write grant in the Sales group yet.",
        chain: "northwind",
        ...exec,
      }),
      ago(93),
    );
    void this.recordAction(
      action({
        app: "chat",
        source_label: "DM · Jordan Lee",
        method: "send_message",
        undoable: true,
        title: "Reply to Jordan with the contract terms",
        why: "Jordan asked for terms; I drafted a reply from the deal notes.",
        outcome: "proposed",
        chain: "northwind",
        ask: {
          kind: "reply",
          prompt: "Send to Jordan",
          options: [],
          draft: "Hi Jordan, terms are attached: 12 months, net 30, annual billing. Happy to talk through them Thursday.",
        },
      }),
      ago(90),
    );

    // The issue tracker assigns you something; you decide in place.
    note(64, {
      key: "issues-ctx:a>b:0",
      app: "issues",
      source_label: "Hyperfeed",
      from: "Tomás Reid",
      title: "Assigned HF-31 to you",
      body: "Notification grouping drops events when two apps emit in the same block.",
      event: "IssueAssigned",
      needs_you: true,
      ask: { kind: "choose", prompt: "Take it?", options: ["Take it this sprint", "Next sprint", "Hand back to Tomás"], draft: "" },
      item_type: "assignment",
      fields: JSON.stringify({ from: "Tomás Reid", what: "HF-31", detail: "Notification grouping drops events when two apps emit in the same block.", due: "This sprint" }),
    });

    // A calendar invite, answered straight into Calendar.
    note(20, {
      key: "cal-ctx:g>h:0",
      app: "calendar",
      source_label: "Design team",
      from: "Maya Ortiz",
      title: "Invited you to Q3 planning",
      body: "",
      event: "CalendarEventCreated",
      needs_you: true,
      ask: { kind: "choose", prompt: "Going?", options: ["Accept", "Decline"], draft: "" },
      item_type: "invite",
      fields: JSON.stringify({ from: "Maya Ortiz", what: "Q3 planning", when: "Thu 10:00–11:00", where: "Design team" }),
      reply_call: JSON.stringify({ method: "respond", args: { event_id: "evt-q3", answer: "=answer" } }),
    });

    // The agent commented without asking: a breach to keep or undo.
    done(52, {
      app: "docs",
      source_label: "Pricing v4",
      method: "add_comment",
      undoable: true,
      title: 'Left 6 comments on "Pricing v4"',
      body: "Flagged two numbers that disagree with the Metrics sheet.",
      why: "You asked for a review before the pricing call.",
    });

    // A poll you vote in from the feed.
    note(40, {
      key: "vote-ctx:c>d:0",
      app: "vote",
      source_label: "Team offsite",
      from: "Priya Nair",
      title: 'Vote: "Offsite location"',
      body: "",
      event: "PollCreated",
      ask: { kind: "choose", prompt: "Your vote", options: ["Lisbon", "Berlin", "Remote"], draft: "" },
      item_type: "poll",
      fields: JSON.stringify({ from: "Priya Nair", question: "Offsite location", options: ["Lisbon", "Berlin", "Remote"], closes_at: "Tomorrow 18:00" }),
    });

    // #launch: Maya's mention starts a chain the agent works through.
    note(6, {
      key: "chat-launch:e>f:0",
      app: "chat",
      source_label: "#launch",
      from: "Maya Ortiz",
      title: "Mentioned you",
      body: "Can your agent pull last week's numbers into the board deck before 2? And we need the Northwind NDA out today.",
      event: "MessageSent",
      needs_you: true,
      ask: { kind: "reply", prompt: "Reply in #launch", options: ["On it", "After 2pm", "Can you send the deck link?"], draft: "" },
      // Typed by the Chat lens: your reply goes straight into #launch.
      item_type: "message",
      fields: JSON.stringify({ from: "Maya Ortiz", from_id: "maya", text: "Can your agent pull last week's numbers…", where: "#launch", is_dm: false }),
      reply_call: JSON.stringify({"method": "send_message", "args": {"message": "=answer", "mentions": [], "mentions_usernames": [], "parent_message": null, "timestamp": "=str(now_s())", "files": null, "images": null}}),
    });
    done(4, {
      app: "sheets",
      source_label: "Q3 board deck",
      method: "set_cells",
      undoable: true,
      title: 'Pulled 4 KPIs into "Q3 board deck"',
      body: "Revenue, active teams, churn and NPS for last week, with source cells linked.",
      why: "Maya asked for last week's numbers before 2.",
      chain: "chat-launch:e>f:0",
    });
    void this.recordAction(
      action({
        app: "calendar",
        source_label: "Design team",
        method: "create_event",
        undoable: true,
        title: "Book 20 minutes with Maya to go through the numbers",
        why: "The board deck is due at 2; both of you are free at these times.",
        outcome: "proposed",
        chain: "chat-launch:e>f:0",
        ask: { kind: "choose", prompt: "Pick a slot", options: ["Today 12:30", "Today 13:15", "Tomorrow 09:30"], draft: "" },
      }),
      ago(2),
    );
    void this.recordAction(
      action({
        app: "sign",
        source_label: "Acme · Legal",
        method: "request_signature",
        category: "sign",
        title: 'Prepared "Vendor NDA — Northwind" for your signature',
        body: "Two fields were filled from the CRM deal.",
        why: "Maya asked to get the NDA out today. Signatures always need your approval.",
        outcome: "proposed",
        chain: "chat-launch:e>f:0",
      }),
      ago(1),
    );
    // The replies you approved: proposed, approved by you, then carried out.
    for (const item of [...this.items.values()]) {
      const at = approved.get(item.title);
      if (at === undefined || item.kind !== "action") continue;
      this.put({
        ...item,
        history: [
          { status: "pending", note: "", at: at - 4 * MINUTE },
          { status: "approved", note: "", at: at - 2 * MINUTE },
          { status: "done", note: "Carried out by your agent.", at },
        ],
      });
    }
    // Your agent tells the launch chain as one card, from what it read there.
    this.situationRows.set("chat-launch:e>f:0", {
      chain: "chat-launch:e>f:0",
      headline: "Maya needs the board numbers and the Northwind NDA before 2",
      summary:
        "Maya asked in #launch for last week's numbers in the board deck and the NDA out today. The numbers are in the deck already; the NDA waits for your signature, and Ronit moved the deck review to 2pm.",
      recommend: "Sign the NDA now, then take the 12:30 slot with Maya to go through the numbers.",
      reason: "The board deck review is at 2pm, and the NDA has to go out today.",
      score: 85,
      due_at: now + 40 * MINUTE,
      sources: 6,
      apps: 3,
      author: "Hyperfeed",
      draft: "",
      draft_for: "",
      updated_at: now,
    });
    // Jordan's reply goes ahead at the end of the day unless you stop it.
    const jordan = [...this.items.values()].find((i) => i.title === "Reply to Jordan with the contract terms");
    if (jordan) this.autorunRows.set(jordan.id, { chain: jordan.chain, at: now + 80 * MINUTE, set_at: ago(30), stopped_at: 0, fired_at: 0 });
  }

  /** The "simulate" button: what an agent might do next, recorded through the rules. */
  async simulateAgent(): Promise<FeedItem> {
    const ideas: Partial<ActionInput>[] = [
      { app: "chat", source_label: "#launch", method: "send_message", title: "Shared the deck link in #launch", undoable: true, chain: "chat-launch:e>f:0" },
      { app: "calendar", source_label: "Design team", method: "create_event", title: "Booked a focus block · Fri 10:00", undoable: true },
      { app: "crm", source_label: "Acme · Sales", method: "add_contact", title: "Added Jordan Lee (Northwind) as a contact", category: "new_contact", chain: "northwind" },
      { app: "docs", source_label: "Pricing v4", method: "delete_comment", title: "Removed a stale comment on Pricing v4", category: "delete" },
    ];
    const idea = ideas[(this.nextId - 1) % ideas.length] ?? ideas[0]!;
    const verdict = this.verdict(idea.app ?? "chat", idea.category ?? "", true);
    // A well-behaved agent asks when the rules say ask, and acts otherwise.
    return this.recordAction(
      action({ ...idea, why: "Simulated: what your agent might do next.", outcome: verdict.decision === "act" ? "done" : "proposed" }),
    );
  }
}

/** Mirrors the contract's `underway`: a row still being carried, which leads its chain over settled ones. */
function underway(i: FeedItem): boolean {
  if (i.kind === "action") return ["approved", "retrying", "undo_requested"].includes(i.status);
  if (i.kind === "message") return i.from === "you" && (i.status === "waiting" || i.status === "thinking");
  return i.kind === "notification" && i.status === "answered";
}

function action(input: Partial<ActionInput>): ActionInput {
  return {
    app: "chat",
    source_context: `${input.app ?? "chat"}-context`,
    source_label: "",
    method: "",
    category: "",
    writes: true,
    undoable: false,
    title: "",
    body: "",
    why: "",
    outcome: "done",
    intent_hash: "",
    executor: "",
    note: "",
    chain: "",
    ask: NO_ASK,
    grant: "",
    subject: "",
    send_call: "",
    ...input,
  };
}

function notification(input: Partial<NotificationInput> & { key: string }): NotificationInput {
  return {
    app: "chat",
    source_context: `${input.app ?? "chat"}-context`,
    source_label: "",
    from: "",
    title: "",
    body: "",
    event: "",
    needs_you: false,
    chain: "",
    ask: NO_ASK,
    item_type: "",
    fields: "",
    reply_call: "",
    ...input,
  };
}

function fakeHash(n: number): string {
  let h = 2166136261 ^ n;
  let out = "";
  for (let i = 0; i < 16; i++) {
    h = Math.imul(h ^ (h >>> 13), 16777619) >>> 0;
    out += (h & 0xff).toString(16).padStart(2, "0");
  }
  return out;
}

function copy(item: FeedItem): FeedItem {
  return {
    ...item,
    ask: { ...item.ask, options: [...item.ask.options] },
    history: item.history.map((s: Step) => ({ ...s })),
    attachments: item.attachments.map((a) => ({ ...a })),
  };
}

function blank(id: string, kind: FeedItem["kind"], app: string, at: number, chain: string, ask: Ask): FeedItem {
  return {
    id,
    kind,
    chain,
    chain_len: 1,
    chain_at: at,
    app,
    source_context: "",
    source_label: "",
    title: "",
    body: "",
    at,
    needs_you: false,
    status: "",
    status_at: at,
    note: "",
    ask,
    history: [],
    method: "",
    category: "",
    why: "",
    intent_hash: "",
    executor: "",
    undoable: false,
    breach: "",
    reviewed_at: 0,
    from: "",
    event: "",
    seen: kind !== "notification",
    reply_to: "",
    item_type: "",
    fields: "",
    reply_call: "",
    doing: "",
    doing_at: 0,
    attachments: [],
    steps: [],
    draft: "",
    stop_at: 0, headline: "", mode: "",
    superseded_by: "",
    answers: "",
    answers_superseded: false, held_by: "", held_since: 0, subject: "",
  };
}

/** What a call is, once the app's approved actions have had their say. Mirrors the contract's `Resolved`. */
interface Resolved {
  category: string;
  writes: boolean;
  action?: ActionDef;
  mode: ActionMode;
  uncovered: boolean;
}

function copySet(s: ActionSetView): ActionSetView {
  return { ...s, actions: s.actions.map((a) => ({ ...a, methods: [...a.methods] })) };
}
