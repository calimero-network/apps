import { clearLine } from "./brief";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FeedItem } from "./hyperfeedTypes";
import type { Feed } from "./useFeed";
import { appLook } from "./apps";
import { canOpen } from "./links";
import { laneOf, type Lane } from "./format";
import { agentDigest, digestLine, isAgent } from "./team";
import { taskCandidates } from "./tasks";
import { isServedByNode } from "./served";
import { type NewFeed, NewFeedButton } from "./feed/NewFeedButton";
import { AppPanel } from "./feed/AppPanel";
import { appName } from "./feed/Badge";
import { AgentDigestCard } from "./feed/AgentDigestCard";
import { TaskPosts } from "./feed/TaskPosts";
import { LATER_MS, Row } from "./feed/Row";
import { AskAgent } from "./feed/AskAgent";

/** How many done rows show before "Show all". */
const DONE_SHOWN = 5;

/** The lanes under what needs you: what is underway, what is done. */
const LANES: { id: Lane; label: string; empty: string }[] = [
  { id: "progress", label: "In progress", empty: "Nothing underway." },
  { id: "done", label: "Done", empty: "Nothing finished yet." },
];

/**
 * The feed: what needs you on top as a strip of cards, then what is underway
 * and what is done.
 *
 * Each card in the strip carries its buttons (Approve, the options, a reply),
 * so you settle it without opening it. One row per chain, except your
 * agent's: what it did and said that does not need you is one digest card
 * after the strip, which opens into its chains. The row or card you are on
 * opens in place with everything about it (the thread, the answer, the
 * actions); nothing is shown twice. Done rows are archived out of
 * the way, one at a time or all at once, and come back on their own when
 * something new happens in them.
 *
 * You act from here: what you ask your agent, at the top or on a row, opens
 * in place with its progress and its answer, and so does a task post or a
 * row the bell points at. Chat is one click away on a conversation, for its
 * whole history.
 */
