import { useEffect, useId, useState } from "react";
import type { Feed } from "../useFeed";
import { AGENT_LIVE_MS } from "../theme";
import { privateAgents } from "../assignments";
import { AgentAssignments } from "./AgentAssignments";
import { AgentReach } from "./AgentReach";

/** Who reports in to this feed, what each can reach on its computer, and how to connect one. */
export function AgentsSection({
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
          <p className="muted">No agent has reported in. You don't need one for recommendations: turn those on in Controls.</p>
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
          For developers: an agent of your own works through this feed's API. It calls <code>checkAction</code> before
          acting, <code>recordAction</code> to log or propose, and <code>completeAction</code> after your decision.
          mero-bot, the agent for your computer, does not work with this version of Hyperfeed yet.
        </p>
        <dl className="facts">
          <div className="fact">
            <dt>Feed id</dt>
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

/**
 * Agents with accounts of their own: a cloud agent is a member of the contexts
 * you invite it to, writing there under its own name. To work this feed it must
 * be added here, under the name it reports in with, and put on the feed's
 * team, which is closed to everyone else in the organization. It then does the agent's side of the feed and nothing that decides
 * for you; the drafts it writes for you to send, you send.
 */
function AgentAccounts({ feed }: { feed: Feed }) {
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
