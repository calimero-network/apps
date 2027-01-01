import { useId, type ReactNode } from "react";
import type { FeedItem } from "../hyperfeedTypes";

/**
 * Your agent's day as one card: what it did, what is underway, and how many of
 * its rows wait on you (those are in the strip on top, not here). It opens into its
 * chains, each a row like any other.
 */
export function AgentDigestCard({
  line,
  chains,
  expanded,
  onToggle,
  renderRow,
}: {
  line: string;
  chains: FeedItem[];
  expanded: boolean;
  onToggle: () => void;
  renderRow: (item: FeedItem) => ReactNode;
}) {
  const id = useId();
  return (
    <section className="lane lane-agent" aria-label="Your agent today">
      <header className="lane-head">
        <span className="badge badge-sm badge-agent" aria-hidden="true">
          <Spark />
        </span>
        <h2>Your agent today</h2>
        <span className="lane-count">{chains.length}</span>
        {chains.length > 0 && (
          <button type="button" className="link small lane-action" aria-expanded={expanded} aria-controls={id} onClick={onToggle}>
            {expanded ? "Hide" : `Show ${chains.length === 1 ? "it" : `all ${chains.length}`}`}
          </button>
        )}
      </header>
      <p className="lane-digest">{line}</p>
      {expanded && (
        <ul id={id} className="rows">
          {chains.map(renderRow)}
        </ul>
      )}
    </section>
  );
}

export function Spark() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
    </svg>
  );
}
