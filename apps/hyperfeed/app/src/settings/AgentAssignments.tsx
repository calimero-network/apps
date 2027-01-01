import { useMemo } from "react";
import type { Feed } from "../useFeed";
import { Badge } from "../feed/Badge";
import { appKeyForPackage, appLook, DEFAULT_APPS } from "../apps";
import { assignedAgent, CODE_APP, privateAgents } from "../assignments";
import { InstallControl, useCoreApps, usePending } from "./shared";

/**
 * Which agent works in each app: only that one takes the app's work (new
 * items, your decisions on its rows, your chats about it) and calls the app.
 * An app you leave on the default is your private agent's. Code is the app
 * "mero-bot": the tools on a computer. Only you set these; mero-bot refuses
 * `set_assignment` to the agent.
 */
export function AgentAssignments({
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
  const { here, missing } = useCoreApps(installed);
  const apps = useMemo(() => {
    if (here) {
      const keys = new Set([CODE_APP, ...here]);
      for (const a of settings.assignments ?? []) keys.add(a.app);
      return [...keys];
    }
    const keys = new Set([CODE_APP, ...DEFAULT_APPS]);
    for (const p of settings.policies) keys.add(p.app);
    for (const a of page?.apps ?? []) keys.add(a.app);
    for (const a of settings.assignments ?? []) keys.add(a.app);
    return [...keys];
  }, [here, settings, page]);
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
        Only the agent you pick takes an app's work and may call it. Code, which is shell, files and git on
        your computer, has no default: it needs an agent running there. When an agent meets work that needs code, it asks you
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
