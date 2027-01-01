import { useEffect, useId, useState } from "react";
import type { FeedItem } from "../hyperfeedTypes";
import type { Feed } from "../useFeed";
import { flowOf, localCommand, REPLACED, resolvable, timeLabel } from "../format";
import { milestonesOf, trackLine, type Milestone } from "../milestones";
import { appName } from "./Badge";
import { Spark } from "./AgentDigestCard";
import { Bell } from "./TaskPosts";
import { Choices, Resolver, replaced, CommandDetails } from "./Resolver";

/** Every row in a chain, oldest first, re-read whenever the feed changes. */
function useChain(chain: string, feed: Feed): { items: FeedItem[] | null; failed: string | null } {
  const [items, setItems] = useState<FeedItem[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const { loadChain, page } = feed;
  useEffect(() => {
    let live = true;
    loadChain(chain)
      .then((rows) => live && setItems(rows))
      .catch((e: unknown) => live && setFailed(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
    // `page` is the point: re-read the flow whenever the feed changes.
  }, [chain, loadChain, page]);
  return { items, failed };
}

/**
 * A track of milestones: "Filed → PR #12 → CI green → Merged". Spans, not a
 * list element, so it can sit inside a task post's button.
 */
export function Track({ track }: { track: Milestone[] }) {
  return (
    <span className="track" role="list" aria-label={`Milestones: ${trackLine(track)}`}>
      {track.map((m) => (
        <span key={m.kind} role="listitem" className={`track-step tone-${m.tone}`}>
          <span>{m.label}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * An open chain tells its story in milestones, with the
 * whole flow behind "More". A chain with no story to tell shows its flow.
 */
export function Story({ chain, lead, feed }: { chain: string; lead: FeedItem; feed: Feed }) {
  const [more, setMore] = useState(false);
  const id = useId();
  const { items } = useChain(chain, feed);
  const track = items ? milestonesOf(items, lead) : [];
  if (items && track.length === 0) return <Flow chain={chain} lead={lead.id} feed={feed} />;
  return (
    <div className="story">
      {track.length > 0 && <Track track={track} />}
      <button type="button" className="link small" aria-expanded={more} aria-controls={id} onClick={() => setMore((v) => !v)}>
        {more ? "Less" : "More"}
      </button>
      {more && (
        <div id={id}>
          <Flow chain={chain} lead={lead.id} feed={feed} />
        </div>
      )}
    </div>
  );
}

/**
 * A chain's whole flow, oldest first: what arrived, what the agent did, what
 * you decided, and what came of it. Anything in it still waiting on you can be
 * settled from right here.
 */
function Flow({ chain, lead, feed }: { chain: string; lead: string; feed: Feed }) {
  const { items, failed } = useChain(chain, feed);

  if (failed) return <p className="err">{failed}</p>;
  if (!items) return <p className="muted">Loading the flow…</p>;
  const steps = flowOf(items, appName);
  const lastStepOf = new Map<string, string>();
  for (const s of steps) lastStepOf.set(s.item.id, s.key);

  return (
    <ol className="flow" aria-label="The whole flow">
      {steps.map((s) => (
        <li key={s.key} className={`flow-step actor-${s.actor} tone-${s.tone}`}>
          <span className="flow-dot" aria-hidden="true">
            {s.actor === "agent" ? <Spark /> : s.actor === "app" ? <Bell /> : null}
          </span>
          <div className="flow-body">
            <div className="flow-meta">
              <strong>{s.who}</strong>
              {s.first && s.item.app && (
                <span className="muted">
                  in {appName(s.item.app)}
                  {s.item.source_label ? ` · ${s.item.source_label}` : ""}
                </span>
              )}
              <span className="time">{timeLabel(s.at)}</span>
            </div>
            <p className={s.first ? "flow-title" : ""}>{s.text}</p>
            {s.detail && <p className="flow-detail">{s.detail}</p>}
            {replaced(s.item) && lastStepOf.get(s.item.id) === s.key && <p className="flow-detail replaced">{REPLACED}</p>}
            {s.first && localCommand(s.item) && <CommandDetails command={localCommand(s.item)} />}
            {s.item.id !== lead && s.item.needs_you && lastStepOf.get(s.item.id) === s.key && (
              <div className="flow-settle">
                {resolvable(s.item) && <Resolver key={s.item.id} item={s.item} feed={feed} />}
                <div className="actions">
                  <Choices item={s.item} busy={feed.busy} onDecide={(d) => void feed.resolve(s.item.id, d)} />
                </div>
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
