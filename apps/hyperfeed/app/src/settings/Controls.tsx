import { useMemo } from "react";
import type { AgentMode, NotificationMode } from "../backend";
import type { Feed } from "../useFeed";
import { Badge } from "../feed/Badge";
import { appLook, DEFAULT_APPS } from "../apps";
import { GUARD_LABELS } from "../format";
import { CODE_APP } from "../assignments";
import { usePending, Segmented, InstallRow, AGENT_OPTIONS, useCoreApps } from "./shared";

const NOTIFICATION_OPTIONS: { id: NotificationMode; label: string }[] = [
  { id: "push", label: "Feed + push" },
  { id: "feed", label: "Feed" },
  { id: "mute", label: "Mute" },
];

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
export function ControlsSection({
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
  const { here, missing } = useCoreApps(installed);
  const apps = useMemo(() => {
    if (here) {
      const keys = new Set(here);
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
  }, [here, settings, page]);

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
