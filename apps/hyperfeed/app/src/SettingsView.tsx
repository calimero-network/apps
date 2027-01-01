import { Link } from "react-router-dom";
import type { Feed } from "./useFeed";
import type { NewFeed } from "./feed/NewFeedButton";
import type { Preview } from "./preview";
import { ConnectedAppsSection, type ConnectedApps } from "./ConnectedApps";
import { ControlsSection } from "./settings/Controls";
import { AgentsSection } from "./settings/Agents";
import { LensesSection } from "./settings/Lenses";
import { ActionsSection } from "./settings/Actions";
import { PhoneAlerts } from "./settings/PhoneAlerts";
import { RulesSection } from "./settings/Rules";

/** The parts of Settings, each its own page under `/settings/<id>`. */
export type SettingsSection = "controls" | "apps" | "actions" | "rules" | "agents" | "lenses" | "alerts";

const SECTIONS: { id: SettingsSection; label: string; hint: string }[] = [
  { id: "controls", label: "Controls", hint: "What your agent may do, and what always asks you" },
  { id: "apps", label: "Connected apps", hint: "Which apps send this feed what needs you" },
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
  /** The Hyperfeed apps that send to this feed; absent in the demo. */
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