export function FeedView({
  feed,
  query,
  newFeed,
  onChat,
  openLink,
  focus = "",
  onFocused,
}: {
  feed: Feed;
  query: string;
  newFeed?: NewFeed;
  /** Open a conversation in Chat; without it, rows offer no way there. */
  onChat?: (chain: string) => void;
  /** A chain to open in place once the feed has it, as the bell asks; "" for none. */
  focus?: string;
  /** The focus was applied: whoever set it may clear it. */
  onFocused?: () => void;
  /** The signed-in address that shows a row in its app; without it, rows have no Open. */
  openLink?: (item: FeedItem) => Promise<string | null>;
}) {
  const { page } = feed;
  const archivedView = feed.filter === "archived";
  const [open, setOpen] = useState<string | null>(null);
  const [allDone, setAllDone] = useState(false);
  const [digestShown, setDigestShown] = useState(false);
  const [panel, setPanel] = useState<{ url: string; title: string } | null>(null);

  const items = useMemo(() => {
    const all = page?.items ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((i) =>
      [i.title, i.body, i.from, i.source_label, appLook(i.app).name, i.method].join(" ").toLowerCase().includes(q),
    );
  }, [page, query]);

  // Your agent's chains that need you stay in the strip; the rest go in its digest.
  const { lanes, agent } = useMemo(() => {
    const by: Record<Lane, FeedItem[]> = { todo: [], progress: [], done: [] };
    const agent: FeedItem[] = [];
    for (const i of items) {
      const lane = laneOf(i);
      if (lane !== "todo" && isAgent(i)) agent.push(i);
      else by[lane].push(i);
    }
    return { lanes: by, agent };
  }, [items]);
  const digest = useMemo(() => agentDigest(items), [items]);
  const candidates = useMemo(() => taskCandidates(items), [items]);
  // "Archive all done" takes your agent's finished chains too.
  const doneChains = useMemo(() => [...lanes.done, ...agent.filter((i) => laneOf(i) === "done")], [lanes, agent]);
  // A chain of the agent's you open (a message you just sent, say) opens the digest with it.
  const digestOpen = digestShown || agent.some((i) => i.chain === open);

  // The rows in the order the keys move through them.
  const order = useMemo(() => {
    if (archivedView) return items;
    const done = allDone ? lanes.done : lanes.done.slice(0, DONE_SHOWN);
    return [...lanes.todo, ...(digestOpen ? agent : []), ...lanes.progress, ...done];
  }, [archivedView, items, lanes, agent, digestOpen, allDone]);

  // Opening a notification is reading it.
  const { markSeen } = feed;
  const current = order.find((i) => i.chain === open) ?? null;
  useEffect(() => {
    if (current && current.kind === "notification" && !current.seen) void markSeen([current.id]);
  }, [current, markSeen]);

  const openApp = useCallback(
    async (item: FeedItem) => {
      if (!openLink) return;
      const url = await openLink(item);
      // A node-served app may frame only its own origin, so an app opens in a tab instead.
      if (url && isServedByNode(new URL(window.location.href))) window.open(url, "_blank", "noopener,noreferrer");
      else if (url) setPanel({ url, title: `${appName(item.app)}${item.source_label ? ` · ${item.source_label}` : ""}` });
    },
    [openLink],
  );

  // After a row leaves its lane, the next one opens: hammer through them.
  const step = useCallback(
    (from: FeedItem | null, by: number) => {
      if (order.length === 0) return setOpen(null);
      const at = from ? order.findIndex((i) => i.chain === from.chain) : -1;
      const next = order[Math.min(Math.max(at + by, 0), order.length - 1)];
      setOpen(next?.chain ?? null);
    },
    [order],
  );

  const archive = useCallback(
    (item: FeedItem) => {
      step(item, 1);
      void feed.archive([item.chain]);
    },
    [feed, step],
  );
  const later = useCallback(
    (item: FeedItem) => {
      step(item, 1);
      void feed.later(item.chain, Date.now() + LATER_MS, "Back in 3 hours");
    },
    [feed, step],
  );

  // Opening a chain from elsewhere (what you just asked, a task post, the
  // bell): a done row past the first few shows, and its digest opens with it.
  const { setFilter } = feed;
  const focusOn = useCallback(
    (chain: string) => {
      if (archivedView && !items.some((i) => i.chain === chain)) setFilter("all");
      if (lanes.done.findIndex((i) => i.chain === chain) >= DONE_SHOWN) setAllDone(true);
      setOpen(chain);
    },
    [archivedView, items, lanes, setFilter],
  );
  // Once per focus: the row then closes and moves as you like.
  const focused = useRef("");
  useEffect(() => {
    if (!focus) focused.current = "";
    if (!focus || !page || focused.current === focus) return;
    focused.current = focus;
    focusOn(focus);
    onFocused?.();
  }, [focus, page, focusOn, onFocused]);

  // The keys: J/K move, E archive, S later, O open in its app, U undo, Esc close.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === "escape") {
        if (panel) setPanel(null);
        else setOpen(null);
        return;
      }
      if (k === "j") step(current, current ? 1 : 0);
      else if (k === "k") step(current, -1);
      else if (k === "e" && current && !archivedView) archive(current);
      else if (k === "s" && current && !archivedView) later(current);
      else if (k === "o" && current && canOpen(current)) void openApp(current);
      else if (k === "u" && feed.toast) feed.toast.undo();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, current, archive, later, openApp, archivedView, panel, feed.toast]);

  const rowProps = {
    feed,
    onChat,
    onOpenApp: openLink ? openApp : undefined,
    onArchive: archive,
    onLater: later,
  };

  return (
    <div className={`feed-page ${panel ? "with-panel" : ""}`}>
      <main className="feed-main">
        <AskAgent feed={feed} chain="" label="Ask your agent" onPosted={(m) => focusOn(m.chain)} />

        {feed.outdated && (
          <div className="notice" role="status">
            Your feed was made by an earlier Hyperfeed. It still works, but it can't hold lenses or typed items: those need a feed made by the Hyperfeed installed now.
            {newFeed && <NewFeedButton newFeed={newFeed} />}
          </div>
        )}

        {feed.error && (
          <div className="error" role="alert">
            <span>{feed.error}</span>
            <button type="button" className="ghost small" onClick={feed.dismissError}>
              Dismiss
            </button>
          </div>
        )}

        {!page && !feed.error && <div className="empty">Loading the feed…</div>}

        {page && archivedView && (
          <section className="lane" aria-label="Archived">
            <header className="lane-head">
              <h2>Archived</h2>
              <span className="lane-count">{items.length}</span>
              <button type="button" className="link small lane-action" onClick={() => feed.setFilter("all")}>
                Back to the feed
              </button>
            </header>
            {items.length === 0 ? (
              <p className="lane-empty">Nothing archived.</p>
            ) : (
              <ul className="rows">
                {items.map((item) => (
                  <Row key={item.chain} item={item} lane="done" archived expanded={open === item.chain} onToggle={() => setOpen(open === item.chain ? null : item.chain)} {...rowProps} />
                ))}
              </ul>
            )}
          </section>
        )}

        {page && !archivedView && (
          <>
            {query && items.length === 0 && <div className="empty">Nothing matches that search.</div>}
            <TaskPosts
              feed={feed}
              candidates={candidates}
              onOpen={focusOn}
              onOpenChat={onChat ?? focusOn}
              onOpenApp={openLink ? (item) => void openApp(item) : undefined}
            />
            <section className="needs-strip" aria-label="Needs you">
              <header className="lane-head needs-head">
                <h2>Needs you</h2>
                <span className="lane-count">{lanes.todo.length}</span>
              </header>
              {lanes.todo.length === 0 ? (
                <p className="needs-clear">{clearLine(page.counts.needs_you)}</p>
              ) : (
                <ul className="needs-cards">
                  {lanes.todo.map((item) => (
                    <Row
                      key={item.chain}
                      item={item}
                      lane="todo"
                      card
                      expanded={open === item.chain}
                      onToggle={() => setOpen(open === item.chain ? null : item.chain)}
                      {...rowProps}
                    />
                  ))}
                </ul>
              )}
            </section>
            <AgentDigestCard
              line={digestLine(digest)}
              chains={agent}
              expanded={digestOpen}
              onToggle={() => {
                if (digestOpen && agent.some((i) => i.chain === open)) setOpen(null);
                setDigestShown(!digestOpen);
              }}
              renderRow={(item) => (
                <Row
                  key={item.chain}
                  item={item}
                  lane={laneOf(item)}
                  expanded={open === item.chain}
                  onToggle={() => setOpen(open === item.chain ? null : item.chain)}
                  {...rowProps}
                />
              )}
            />
            {LANES.map((lane) => {
              const rows = lanes[lane.id];
              const shown = lane.id === "done" && !allDone ? rows.slice(0, DONE_SHOWN) : rows;
              return (
                <section key={lane.id} className={`lane lane-${lane.id}`} aria-label={lane.label}>
                  <header className="lane-head">
                    <h2>{lane.label}</h2>
                    <span className="lane-count">{rows.length}</span>
                    {lane.id === "done" && doneChains.length > 0 && (
                      <button
                        type="button"
                        className="link small lane-action"
                        disabled={feed.busy}
                        onClick={() => void feed.archive(doneChains.map((r) => r.chain), `Archived ${doneChains.length} done`)}
                      >
                        Archive all done
                      </button>
                    )}
                  </header>
                  {rows.length === 0 ? (
                    <p className="lane-empty">{lane.empty}</p>
                  ) : (
                    <ul className="rows">
                      {shown.map((item) => (
                        <Row
                          key={item.chain}
                          item={item}
                          lane={lane.id}
                          expanded={open === item.chain}
                          onToggle={() => setOpen(open === item.chain ? null : item.chain)}
                          {...rowProps}
                        />
                      ))}
                    </ul>
                  )}
                  {lane.id === "done" && rows.length > DONE_SHOWN && (
                    <button type="button" className="link small lane-more" onClick={() => setAllDone((v) => !v)}>
                      {allDone ? "Show fewer" : `Show all ${rows.length}`}
                    </button>
                  )}
                </section>
              );
            })}
            <footer className="feed-foot">
              <button type="button" className="link small" onClick={() => feed.setFilter("archived")}>
                Archived{page.counts.archived ? ` · ${page.counts.archived}` : ""}
              </button>
              <span className="keys" aria-hidden="true">
                <kbd>J</kbd>/<kbd>K</kbd> move · <kbd>E</kbd> archive · <kbd>S</kbd> later · <kbd>O</kbd> open · <kbd>U</kbd> undo
              </span>
            </footer>
          </>
        )}
      </main>

      {panel && <AppPanel url={panel.url} title={panel.title} onClose={() => setPanel(null)} />}

      {feed.toast && (
        <div className="toast" role="status">
          <span>{feed.toast.text}</span>
          <button type="button" className="toast-undo" onClick={feed.toast.undo}>
            Undo
          </button>
        </div>
      )}
    </div>
  );
}
