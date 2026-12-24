import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { ActionMode, AgentMode, NotificationMode } from "./backend";
import { messageOf, type Feed, type PushState } from "./useFeed";
import { Badge, NewFeedButton, type NewFeed } from "./FeedView";
import { appKeyForPackage, appLook, CORE_PACKAGES, DEFAULT_APPS } from "./apps";
import { GUARD_LABELS, TYPE_LABELS } from "./format";
import type { ActionSetView, Folder, LensView, ReachLine, RuleProposalView, RuleView } from "./hyperfeedTypes";
import { groupSets, modeOf } from "./actions/actions";
import type { Preview, PreviewRow } from "./preview";
import { currentEndpoint, deviceName, inputOf, pushSupported, subscribe, unsubscribe } from "./push";
import { AGENT_LIVE_MS } from "./theme";
import { DEFAULT_LANGUAGE, LANGUAGES, languageOf, languageRule } from "./language";
import { ConnectedAppsSection, type ConnectedApps } from "./ConnectedApps";
import { assignedAgent, CODE_APP, privateAgents } from "./assignments";

const AGENT_OPTIONS: { id: AgentMode; label: string }[] = [
  { id: "act", label: "Act" },
  { id: "ask", label: "Ask first" },
  { id: "read", label: "Read only" },
  { id: "off", label: "Off" },
];

const NOTIFICATION_OPTIONS: { id: NotificationMode; label: string }[] = [
  { id: "push", label: "Feed + push" },
  { id: "feed", label: "Feed" },
  { id: "mute", label: "Mute" },
];

/** The parts of Settings, each its own page under `/settings/<id>`. */
export type SettingsSection = "controls" | "apps" | "actions" | "rules" | "agents" | "lenses" | "alerts";

const SECTIONS: { id: SettingsSection; label: string; hint: string }[] = [
  { id: "controls", label: "Controls", hint: "What your agent may do, and what always asks you" },
  { id: "apps", label: "Connected apps", hint: "Which Calimero apps send this feed what needs you" },
  { id: "actions", label: "Actions", hint: "What your agent can do in each app, one action at a time" },
  { id: "rules", label: "Rules", hint: "The language your agents answer in, rules every agent keeps, and rules for one agent" },
  { id: "agents", label: "Agents", hint: "Who works for this feed, and what each can reach" },
  { id: "lenses", label: "Lenses", hint: "What your feed reads from each app" },
  { id: "alerts", label: "Alerts", hint: "Push to your phone" },
];

/** `/settings/<id>` names a section; anything else is Controls. */
export function settingsSection(id: string | undefined): SettingsSection {
  return SECTIONS.some((s) => s.id === id) ? (id as SettingsSection) : "controls";
}

/**
 * Settings, one section at a time: Controls (per-app permissions, pause,
 * guards), Actions (what your agent can do in each app, action by action), Rules (the language your agent answers in, your standing rules and
 * the ones it suggests), Agents (who reports in, what each can reach, how to
 * connect one), Connected apps (what sends to the feed), Lenses (what the feed reads from each app) and Alerts (phone
 * push). A section a feed cannot have, such as Alerts on a feed made before
 * push, is not listed.
 */
export function SettingsView({
  feed,
  contextId,
  preview,
  newFeed,
  section,
  base = "",
  installed = null,
  install = null,
  connected,
}: {
  feed: Feed;
  contextId: string | null;
  /** The Calimero apps that send to this feed; absent in the demo. */
  connected?: ConnectedApps;
  /** The apps installed on your node, by key; null in the demo, or until the node says. */
  installed?: string[] | null;
  /** Install a core app on your node by its package; null where it can't. */
  install?: ((pkg: string) => Promise<void>) | null;
  preview?: Preview;
  newFeed?: NewFeed;
  section: SettingsSection;
  /** Where the app is mounted: "" on your node, "/demo" in the demo. */
  base?: string;
}) {
  const { settings } = feed;
  const sections = SECTIONS.filter((s) => (s.id === "alerts" ? Boolean(feed.loadPush) : s.id === "apps" ? Boolean(connected) : true));
  const current = sections.some((s) => s.id === section) ? section : "controls";

  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Settings">
        {sections.map((s) => {
          const count =
            s.id === "lenses"
              ? feed.lenses.filter((l) => l.status === "proposed").length
              : s.id === "actions"
                ? feed.actionSets.filter((a) => a.status === "proposed").length
              : s.id === "rules"
                ? (settings?.rule_proposals?.length ?? 0)
                : 0;
          return (
            <Link
              key={s.id}
              to={`${base}/settings/${s.id}`}
              className={s.id === current ? "on" : ""}
              aria-current={s.id === current ? "page" : undefined}
              title={s.hint}
            >
              <span>{s.label}</span>
              {count > 0 && (
                <span className="count" aria-label={`${count} waiting for you`}>
                  {count}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="settings-body">
        {feed.error && (
          <div className="error" role="alert">
            <span>{feed.error}</span>
            <button type="button" className="ghost small" onClick={feed.dismissError}>
              Dismiss
            </button>
          </div>
        )}
        {!settings ? (
          <div className="empty">Loading your settings…</div>
        ) : current === "controls" ? (
          <ControlsSection feed={feed} installed={installed} install={install} />
        ) : current === "apps" && connected ? (
          <ConnectedAppsSection apps={connected} />
        ) : current === "actions" ? (
          <ActionsSection feed={feed} newFeed={newFeed} />
        ) : current === "rules" ? (
          <RulesSection feed={feed} />
        ) : current === "agents" ? (
          <AgentsSection feed={feed} contextId={contextId} installed={installed} install={install} />
        ) : current === "lenses" ? (
          <LensesSection feed={feed} preview={preview} newFeed={newFeed} />
        ) : (
          <PhoneAlerts feed={feed} />
        )}
      </div>
    </div>
  );
}

/**
 * What a control was just set to, shown until the contract's answer is read
 * back. Without it a checkbox snaps back to its old state for the length of
 * the round trip, which reads as the click not having worked.
 */
function usePending() {
  const [pending, setPending] = useState<Record<string, string | boolean>>({});
  const write = async (key: string, value: string | boolean, call: () => Promise<void>) => {
    setPending((p) => ({ ...p, [key]: value }));
    try {
      await call();
    } finally {
      setPending((p) => {
        const next = { ...p };
        delete next[key];
        return next;
      });
    }
  };
  return { pending, write };
}

/** Hyperfeed's own recommendations: on or off, what they used today, and why they are missing. */
function RecommendationsPanel({ feed }: { feed: Feed }) {
  const { pending, write } = usePending();
  const { ai } = feed;
  if (!ai) return null;
  const on = Boolean(pending.ai ?? ai.on);
  return (
    <section className="panel wide" aria-labelledby="h-ai">
      <h2 id="h-ai">Recommendations</h2>
      <label className="switch">
        <input
          type="checkbox"
          checked={on}
          disabled={!ai.available || !feed.setAi}
          onChange={(e) => {
            const next = e.target.checked;
            void write("ai", next, () => feed.setAi?.(next) ?? Promise.resolve());
          }}
        />
        <span>Let Hyperfeed read what needs you and recommend what to do</span>
      </label>
      <p className="muted">
        {ai.available
          ? "What needs you, and what you write in Chat, goes to a language model through Calimero's Confidential Inference. It writes each card, drafts your replies and answers you. It cannot act in your apps, and it never reads an app you set to Off or anything while your agent is paused."
          : "This feed has no Confidential Inference to ask, so its cards follow fixed rules and only an agent you connect can write recommendations."}
      </p>
      {ai.on && (
        <p className="muted small">
          {ai.used_today} of {ai.daily_limit} requests used today{ai.error ? ` · last one failed: ${ai.error}` : ""}
        </p>
      )}
    </section>
  );
}

/** Per-app permissions and notifications, pause, and the guards. */
function ControlsSection({
  feed,
  installed,
  install,
}: {
  feed: Feed;
  installed: string[] | null;
  install: ((pkg: string) => Promise<void>) | null;
}) {
  const { settings, page } = feed;
  const { pending, write } = usePending();

  // On your node: the core apps, set app by app where installed and offered
  // for install where not, and mero-bot (the tools on your computer) once an
  // agent reports in or it has a policy or rows. Until the node says (and in
  // the demo): every app with a policy, every app in the feed, and the usual ones.
  const missing = useMemo(
    () => (installed ? CORE_PACKAGES.filter((pkg) => !installed.includes(appKeyForPackage(pkg, ""))) : []),
    [installed],
  );
  const apps = useMemo(() => {
    if (installed) {
      const keys = new Set(CORE_PACKAGES.map((pkg) => appKeyForPackage(pkg, "")).filter((k) => installed.includes(k)));
      const code =
        (settings?.agents?.length ?? 0) > 0 ||
        (settings?.policies ?? []).some((p) => p.app === CODE_APP) ||
        (page?.apps ?? []).some((a) => a.app === CODE_APP);
      if (code) keys.add(CODE_APP);
      return [...keys];
    }
    const keys = new Set(DEFAULT_APPS);
    for (const p of settings?.policies ?? []) keys.add(p.app);
    for (const a of page?.apps ?? []) keys.add(a.app);
    return [...keys];
  }, [installed, settings, page]);

  if (!settings) return null;

  const policyOf = (app: string) => {
    const stored = settings.policies.find((p) => p.app === app) ?? { app, agent: "ask", notifications: "feed" };
    return {
      agent: String(pending[`agent:${app}`] ?? stored.agent) as AgentMode,
      notifications: String(pending[`notifications:${app}`] ?? stored.notifications) as NotificationMode,
    };
  };

  return (
    <div className="controls">
      <RecommendationsPanel feed={feed} />
      <section className="panel wide" aria-labelledby="h-apps">
        <h2 id="h-apps">What your agent may do, app by app</h2>
        <p className="muted">
          "Act" lets the agent sign warrants in that app without asking. An app you never set asks first. Muting
          hides an app's notifications; they are still recorded, so unmuting brings them back.
        </p>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">App</th>
                <th scope="col">Agent</th>
                <th scope="col">Notifications</th>
              </tr>
            </thead>
            <tbody>
              {apps.map((app) => {
                const policy = policyOf(app);
                const look = appLook(app);
                return (
                  <tr key={app}>
                    <th scope="row">
                      <span className="app-cell">
                        <Badge app={app} size="sm" />
                        {look.name}
                      </span>
                    </th>
                    <td>
                      <Segmented
                        label={`Agent permission in ${look.name}`}
                        value={policy.agent}
                        options={AGENT_OPTIONS}
                        disabled={feed.busy}
                        onChange={(agent) =>
                          void write(`agent:${app}`, agent, () => feed.setPolicy(app, agent, policy.notifications))
                        }
                      />
                    </td>
                    <td>
                      <Segmented
                        label={`Notifications from ${look.name}`}
                        value={policy.notifications}
                        options={NOTIFICATION_OPTIONS}
                        disabled={feed.busy}
                        onChange={(n) =>
                          void write(`notifications:${app}`, n, () => feed.setPolicy(app, policy.agent, n))
                        }
                      />
                    </td>
                  </tr>
                );
              })}
              {missing.map((pkg) => (
                <InstallRow key={pkg} pkg={pkg} install={install} />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="side">
        <section className="panel" aria-labelledby="h-pause">
          <h2 id="h-pause">Pause</h2>
          <p className="muted">While paused, everything the agent wants to write waits for your approval.</p>
          <button
            type="button"
            className={settings.paused ? "primary" : "ghost"}
            disabled={feed.busy}
            onClick={() => void feed.setPaused(!settings.paused)}
          >
            {settings.paused ? "Resume agent" : "Pause agent"}
          </button>
        </section>

        <section className="panel" aria-labelledby="h-guards">
          <h2 id="h-guards">Always ask me before</h2>
          <p className="muted">These override "Act" in every app.</p>
          {settings.guards.map((g) => {
            const enabled = Boolean(pending[`guard:${g.category}`] ?? g.enabled);
            return (
              <label key={g.category} className="check">
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={feed.busy}
                  onChange={() => void write(`guard:${g.category}`, !enabled, () => feed.setGuard(g.category, !enabled))}
                />
                <span>{GUARD_LABELS[g.category] ?? g.category}</span>
              </label>
            );
          })}
        </section>
      </div>
    </div>
  );
}

/** Who reports in to this feed, what each can reach on its computer, and how to connect one. */
function AgentsSection({
  feed,
  contextId,
  installed,
  install,
}: {
  feed: Feed;
  contextId: string | null;
  installed: string[] | null;
  install: ((pkg: string) => Promise<void>) | null;
}) {
  const settings = feed.settings;
  const ownerName = usePersonName(feed, settings?.owner);
  if (!settings) return null;
  const now = Date.now();
  const privates = new Set(privateAgents(settings));
  return (
    <div className="controls">
      <section className="panel wide" aria-labelledby="h-agents">
        <h2 id="h-agents">Your agents</h2>
        {settings.agents.length === 0 ? (
          <p className="muted">No agent has reported in yet. Connect one below.</p>
        ) : (
          <ul className="agent-list">
            {settings.agents.map((a) => {
              const live = now - a.seen_at < AGENT_LIVE_MS;
              return (
                <li key={a.name}>
                  <span className="mono">{a.name}</span>
                  {privates.has(a.name) && (
                    <span className="pill" title="Every model it runs is attested: no one, Calimero included, can read what it is told">
                      Private
                    </span>
                  )}
                  <span className={`pill ${live ? "pill-good" : "pill-bad"}`}>
                    {live ? "Live" : `Last seen ${new Date(a.seen_at).toLocaleString()}`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* A feed made before agent accounts has no `agent_accounts` in its settings, and no setter. */}
      {feed.addAgentAccount && Array.isArray(settings.agent_accounts) && <AgentAccounts feed={feed} />}

      {/* A feed made before assignments has no `assignments` in its settings, and no setter. */}
      {feed.setAssignment && Array.isArray(settings.assignments) && <AgentAssignments feed={feed} installed={installed} install={install} />}

      {/* A feed made before access has no `access` in its settings, and no setter. */}
      {feed.setAccess && Array.isArray(settings.access) && <AgentReach feed={feed} />}

      <section className="panel" aria-labelledby="h-agent">
        <h2 id="h-agent">Connect your agent</h2>
        <p className="muted">
          Run <strong>mero-bot</strong> on the machine with this node: it finds this feed by itself, checks every
          call it makes against your controls, logs what it does here, and carries out what you approve or answer.
          Any other agent uses the same API: <code>check_action</code> before acting, <code>record_action</code>{" "}
          to log or propose, <code>complete_action</code> after your decision.
        </p>
        <dl className="facts">
          <div className="fact">
            <dt>Feed context</dt>
            <dd className="mono">{contextId ?? "demo — not on a node"}</dd>
          </div>
          <div className="fact">
            <dt>Owner</dt>
            {ownerName ? (
              <dd>
                {ownerName} <span className="mono muted">{settings.owner}</span>
              </dd>
            ) : (
              <dd className="mono">{settings.owner}</dd>
            )}
          </div>
        </dl>
      </section>
    </div>
  );
}

/** `identity`'s name from the namespace (`Feed.namePerson`), `""` until known or off a node. */
function usePersonName(feed: Feed, identity: string | undefined): string {
  const { namePerson } = feed;
  const [name, setName] = useState("");
  useEffect(() => {
    setName("");
    if (!namePerson || !identity) return;
    let live = true;
    namePerson(identity)
      .then((n) => live && setName(n))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [namePerson, identity]);
  return name;
}

/** What your feed reads from each app: the lenses your agent proposed, and yours to approve. */
function LensesSection({ feed, preview, newFeed }: { feed: Feed; preview?: Preview; newFeed?: NewFeed }) {
  return (
    <div className="controls">
      <section className="panel full" aria-labelledby="h-lenses">
        <h2 id="h-lenses">What your feed reads from each app</h2>
        <p className="muted">
          Your agent reads each app's ABI and writes a lens: which events matter to you, what kind of item each
          becomes, and how your answer goes back. Nothing is recorded from an app until you approve its lens, and a
          new app version is learned again.
        </p>
        {feed.outdated ? (
          <p className="notice">
            Your feed was made by an earlier Hyperfeed. It still works, but it can't hold lenses or typed items: those need a feed made by the Hyperfeed installed now.
            {newFeed && <NewFeedButton newFeed={newFeed} />}
          </p>
        ) : feed.lenses.length === 0 ? (
          <p className="muted">Nothing learned yet. Chat, Calendar, Sheets, Issues, CRM, Sign and Pass use the lenses this app ships.</p>
        ) : (
          <ul className="lenses">
            {feed.lenses.map((l) => (
              <LensRow key={`${l.app}@${l.application_id}`} lens={l} feed={feed} preview={preview} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const ACTION_OPTIONS: { id: ActionMode; label: string }[] = [
  { id: "", label: "Follow app" },
  { id: "act", label: "Act" },
  { id: "ask", label: "Ask first" },
  { id: "off", label: "Off" },
];

const AGENT_LABELS: Record<string, string> = Object.fromEntries(AGENT_OPTIONS.map((o) => [o.id, o.label]));

/**
 * What your agent can do in each app, one action at a time: the actions it
 * learned from each app's ABI ("Edit documents", "Delete your messages"),
 * yours to approve, then to set apart from the app's mode.
 */
function ActionsSection({ feed, newFeed }: { feed: Feed; newFeed?: NewFeed }) {
  const groups = useMemo(() => [...groupSets(feed.actionSets).entries()], [feed.actionSets]);
  return (
    <div className="controls">
      <section className="panel full" aria-labelledby="h-actions">
        <h2 id="h-actions">What your agent can do in each app</h2>
        <p className="muted">
          Your agent reads each app's ABI and groups its methods into actions you would recognise. Once you approve
          them, they decide what each call is, whatever your agent says: whether it changes anything, and which of
          your "always ask me before" switches covers it. Anything none of them names asks you every time. Set an
          action apart from its app below; your switches and the pause still win.
        </p>
        {!feed.setActionMode ? (
          <p className="notice">
            Your feed was made by an earlier Hyperfeed. It still works, but it can't hold actions: those need a feed
            made by the Hyperfeed installed now.
            {newFeed && <NewFeedButton newFeed={newFeed} />}
          </p>
        ) : groups.length === 0 ? (
          <p className="muted">
            Nothing learned yet. Until you approve an app's actions, your agent says what each call is, and your
            app modes and switches decide.
          </p>
        ) : (
          <ul className="action-apps">
            {groups.map(([app, g]) => (
              <ActionApp key={app} app={app} active={g.active} proposed={g.proposed} feed={feed} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ActionApp({
  app,
  active,
  proposed,
  feed,
}: {
  app: string;
  active?: ActionSetView;
  proposed: ActionSetView[];
  feed: Feed;
}) {
  const look = appLook(app);
  const { pending, write } = usePending();
  const appMode = feed.settings?.policies.find((p) => p.app === app)?.agent ?? "ask";
  const setMode = feed.setActionMode;
  return (
    <li className="action-app" aria-labelledby={`h-actions-${app}`}>
      <div className="lens-head">
        <Badge app={app} size="sm" />
        <h3 id={`h-actions-${app}`}>{look.name}</h3>
        <span className="muted small-text">App mode: {AGENT_LABELS[appMode] ?? appMode}</span>
      </div>
      {proposed.map((s) => (
        <div key={s.application_id} className="action-proposal">
          <p>
            <strong>
              {active ? "Your agent relearned" : "Your agent learned"} {s.actions.length} action
              {s.actions.length === 1 ? "" : "s"}
            </strong>{" "}
            <span className="muted mono" title={s.application_id}>
              {s.application_id.slice(0, 8)}
            </span>
          </p>
          <p>{s.summary}</p>
          <p className="muted small-text">{s.actions.map((a) => a.label).join(" · ")}</p>
          {active && <p className="muted small-text">The actions in force now stay until you approve these.</p>}
          <div className="actions">
            <button
              type="button"
              className="primary small"
              disabled={feed.busy}
              onClick={() => void feed.decideActions(s.app, s.application_id, "approve")}
            >
              Approve
            </button>
            <button
              type="button"
              className="ghost small"
              disabled={feed.busy}
              onClick={() => void feed.decideActions(s.app, s.application_id, "reject")}
            >
              Turn down
            </button>
          </div>
        </div>
      ))}
      {active ? (
        <ul className="action-list" aria-label={`Actions in ${look.name}`}>
          {active.actions.map((a) => {
            const mode = String(pending[`action:${app}/${a.id}`] ?? modeOf(feed.settings?.action_modes, app, a.id)) as ActionMode;
            return (
              <li key={a.id} className="action-row">
                <div className="action-text">
                  <strong>{a.label}</strong>
                  {a.description && <span className="muted small-text">{a.description}</span>}
                  <span className="action-tags">
                    {!a.writes ? (
                      <span className="pill">Only reads</span>
                    ) : (
                      a.category && <span className="pill pill-wait">Always asks: {GUARD_LABELS[a.category] ?? a.category}</span>
                    )}
                  </span>
                  <details>
                    <summary className="small-text">
                      What this covers ({a.methods.length})
                    </summary>
                    <p className="mono small-text action-methods">{a.methods.join(", ")}</p>
                  </details>
                </div>
                <Segmented
                  label={`${a.label} in ${look.name}`}
                  value={mode}
                  options={ACTION_OPTIONS}
                  disabled={feed.busy || !setMode}
                  onChange={(m) => setMode && void write(`action:${app}/${a.id}`, m, () => setMode(app, a.id, m))}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted small-text">Nothing in force yet: your agent says what each call in {look.name} is.</p>
      )}
    </li>
  );
}

/**
 * Push to your phone: this device subscribes with your agent's runtime's key,
 * and the runtime wakes it when something needs you and you have not seen it
 * for a minute. Every subscribed device is listed, and each can be taken off.
 */
function PhoneAlerts({ feed }: { feed: Feed }) {
  const [push, setPush] = useState<PushState | null>(null);
  const [mine, setMine] = useState<string | null>(null);
  const [quiet, setQuiet] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const supported = pushSupported();

  const loadPush = feed.loadPush;
  const load = useCallback(async () => {
    if (!loadPush) return;
    try {
      const [p, e] = await Promise.all([loadPush(), currentEndpoint().catch(() => null)]);
      setPush(p);
      setMine(e);
    } catch (e) {
      setProblem(messageOf(e));
    }
  }, [loadPush]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!push) return null;
  const key = push.key.public_key;
  const here = mine ? push.devices.find((d) => d.endpoint === mine) : undefined;

  const start = async () => {
    if (!feed.addPushDevice) return;
    setWorking(true);
    setProblem(null);
    try {
      const sub = await subscribe(key);
      await feed.addPushDevice(inputOf(sub, deviceName(navigator.userAgent), quiet, key));
    } catch (e) {
      setProblem(messageOf(e));
    } finally {
      setWorking(false);
      await load();
    }
  };
  const remove = async (endpoint: string) => {
    if (!feed.removePushDevice) return;
    setWorking(true);
    setProblem(null);
    try {
      if (endpoint === mine) await unsubscribe().catch(() => undefined);
      await feed.removePushDevice(endpoint);
    } finally {
      setWorking(false);
      await load();
    }
  };

  return (
    <section className="panel" aria-labelledby="h-push">
      <h2 id="h-push">Phone alerts</h2>
      <p className="muted">
        Your agent's runtime wakes your phone when something needs you and you haven't seen it for a minute. Each push is
        encrypted to the device: the push service sees only that one was sent.
      </p>
      {!key ? (
        <p className="muted">Start mero-bot against this feed first: it sets the key your devices subscribe with.</p>
      ) : !supported ? (
        <p className="muted">This browser can't take pushes. On an iPhone, add Hyperfeed to your Home Screen and open it from there.</p>
      ) : here ? (
        <p className="muted">This device gets pushes{here.quiet ? ", saying only \"Something needs you\"" : ""}.</p>
      ) : (
        <>
          <label className="check">
            <input type="checkbox" checked={quiet} onChange={() => setQuiet(!quiet)} />
            <span>Quiet: say only "Something needs you", with no title or text</span>
          </label>
          <button type="button" className="primary" disabled={working || feed.busy} onClick={() => void start()}>
            Push to this device
          </button>
        </>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {push.devices.length > 0 && (
        <ul className="rules" aria-label="Devices your agent pushes to">
          {push.devices.map((d) => (
            <li key={d.endpoint} className="rule">
              <span>
                {d.name}
                {d.endpoint === mine ? " (this device)" : ""}
                {d.quiet ? " · quiet" : ""}
              </span>
              <button
                type="button"
                className="ghost small"
                disabled={working || feed.busy}
                aria-label={`Stop pushing to ${d.name}`}
                onClick={() => void remove(d.endpoint)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Agents with accounts of their own: a cloud agent is a member of the contexts
 * you invite it to, writing there under its own name. To work this feed it must
 * be added here, under the name it reports in with, and put on the feed's
 * team, which is closed to everyone else in the organization. It then does the agent's side of the feed and nothing that decides
 * for you; the drafts it writes for you to send, you send.
 */
export function AgentAccounts({ feed }: { feed: Feed }) {
  const id = useId();
  const accounts = feed.settings!.agent_accounts ?? [];
  const [account, setAccount] = useState("");
  const [name, setName] = useState("");
  const busy = feed.busy;
  const add = async () => {
    await feed.addAgentAccount!(account.trim(), name.trim());
    setAccount("");
    setName("");
  };
  return (
    <section className="panel wide" aria-labelledby="h-agent-accounts">
      <h2 id="h-agent-accounts">Cloud agents</h2>
      <p className="muted">
        A cloud agent has an account of its own: what it does in your apps carries its name, not yours. Add it here with
        the account id its page shows, then add it to this feed's team and to the apps it should work in. It drafts
        messages for you to send, and does the rest itself where you let it.
      </p>
      {accounts.length === 0 ? (
        <p className="muted">No cloud agent yet.</p>
      ) : (
        <ul className="agent-list">
          {accounts.map((a) => (
            <li key={a.account}>
              <span className="mono">{a.name}</span>
              <span className="mono muted" title={a.account}>
                {a.account.length > 16 ? `${a.account.slice(0, 8)}…${a.account.slice(-6)}` : a.account}
              </span>
              <button
                type="button"
                className="small"
                disabled={busy}
                aria-label={`Remove ${a.name}`}
                onClick={() => void feed.removeAgentAccount!(a.account)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="rule-add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label htmlFor={`${id}-account`} className="sr-only">
          Agent account id
        </label>
        <input
          id={`${id}-account`}
          className="mono"
          value={account}
          placeholder="Account id"
          onChange={(e) => setAccount(e.target.value)}
        />
        <label htmlFor={`${id}-name`} className="sr-only">
          Name it reports in with
        </label>
        <input id={`${id}-name`} value={name} placeholder="Name, like cloud" onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="primary small" disabled={busy || !account.trim() || !name.trim()}>
          Add
        </button>
      </form>
    </section>
  );
}

/**
 * Which agent works in each app: only that one takes the app's work (new
 * items, your decisions on its rows, your chats about it) and calls the app.
 * An app you leave on the default is your private agent's. Code is the app
 * "mero-bot": the tools on a computer. Only you set these; mero-bot refuses
 * `set_assignment` to the agent.
 */
function AgentAssignments({
  feed,
  installed,
  install,
}: {
  feed: Feed;
  installed: string[] | null;
  install: ((pkg: string) => Promise<void>) | null;
}) {
  const settings = feed.settings!;
  const { page } = feed;
  const { pending, write } = usePending();
  // As in Controls: on your node, Code and the core apps you have installed,
  // with Install for the rest; any app already given to an agent stays, so it
  // can be given back. Until the node says (and in the demo): the usual ones.
  const missing = useMemo(
    () => (installed ? CORE_PACKAGES.filter((pkg) => !installed.includes(appKeyForPackage(pkg, ""))) : []),
    [installed],
  );
  const apps = useMemo(() => {
    if (installed) {
      const keys = new Set([CODE_APP, ...CORE_PACKAGES.map((pkg) => appKeyForPackage(pkg, "")).filter((k) => installed.includes(k))]);
      for (const a of settings.assignments ?? []) keys.add(a.app);
      return [...keys];
    }
    const keys = new Set([CODE_APP, ...DEFAULT_APPS]);
    for (const p of settings.policies) keys.add(p.app);
    for (const a of page?.apps ?? []) keys.add(a.app);
    for (const a of settings.assignments ?? []) keys.add(a.app);
    return [...keys];
  }, [installed, settings, page]);
  const privates = privateAgents(settings);
  // Every agent that reported in or reported what it reaches, and any you assigned that hasn't yet.
  const agents = [
    ...new Set([...settings.agents.map((a) => a.name), ...(settings.reach ?? []).map((r) => r.agent), ...(settings.assignments ?? []).map((a) => a.agent)]),
  ]
    .filter(Boolean)
    .sort();
  return (
    <section className="panel wide" aria-labelledby="h-assign">
      <h2 id="h-assign">Who works in each app</h2>
      <p className="muted">
        Only the agent you pick takes an app's work and may call it. Code has no default: add your local mero-bot and give
        it Code to let your agent work with shell, files and git. When an agent meets work that needs code, it asks you
        before handing it over.
      </p>
      <p className="assign-default" aria-label="The default agent">
        <span className="muted">Default</span>
        {privates.length > 0 ? (
          <>
            <span className="pill">Private</span>
            <span className="mono">{privates.join(", ")}</span>
          </>
        ) : (
          <span>Any agent, until a private one reports in</span>
        )}
      </p>
      <ul className="assign-list">
        {apps.map((app) => {
          const code = app === CODE_APP;
          const name = code ? "Code" : appLook(app).name;
          const value = String(pending[`assign:${app}`] ?? assignedAgent(settings, app));
          // A private agent has no computer of yours: Code goes to an agent you run, like your laptop's mero-bot.
          const choices = code ? agents.filter((a) => !privates.includes(a) || a === value) : agents;
          return (
            <li key={app}>
              <span className="app-cell">
                <Badge app={app} size="sm" />
                <span className="assign-name">
                  {name}
                  {code && (
                    <small className={value ? "muted" : "assign-off"}>
                      {value ? "Shell, files and git on a computer" : "Off: no agent runs shell, files or git until you pick one"}
                    </small>
                  )}
                </span>
              </span>
              <select
                className={`assign-select ${value ? "assigned" : ""}`}
                aria-label={`Agent for ${name}`}
                value={value}
                disabled={feed.busy}
                onChange={(e) => void write(`assign:${app}`, e.target.value, () => feed.setAssignment!(app, e.target.value))}
              >
                <option value="">{code ? "Off" : "Default"}</option>
                {choices.map((a) => (
                  <option key={a} value={a}>
                    {privates.includes(a) ? `${a} · private` : a}
                  </option>
                ))}
              </select>
            </li>
          );
        })}
        {missing.map((pkg) => {
          const app = appKeyForPackage(pkg, "");
          return (
            <li key={pkg} className="not-installed">
              <span className="app-cell">
                <Badge app={app} size="sm" />
                {appLook(app).name}
              </span>
              <InstallControl pkg={pkg} install={install} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One line of what an agent reported it can reach: its profile, and where it reaches besides your apps. */
function reachLabel(l: ReachLine): string {
  const who = `${l.profile}${l.model ? ` (${l.model})` : ""}${l.attested ? ", attested" : ""}`;
  const where = [
    ...l.folders.map((f) => `${f.path}${f.write ? "" : " (read only)"}`),
    ...(l.shell ? ["shell"] : []),
    ...(l.web ? ["web"] : []),
  ];
  return `${who}: Calimero apps${where.length ? `, ${where.join(", ")}` : " only"}`;
}

const SERVES: Record<string, string> = {
  default: "Default",
  converse: "Your messages",
  triage: "New items",
  "carry-out": "Your decisions",
  learn: "Lenses",
  watch: "Watches",
  typed: "Typed",
};

/**
 * What each agent can reach on its computer besides your apps: what it
 * reported, and the folders, shell and web you let it use. Only you set these;
 * mero-bot refuses `set_access` to the agent and checks every tool call
 * against them.
 */
function AgentReach({ feed }: { feed: Feed }) {
  const settings = feed.settings!;
  const names = [
    ...new Set([...(settings.reach ?? []).map((r) => r.agent), ...(settings.access ?? []).map((a) => a.agent), ...settings.agents.map((a) => a.name)]),
  ].filter((n) => n.startsWith("mero-bot@") || (settings.access ?? []).some((a) => a.agent === n) || (settings.reach ?? []).some((r) => r.agent === n));
  return (
    <section className="panel" aria-labelledby="h-reach">
      <h2 id="h-reach">What your agents can reach</h2>
      <p className="muted">
        Besides your Calimero apps: folders on the agent's computer, a shell and the web. Only you can change these, and
        the agent's runtime checks every call against them.
      </p>
      {names.length === 0 ? (
        <p className="muted">No agent has said what it can reach yet. mero-bot does when it starts.</p>
      ) : (
        names.map((name) => <AgentAccess key={name} feed={feed} agent={name} />)
      )}
    </section>
  );
}

function AgentAccess({ feed, agent }: { feed: Feed; agent: string }) {
  const id = useId();
  const settings = feed.settings!;
  const set = (settings.access ?? []).find((a) => a.agent === agent);
  const reach = (settings.reach ?? []).find((r) => r.agent === agent);
  // What it reported for its local profile is what it uses now; start editing from that, or from nothing.
  const reported = reach?.lines.find((l) => l.folders.length > 0 || l.shell || l.web);
  const start = set ?? (reported ? { folders: reported.folders, shell: reported.shell, web: reported.web } : { folders: [], shell: false, web: false });
  const [folders, setFolders] = useState<Folder[]>(start.folders.map((f) => ({ ...f })));
  const [shell, setShell] = useState(start.shell);
  const [web, setWeb] = useState(start.web);
  const [path, setPath] = useState("");
  const [refused, setRefused] = useState<string | null>(null);
  const dirty =
    JSON.stringify({ folders, shell, web }) !== JSON.stringify({ folders: start.folders.map((f) => ({ path: f.path, write: f.write })), shell: start.shell, web: start.web });

  const add = () => {
    const p = path.trim().replace(/\/+$/, "") || path.trim();
    if (!p) return;
    if (!(p.startsWith("/") || p === "~" || p.startsWith("~/"))) return setRefused("A folder is an absolute path, or one under ~ (like ~/workspace).");
    if (p.split("/").includes("..")) return setRefused("A folder can't contain '..'.");
    if (folders.some((f) => f.path === p)) return setRefused(`${p} is already listed.`);
    setFolders([...folders, { path: p, write: false }]);
    setPath("");
    setRefused(null);
  };

  return (
    <div className="agent-access" aria-label={`What ${agent} can reach`} role="group">
      <h3 className="mono">{agent}</h3>
      {reach && (
        <ul className="reach-lines" aria-label={`What ${agent} reports`}>
          {reach.lines.map((l) => (
            <li key={`${l.serves}:${l.profile}`}>
              <strong>{SERVES[l.serves] ?? l.serves}</strong> · {reachLabel(l)}
            </li>
          ))}
        </ul>
      )}
      {!set && (
        <p className="muted">
          Not set by you: it uses its own default (the folder mero-bot sits in, read and write, with shell and web on).
        </p>
      )}
      <ul className="folders" aria-label={`Folders ${agent} may use`}>
        {folders.length === 0 && <li className="muted">No folders: your Calimero apps only.</li>}
        {folders.map((f) => (
          <li key={f.path} className="folder">
            <span className="mono">{f.path}</span>
            <label className="check">
              <input
                type="checkbox"
                checked={f.write}
                onChange={() => setFolders(folders.map((x) => (x.path === f.path ? { ...x, write: !x.write } : x)))}
              />
              <span>Can write</span>
            </label>
            <button type="button" className="ghost small" aria-label={`Remove ${f.path}`} onClick={() => setFolders(folders.filter((x) => x.path !== f.path))}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <form
        className="folder-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <label htmlFor={`${id}-folder`} className="sr-only">
          Add a folder
        </label>
        <input id={`${id}-folder`} value={path} placeholder="Add a folder, like ~/workspace" onChange={(e) => setPath(e.target.value)} />
        <button type="submit" className="ghost small" disabled={!path.trim()}>
          Add
        </button>
      </form>
      {refused && (
        <p className="error-inline" role="alert">
          {refused}
        </p>
      )}
      <label className="check">
        <input type="checkbox" checked={shell} onChange={() => setShell(!shell)} />
        <span>Shell: runs commands as you, and is not limited to these folders</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={web} onChange={() => setWeb(!web)} />
        <span>Web: fetch pages and search</span>
      </label>
      <button type="button" className="primary small" disabled={feed.busy || !dirty} onClick={() => void feed.setAccess?.(agent, folders, shell, web)}>
        Save
      </button>
    </div>
  );
}

/** Rules a feed holds at once, as the contract counts them (`MAX_RULES`). */
const MAX_RULES = 30;
/** One rule's length, as the contract allows it (`MAX_RULE`). */
const MAX_RULE = 280;

/** Rules to start from, offered while you have none of your own. */
const EXAMPLE_RULES = [
  "Never push to main: open a PR instead",
  "Ask me before messaging anyone new",
  "Keep answers short",
];

/**
 * Settings → Rules: the language your agents answer in, then your general
 * rules, short lines every agent keeps to on every turn, then rules for one
 * agent only, which it keeps on top of those. Only you add or remove them;
 * one your agent suggests after you corrected it waits here with one-tap
 * Approve, which adds it as yours. The language is a standing rule in a fixed
 * wording (see language.ts), shown as a picker rather than in the list.
 */
function RulesSection({ feed }: { feed: Feed }) {
  const rules = feed.settings?.rules ?? [];
  const suggested = feed.settings?.rule_proposals ?? [];
  const spoken = rules.filter((r) => languageOf(r.text) !== null);
  const others = rules.filter((r) => languageOf(r.text) === null);
  return (
    <div className="rules-page">
      <LanguageRule feed={feed} spoken={spoken} />
      {suggested.length > 0 && (
        <section className="panel" aria-labelledby="h-suggested">
          <div className="panel-head">
            <h2 id="h-suggested">Suggested by your agent</h2>
            <span className="pill pill-wait">{suggested.length} waiting</span>
          </div>
          <p className="muted">Your agent suggests these after you corrected it. Nothing changes until you approve one.</p>
          <ul className="rule-suggestions" aria-label="Rules your agent suggests">
            {suggested.map((p) => (
              <RuleSuggestion key={p.id} proposal={p} feed={feed} />
            ))}
          </ul>
        </section>
      )}
      <StandingRules feed={feed} rules={others} total={rules.length} />
      {feed.addAgentRule && Array.isArray(feed.settings?.agent_rules) && <AgentRules feed={feed} general={others.length} />}
    </div>
  );
}

/** The language your agent answers in: English until you pick another. */
function LanguageRule({ feed, spoken }: { feed: Feed; spoken: RuleView[] }) {
  const id = useId();
  const [picking, setPicking] = useState<string | null>(null);
  // Two language rules (one approved from a suggestion on top of yours): the newest wins.
  const newest = spoken[spoken.length - 1];
  const set = newest ? languageOf(newest.text) : null;
  const shown = picking ?? set ?? DEFAULT_LANGUAGE;
  const options = LANGUAGES.some((l) => l.name === shown) ? LANGUAGES : [...LANGUAGES, { name: shown, native: shown }];
  const pick = async (language: string) => {
    if (language === set && spoken.length === 1) return;
    setPicking(language);
    try {
      // Removed first, so a feed at its limit of rules can still change language.
      for (const r of spoken) await feed.removeRule(r.id);
      await feed.addRule(languageRule(language));
    } finally {
      setPicking(null);
    }
  };
  return (
    <section className="panel rules-language" aria-labelledby="h-language">
      <div className="panel-head">
        <h2 id="h-language">Language</h2>
        {!set && <span className="pill">Default</span>}
      </div>
      <p className="muted">Your agent answers in this language, unless you write to it in another.</p>
      <div className="language-pick">
        <label htmlFor={`${id}-language`}>Answers in</label>
        <select
          id={`${id}-language`}
          value={shown}
          disabled={feed.busy || picking !== null}
          onChange={(e) => void pick(e.target.value)}
        >
          {options.map((l) => (
            <option key={l.name} value={l.name}>
              {l.native === l.name ? l.name : `${l.name} · ${l.native}`}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}

/** Your general rules besides the language: every agent keeps each on every turn. */
function StandingRules({ feed, rules, total }: { feed: Feed; rules: RuleView[]; total: number }) {
  return (
    <section className="panel" aria-labelledby="h-rules">
      <div className="panel-head">
        <h2 id="h-rules">General rules</h2>
        {total > MAX_RULES - 5 && (
          <span className="muted small-text" title="The language counts as one">
            {total} of {MAX_RULES} used
          </span>
        )}
      </div>
      <p className="muted">
        Short lines every agent keeps to on every turn, whatever it is doing. Only you can change them.
      </p>
      <RuleEditor
        rules={rules}
        full={total >= MAX_RULES}
        busy={feed.busy}
        listLabel="Your general rules"
        empty="No rules yet. Add one every agent should always keep to, or start from one of these:"
        examples={EXAMPLE_RULES}
        onAdd={feed.addRule}
        onRemove={feed.removeRule}
      />
    </section>
  );
}

/**
 * Rules for one agent only: it keeps your general rules first, then these.
 * Pick the agent by the name it reports in; any agent that reported in, said
 * what it reaches, works in an app or already has rules is offered.
 */
function AgentRules({ feed, general }: { feed: Feed; general: number }) {
  const id = useId();
  const settings = feed.settings!;
  const all = settings.agent_rules ?? [];
  const agents = [
    ...new Set([
      ...settings.agents.map((a) => a.name),
      ...(settings.reach ?? []).map((r) => r.agent),
      ...(settings.assignments ?? []).map((a) => a.agent),
      ...all.map((r) => r.agent),
    ]),
  ].filter(Boolean);
  const [picked, setPicked] = useState<string | null>(null);
  const agent = picked !== null && agents.includes(picked) ? picked : (agents[0] ?? "");
  const mine = all.filter((r) => r.agent === agent);
  return (
    <section className="panel" aria-labelledby="h-agent-rules">
      <div className="panel-head">
        <h2 id="h-agent-rules">Rules for one agent</h2>
      </div>
      <p className="muted">
        Lines only this agent keeps to, on top of your language and general rules. Only you can change them.
      </p>
      {agents.length === 0 ? (
        <p className="muted">No agent has reported in yet. Connect one in Agents, then give it its own rules here.</p>
      ) : (
        <>
          <div className="language-pick">
            <label htmlFor={`${id}-agent`}>Agent</label>
            <select id={`${id}-agent`} value={agent} onChange={(e) => setPicked(e.target.value)}>
              {agents.map((a) => (
                <option key={a} value={a}>
                  {a}
                  {all.some((r) => r.agent === a) ? ` · ${all.filter((r) => r.agent === a).length}` : ""}
                </option>
              ))}
            </select>
          </div>
          <p className="muted small-text">
            {general === 0
              ? `${agent} also answers in your language.`
              : `${agent} also keeps your language and ${general} general ${general === 1 ? "rule" : "rules"}.`}
          </p>
          <RuleEditor
            key={agent}
            rules={mine}
            full={mine.length >= MAX_RULES}
            busy={feed.busy}
            listLabel={`Rules for ${agent}`}
            empty={`No rules for ${agent} yet.`}
            onAdd={(text) => feed.addAgentRule!(agent, text)}
            onRemove={(rid) => feed.removeAgentRule!(rid)}
          />
        </>
      )}
    </section>
  );
}

/** A list of rules, each on its own line with Remove, and a field to add one. */
function RuleEditor({
  rules,
  full,
  busy,
  listLabel,
  empty,
  examples = [],
  onAdd,
  onRemove,
}: {
  rules: { id: string; text: string }[];
  full: boolean;
  busy: boolean;
  listLabel: string;
  empty: string;
  examples?: string[];
  onAdd: (text: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const add = async () => {
    const t = text.trim();
    if (!t) return;
    await onAdd(t);
    setText("");
  };
  return (
    <>
      {rules.length === 0 ? (
        <div className="rules-empty">
          <p className="muted">{empty}</p>
          {examples.length > 0 && (
            <div className="rule-examples">
              {examples.map((e) => (
                <button key={e} type="button" className="chip" onClick={() => setText(e)}>
                  {e}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <ol className="rule-list" aria-label={listLabel}>
          {rules.map((r, i) => (
            <li key={r.id} className="rule-item">
              <span className="rule-n" aria-hidden="true">
                {i + 1}
              </span>
              <span className="rule-text">{r.text}</span>
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                aria-label={`Remove "${r.text}"`}
                onClick={() => void onRemove(r.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ol>
      )}
      <form
        className="rule-add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label htmlFor={`${id}-rule`} className="sr-only">
          New rule
        </label>
        <input
          id={`${id}-rule`}
          value={text}
          maxLength={MAX_RULE}
          placeholder={full ? "You have the most rules this holds: remove one first" : "Add a rule, like \"Never push to main\""}
          disabled={full}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="primary small" disabled={busy || full || !text.trim()}>
          Add
        </button>
      </form>
      {text.length > MAX_RULE - 40 && (
        <p className="muted small-text">
          {text.length} of {MAX_RULE} characters
        </p>
      )}
    </>
  );
}

/** A rule your agent suggested: one tap adds it as your own, or dismisses it. */
export function RuleSuggestion({ proposal, feed }: { proposal: RuleProposalView; feed: Feed }) {
  return (
    <li className="rule-suggestion" aria-label={`Suggested rule: ${proposal.text}`}>
      <span className="rule-suggestion-head">Your agent suggests a rule</span>
      <strong>{proposal.text}</strong>
      {proposal.why && <span className="muted small-text">{proposal.why}</span>}
      <div className="actions">
        <button type="button" className="primary small" disabled={feed.busy} onClick={() => void feed.approveRule(proposal.id)}>
          Approve
        </button>
        <button type="button" className="ghost small" disabled={feed.busy} onClick={() => void feed.dismissRule(proposal.id)}>
          Dismiss
        </button>
      </div>
    </li>
  );
}

/** A core app not on your node: Install, in place of what the agent may do there. */
function InstallRow({ pkg, install }: { pkg: string; install: ((pkg: string) => Promise<void>) | null }) {
  const app = appKeyForPackage(pkg, "");
  return (
    <tr className="not-installed">
      <th scope="row">
        <span className="app-cell">
          <Badge app={app} size="sm" />
          {appLook(app).name}
        </span>
      </th>
      <td colSpan={2}>
        <InstallControl pkg={pkg} install={install} />
      </td>
    </tr>
  );
}

/** Install a core app, and "Not on your node" beside it, or why the install failed. */
function InstallControl({ pkg, install }: { pkg: string; install: ((pkg: string) => Promise<void>) | null }) {
  const look = appLook(appKeyForPackage(pkg, ""));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className="install-cell">
      <button
        type="button"
        className="ghost small"
        disabled={!install || busy}
        aria-label={`Install ${look.name}`}
        onClick={async () => {
          if (!install) return;
          setBusy(true);
          setFailed(null);
          try {
            await install(pkg);
          } catch (e) {
            setFailed(messageOf(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Installing…" : "Install"}
      </button>
      {failed ? (
        <span className="error-text" role="alert">
          {failed}
        </span>
      ) : (
        <span className="muted small-text">Not on your node</span>
      )}
    </span>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: { id: T; label: string }[];
  disabled: boolean;
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          className={value === o.id ? "on" : ""}
          disabled={disabled}
          onClick={() => value !== o.id && onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const LENS_STATUS: Record<string, { label: string; tone: string }> = {
  proposed: { label: "Waiting for you", tone: "pill-wait" },
  approved: { label: "In use", tone: "pill-good" },
  rejected: { label: "Turned down", tone: "" },
};

/** One app version's lens: what it records, a preview on recent events, and your decision. */
function LensRow({ lens, feed, preview }: { lens: LensView; feed: Feed; preview?: Preview }) {
  const look = appLook(lens.app);
  const status = LENS_STATUS[lens.status] ?? { label: lens.status, tone: "" };
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const events = useMemo(() => {
    try {
      const spec = JSON.parse(lens.spec) as { events?: Record<string, { type?: string } | string> };
      return Object.entries(spec.events ?? {}).map(([kind, e]) => [kind, typeof e === "string" ? e : (e.type ?? "?")] as const);
    } catch {
      return [];
    }
  }, [lens.spec]);
  const read = events.filter(([, t]) => t !== "ignore");
  const ignored = events.length - read.length;
  const runPreview = async () => {
    if (!preview) return;
    setPreviewing(true);
    try {
      setRows(await preview(lens));
    } finally {
      setPreviewing(false);
    }
  };
  return (
    <li className="lens">
      <div className="lens-head">
        <Badge app={lens.app} size="sm" />
        <strong>{look.name}</strong>
        <span className="muted mono" title={lens.application_id}>
          {lens.application_id.slice(0, 8)}
        </span>
        <span className={`pill ${status.tone}`}>{status.label}</span>
      </div>
      <p>{lens.summary}</p>
      <p className="muted small-text">
        {read.map(([kind, type]) => `${kind} → ${TYPE_LABELS[type] ?? type}`).join(" · ")}
        {ignored > 0 && ` · ${ignored} other event${ignored === 1 ? "" : "s"} ignored`}
      </p>
      <div className="actions">
        {lens.status !== "approved" && (
          <button
            type="button"
            className="primary small"
            disabled={feed.busy}
            onClick={() => void feed.decideLens(lens.app, lens.application_id, "approve")}
          >
            Approve
          </button>
        )}
        {lens.status !== "rejected" && (
          <button
            type="button"
            className="ghost small"
            disabled={feed.busy}
            onClick={() => void feed.decideLens(lens.app, lens.application_id, "reject")}
          >
            {lens.status === "approved" ? "Stop using it" : "Turn down"}
          </button>
        )}
        {preview && (
          <button type="button" className="link small" disabled={previewing} onClick={() => void runPreview()}>
            {previewing ? "Running…" : "Preview on recent events"}
          </button>
        )}
      </div>
      {rows && (
        <ol className="lens-preview" aria-label={`What the ${look.name} lens would do`}>
          {rows.length === 0 && <li className="muted">No events from {look.name} since the feed opened.</li>}
          {rows.map((r, i) => (
            <li key={i} className={`preview-${r.outcome.kind}`}>
              <span className="mono">{r.kind}</span>{" "}
              {r.outcome.kind === "recorded"
                ? `→ ${TYPE_LABELS[r.outcome.reading.item_type] ?? r.outcome.reading.item_type}: ${r.outcome.reading.title}${
                    r.outcome.reading.from ? ` · ${r.outcome.reading.from}` : ""
                  }${r.outcome.reading.body ? ` · "${r.outcome.reading.body.slice(0, 80)}"` : ""}`
                : r.outcome.kind === "skipped"
                  ? `· not recorded (${r.outcome.why})`
                  : `· failed: ${r.outcome.why}`}
            </li>
          ))}
        </ol>
      )}
      <details>
        <summary className="small-text">The lens itself</summary>
        <pre className="lens-spec">{pretty(lens.spec)}</pre>
      </details>
    </li>
  );
}

function pretty(spec: string): string {
  try {
    return JSON.stringify(JSON.parse(spec), null, 2);
  } catch {
    return spec;
  }
}
