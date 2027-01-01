import { clearLine } from "./brief";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { FeedItem, LinkView } from "./hyperfeedTypes";
import type { Feed } from "./useFeed";
import { appLook } from "./apps";
import { canOpen, chainLink, subjectFromLink } from "./links";
import { agentLive, notPickedUp } from "./theme";
import {
  choicesFor,
  fieldsOf,
  flowOf,
  laneOf,
  localCommand,
  noRetryLine,
  previewOf,
  progressLine,
  REPLACED,
  resolvable,
  saysMore,
  statusOf,
  timeLabel,
  TYPE_LABELS,
  typedFacts,
  saidBy,
  writeText,
  writtenBy,
  type Lane,
} from "./format";
import { fillReplyCall } from "./lens/lens";
import { agentDigest, digestLine, isAgent } from "./team";
import { TASKS_SHOWN, taskCandidates, taskOf, type TaskPost } from "./tasks";
import { answersYou, mayAnswer, placeOf, sentenceOf, useChainRoot, type Sentence } from "./people";
import { milestonesOf, trackLine, type Milestone } from "./milestones";
import { CheckpointDetails } from "./CheckpointDetails";
import { WatchList } from "./WatchList";
import { WorkBlock } from "./WorkBlock";
import { Markdown } from "./markdown";
import { RefCards, useMergeContext } from "./RefCards";
import { findRefs } from "./github";
import { AttachButton, PickedImages, useImagePicker } from "./ImagePicker";
import type { CheckpointView } from "./checkpoint";
import { isServedByNode } from "./served";

const appName = (key: string) => appLook(key).name;

/** How long "Later" puts a row away. */
export const LATER_MS = 3 * 60 * 60 * 1000;

/** How many done rows show before "Show all". */
const DONE_SHOWN = 5;

/** A conversation longer than this many rows reads better in Chat: its row offers "Continue in chat". */
export const LONG_CHAT = 6;

/** The lanes under what needs you: what is underway, what is done. */
const LANES: { id: Lane; label: string; empty: string }[] = [
  { id: "progress", label: "In progress", empty: "Nothing underway." },
  { id: "done", label: "Done", empty: "Nothing finished yet." },
];

/** Making a feed with the Hyperfeed installed now: only on a node. */
export interface NewFeed {
  create: () => Promise<unknown>;
  busy: boolean;
  failed: string | null;
}

export function NewFeedButton({ newFeed }: { newFeed: NewFeed }) {
  return (
    <span className="notice-action">
      <button type="button" className="primary small" disabled={newFeed.busy} onClick={() => void newFeed.create()}>
        {newFeed.busy ? "Creating…" : "Create a new feed"}
      </button>
      {newFeed.failed && <span className="err">{newFeed.failed}</span>}
    </span>
  );
}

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

/**
 * What the panel lets the app inside it do. Above all, reach your node: the
 * app talks to it on localhost or your network, and Chrome blocks that from
 * a cross-origin frame unless the page around it passes its own permission
 * on (Local Network Access). Without it the app's login fails with "Failed to
 * connect", though the same app works in a tab of its own. Chrome named the
 * permission `local-network-access`, then split it into `local-network` and
 * `loopback-network`; a browser ignores the names it does not know.
 */
export const APP_PANEL_ALLOW = "local-network-access; local-network; loopback-network; clipboard-read; clipboard-write";

/** An app, open beside the feed, at the row it was opened from. */
function AppPanel({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  return (
    <aside className="app-panel" aria-label={title}>
      <header className="app-panel-head">
        <strong>{title}</strong>
        <a className="link small" href={url} target="_blank" rel="noopener noreferrer" onClick={onClose}>
          Open in a tab
        </a>
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      <iframe title={title} src={url} className="app-panel-frame" allow={APP_PANEL_ALLOW} />
    </aside>
  );
}

export function Badge({ app, size = "md" }: { app: string; size?: "sm" | "md" }) {
  const look = appLook(app);
  if (look.icon) {
    return (
      <span className={`badge badge-${size} badge-icon`} aria-hidden="true">
        <img src={look.icon} alt="" loading="lazy" />
      </span>
    );
  }
  return (
    <span className={`badge badge-${size}`} style={{ background: look.color }} aria-hidden="true">
      {look.letters}
    </span>
  );
}

/**
 * Your agent's day as one card: what it did, what is underway, and how many of
 * its rows wait on you (those are in the strip on top, not here). It opens into its
 * chains, each a row like any other.
 */
function AgentDigestCard({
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

/** How many of the newest candidates are read to find the tasks on top. */
const TASKS_READ = 6;

/**
 * What you asked your agent to do, as posts on top of the feed: the goal, who
 * is on it, where it stands, and the latest step, live. A post opens its chain.
 * Only a chain you started is a task, so the newest few candidates are read.
 */
function TaskPosts({
  feed,
  candidates,
  onOpen,
  onOpenChat,
  onOpenApp,
}: {
  feed: Feed;
  candidates: FeedItem[];
  /** Opens a task's chain in place. */
  onOpen: (chain: string) => void;
  /** Opens the chat a task came from, or a task started from it. */
  onOpenChat: (chain: string) => void;
  /** Opens a linked thing in its app beside the feed. */
  onOpenApp?: (item: FeedItem) => void;
}) {
  const [tasks, setTasks] = useState<TaskPost[]>([]);
  // Where each task stands, as your agent last wrote it: behind "Where it stands" on its post.
  const [checkpoints, setCheckpoints] = useState<Map<string, CheckpointView>>(new Map());
  const { loadChain, loadCheckpoint, page } = feed;
  useEffect(() => {
    let live = true;
    const read = candidates.slice(0, TASKS_READ);
    Promise.all(read.map((lead) => loadChain(lead.chain).then((rows) => taskOf(rows, lead, appName), () => null)))
      .then(async (all) => {
        const shown = all.filter((t): t is TaskPost => t !== null).slice(0, TASKS_SHOWN);
        if (!live) return;
        setTasks(shown);
        if (!loadCheckpoint) return;
        const found = await Promise.all(shown.map((t) => loadCheckpoint(t.chain).catch(() => null)));
        if (live) setCheckpoints(new Map(found.filter((c): c is CheckpointView => !!c).map((c) => [c.chain, c])));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // `page` is the point: re-read the tasks whenever the feed changes.
  }, [candidates, loadChain, loadCheckpoint, page]);

  if (tasks.length === 0) return null;
  return (
    <section className="tasks" aria-label="Your tasks">
      {tasks.map((t) => (
        <TaskCard
          key={t.chain}
          task={t}
          onOpen={() => onOpen(t.chain)}
          onOpenApp={onOpenApp}
          onOpenChat={onOpenChat}
          checkpoint={checkpoints.get(t.chain)}
          feed={feed}
        />
      ))}
    </section>
  );
}

function TaskCard({
  task,
  onOpen,
  onOpenApp,
  onOpenChat,
  checkpoint,
  feed,
}: {
  task: TaskPost;
  onOpen: () => void;
  onOpenApp?: (item: FeedItem) => void;
  /** Opens the chat it was started from, or a task started from it. */
  onOpenChat?: (chain: string) => void;
  /** Where it stands, as your agent last wrote it. */
  checkpoint?: CheckpointView;
  /** For the task's watches still waiting, with Cancel. */
  feed?: Feed;
}) {
  return (
    <article className={`task tone-${task.status.tone}`} aria-label={task.goal}>
      <button type="button" className="task-line" onClick={onOpen}>
        <span className="task-head">
          <span className="task-faces" aria-label={["You", "your agent", ...task.people.map((p) => p.name)].join(", ")}>
            <span className="badge badge-sm badge-you" aria-hidden="true">
              You
            </span>
            <span className="badge badge-sm badge-agent" aria-hidden="true">
              <Spark />
            </span>
            {task.people.map((p) => (
              <span key={p.name} className="badge badge-sm badge-person" title={p.name} aria-hidden="true">
                {p.initials}
              </span>
            ))}
          </span>
          <span className={`pill pill-${task.status.tone}`}>{task.status.label}</span>
          <span className="row-time">{timeLabel(task.at)}</span>
        </span>
        <span className="task-goal">{task.goal}</span>
        {task.track.length > 0 && <Track track={task.track} />}
        {task.live && <span className="task-live">{task.live}</span>}
        {task.apps.length > 0 && (
          <span className="task-apps" aria-label={`In ${task.apps.map(appName).join(", ")}`}>
            {task.apps.map((a) => (
              <Badge key={a} app={a} size="sm" />
            ))}
          </span>
        )}
      </button>
      {feed && <LinkChips feed={feed} chain={task.chain} onOpenApp={onOpenApp} onOpenChat={onOpenChat} />}
      {checkpoint && <CheckpointDetails checkpoint={checkpoint} />}
      {feed && <WatchList feed={feed} chain={task.chain} activeOnly />}
    </article>
  );
}

/**
 * A task's links: the things it works on in your other apps, as chips (the
 * app's badge, what it is, how many times teammates did something there).
 * A chip opens what teammates did there, grouped under it, with a reply box
 * where the app takes one; ↗ opens the thing in its app beside the feed;
 * × takes it off the task. "Link" adds one by hand from its address.
 */
export function LinkChips({
  feed,
  chain,
  onOpenApp,
  onOpenChat,
  canAdd = true,
}: {
  feed: Feed;
  chain: string;
  onOpenApp?: (item: FeedItem) => void;
  /** Opens another chat or task: one started from this one, or the one it came from. */
  onOpenChat?: (chain: string) => void;
  /** Offer "+ Link"; without, a chain with no links shows nothing. */
  canAdd?: boolean;
}) {
  const { loadLinks, loadChain, removeLink, nameLink, page } = feed;
  const addLink = canAdd ? feed.addLink : undefined;
  const [links, setLinks] = useState<LinkView[]>([]);
  const [rows, setRows] = useState<FeedItem[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [paste, setPaste] = useState("");
  const [bad, setBad] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!nameLink) return;
    let live = true;
    // Unlabelled links are named from the thing itself (the namer reads each once); a label you or the agent gave wins.
    for (const l of links) {
      if (l.label) continue;
      void nameLink(l).then((name) => {
        if (live && name) setNames((n) => ({ ...n, [l.subject]: name }));
      });
    }
    return () => {
      live = false;
    };
  }, [links, nameLink]);
  useEffect(() => {
    if (!loadLinks) return;
    let live = true;
    Promise.all([loadLinks(chain), loadChain(chain)])
      .then(([l, r]) => {
        if (!live) return;
        setLinks(l);
        setRows(r);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // `page` is the point: re-read whenever the feed changes.
  }, [chain, loadLinks, loadChain, page]);

  if (!loadLinks || (links.length === 0 && !addLink)) return null;
  const shown = links.find((l) => l.subject === open);
  const about = shown ? rows.filter((r) => r.kind === "notification" && r.subject === shown.subject) : [];
  const add = async () => {
    const subject = subjectFromLink(paste);
    if (!subject || !addLink) return setBad(true);
    await addLink(chain, subject, "");
    setPaste("");
    setAdding(false);
    setBad(false);
  };
  return (
    <div className="links" role="group" aria-label="Linked">
      <div className="link-chips">
        {links.map((l) => {
          const to = chainLink(l);
          if (to) {
            // A task started from this chat, or the chat this task came from: opens it here.
            return (
              <span key={l.subject} className="link-chip link-chain">
                <button type="button" className="link-main" title={to.label} disabled={!onOpenChat} onClick={() => onOpenChat?.(to.chain)}>
                  <span className="link-label">{to.label}</span>
                  <span aria-hidden="true">{to.started ? "→" : "←"}</span>
                </button>
              </span>
            );
          }
          const label = linkLabel(l, rows, names[l.subject]);
          return (
            <span key={l.subject} className={`link-chip${open === l.subject ? " open" : ""}`}>
              <button
                type="button"
                className="link-main"
                aria-expanded={open === l.subject}
                title={`${appName(l.app)}: ${label}`}
                onClick={() => setOpen(open === l.subject ? null : l.subject)}
              >
                <Badge app={l.app} size="sm" />
                <span className="link-label">{label}</span>
                {l.activity > 0 && (
                  <span className="link-count" aria-label={`${l.activity} from teammates`}>
                    {l.activity}
                  </span>
                )}
              </button>
              {onOpenApp && canOpen(linkItem(l, label)) && (
                <button type="button" className="link-icon" aria-label={`Open ${label} in ${appName(l.app)}`} onClick={() => onOpenApp(linkItem(l, label))}>
                  ↗
                </button>
              )}
              {removeLink && (
                <button type="button" className="link-icon" aria-label={`Take ${label} off the task`} onClick={() => void removeLink(chain, l.subject)}>
                  ×
                </button>
              )}
            </span>
          );
        })}
        {addLink &&
          (adding ? (
            <span className="link-add">
              <input
                aria-label="Link to add: an app's address"
                placeholder="Paste an issue, board or chat address"
                value={paste}
                autoFocus
                onChange={(e) => {
                  setPaste(e.target.value);
                  setBad(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void add();
                  if (e.key === "Escape") setAdding(false);
                }}
              />
              <button type="button" className="chip" onClick={() => void add()} disabled={!paste.trim()}>
                Add
              </button>
              {bad && <span className="link-bad">Not an address of one of your apps</span>}
            </span>
          ) : (
            <button type="button" className="link-icon link-new" onClick={() => setAdding(true)}>
              + Link
            </button>
          ))}
      </div>
      {shown && (
        <ul className="link-group" aria-label={`In ${linkLabel(shown, rows, names[shown.subject])}`}>
          {about.length === 0 && <li className="link-empty">Nothing from teammates there yet.</li>}
          {about.map((n) => {
            const s = sentenceOf(n, appName);
            const text = fieldsOf(n).text;
            return (
              <li key={n.id} className="link-step">
                <Face s={s} item={n} size="sm" />
                <span className="link-step-body">
                  <span>
                    <strong>{s.who}</strong> <span className="row-time">{timeLabel(n.at)}</span>
                  </span>
                  <p>{typeof text === "string" && text ? text : n.title}</p>
                  {resolvable(n) && <Resolver key={n.id} item={n} feed={feed} />}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * What a link's chip says: its label; else what the thing itself is called
 * (`named`, from {@link NameLink}); else where a teammate's notification
 * about it says it is (an issue's title, "#launch"); else the app and the thing's id.
 */
export function linkLabel(link: LinkView, rows: FeedItem[], named = ""): string {
  if (link.label) return link.label;
  if (named) return named;
  for (const r of rows) {
    if (r.subject !== link.subject) continue;
    const where = fieldsOf(r).where;
    if (typeof where === "string" && where) return where;
  }
  return link.item ? `${appName(link.app)} ${link.item.length > 14 ? `…${link.item.slice(-8)}` : link.item}` : appName(link.app);
}

/** A link as a row, for opening it in its app. */
function linkItem(link: LinkView, label: string): FeedItem {
  return { app: link.app, source_context: link.context, source_label: label } as Partial<FeedItem> as FeedItem;
}

function Spark() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
    </svg>
  );
}

function Bell() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z" />
      <path d="M10 20.5a2 2 0 004 0" />
    </svg>
  );
}

/** Who a row is from, and where: one short line. */
function whereOf(item: FeedItem): string {
  const who =
    item.kind === "message" && item.from === "you"
      ? writtenBy(item) || "You, to your agent"
      : item.kind === "action" || item.kind === "message"
        ? "Your agent"
        : saidBy(item, item.from || appName(item.app));
  const app = item.app ? ` · ${appName(item.app)}${item.source_label ? ` ${item.source_label}` : ""}` : "";
  return `${who}${app}`;
}

export function Status({ item }: { item: FeedItem }) {
  const s = statusOf(item);
  return <span className={`pill pill-${s.tone}`}>{s.label}</span>;
}

type Decide = (d: "approve" | "decline" | "undo" | "keep") => void;

export function Choices({ item, busy, onDecide }: { item: FeedItem; busy: boolean; onDecide: Decide }) {
  const c = choicesFor(item);
  return (
    <>
      {c.approve && <SendsCall item={item} answer={item.note || item.ask.draft} />}
      {c.approve && (
        <button type="button" className="primary small" disabled={busy} onClick={() => onDecide("approve")}>
          {c.approve}
        </button>
      )}
      {c.decline && (
        <button type="button" className="ghost small" disabled={busy} onClick={() => onDecide("decline")}>
          Decline
        </button>
      )}
      {c.keep && (
        <button type="button" className="ghost small" disabled={busy} onClick={() => onDecide("keep")}>
          Keep it
        </button>
      )}
      {c.undo && (
        <button type="button" className="ghost small" disabled={busy} onClick={() => onDecide("undo")}>
          Undo
        </button>
      )}
    </>
  );
}

/** Settles what only had to be read: a notification that needs you and has nothing to answer. */
export function GotIt({ item, feed }: { item: FeedItem; feed: Feed }) {
  if (item.kind !== "notification" || item.ask.kind || !item.needs_you) return null;
  return (
    <button type="button" className="primary small" disabled={feed.busy} onClick={() => void feed.markSeen([item.id])}>
      Got it
    </button>
  );
}

/**
 * The fastest way to resolve a row, shaped by its ask.
 *
 * A reply is a text box (the agent's draft when it wrote one) with suggested
 * replies one tap away; a choice is one button per option; a confirm is one
 * button. On a notification the answer goes to `answer_notification`; on a
 * proposal it approves with that answer; on your agent's question it is your
 * next message in the chain. Either way your agent carries it out.
 *
 * `suggested` is the answer Hyperfeed's card suggests: it fills the reply until
 * you type, or marks the option.
 */
export function Resolver({ item, feed, suggested = "" }: { item: FeedItem; feed: Feed; suggested?: string }) {
  const id = useId();
  // Null until you type: a suggestion that arrives late never replaces your words.
  const [typed, setText] = useState<string | null>(null);
  const text = typed ?? (item.ask.draft || suggested);
  const isAction = item.kind === "action";
  const submit = async (answer: string) => {
    if (isAction) return feed.resolve(item.id, "approve", answer);
    if (item.kind === "message") return feed.answerAsk(item, answer);
    return feed.answer(item.id, answer);
  };
  const { kind, prompt, options } = item.ask;

  if (kind === "choose") {
    return (
      <div className="resolver" role="group" aria-label={prompt || "Choose"}>
        {prompt && <span className="resolver-prompt">{prompt}</span>}
        <div className="resolver-options">
          {options.map((o) => (
            <button key={o} type="button" className={`option small${o === suggested ? " suggested" : ""}`} disabled={feed.busy} onClick={() => void submit(o)}>
              {o}
              {o === suggested && <span className="option-hint"> · suggested</span>}
            </button>
          ))}
        </div>
        <SendsCall item={item} answer="(what you pick)" />
      </div>
    );
  }

  if (kind === "confirm") {
    return (
      <div className="resolver">
        {prompt && <p className="resolver-prompt">{prompt}</p>}
        <SendsCall item={item} answer="" />
        <button type="button" className="primary small" disabled={feed.busy} onClick={() => void submit("")}>
          Confirm
        </button>
      </div>
    );
  }

  return (
    <form
      className="resolver"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) void submit(text.trim());
      }}
    >
      <label htmlFor={`${id}-reply`} className="resolver-prompt">
        {prompt || "Reply"}
        {suggested && typed === null && !item.ask.draft && <span className="option-hint"> · drafted for you, check it before you send</span>}
      </label>
      {options.length > 0 && (
        <div className="chips" aria-label="Suggested replies">
          {options.map((o) => (
            <button key={o} type="button" className="chip" onClick={() => setText(o)}>
              {o}
            </button>
          ))}
        </div>
      )}
      <div className="reply-row">
        <textarea
          id={`${id}-reply`}
          value={text}
          rows={2}
          placeholder="Write a reply…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) void submit(text.trim());
          }}
        />
        <button type="submit" className="primary small" disabled={feed.busy || !text.trim()}>
          {isAction ? "Approve & send" : "Send"}
        </button>
      </div>
      <SendsCall item={item} answer={text.trim()} />
    </form>
  );
}

/** A question a newer one replaced before you answered it: its buttons are gone. */
function replaced(item: FeedItem): boolean {
  return Boolean(item.superseded_by) && (item.status === "asked" || item.status === "received");
}

/** What was said on the latest step, as a line under the row. */
function answerLine(item: FeedItem): string {
  if (item.kind === "notification") {
    if (item.status === "answered") return item.ask.kind === "reply" ? `You replied: "${item.note}"` : `You chose "${item.note}"`;
    return item.note;
  }
  if (item.kind === "message" && item.status === "answered" && item.from === "agent") return `You answered: "${item.note}"`;
  if (item.status === "approved" && item.ask.kind === "choose") return `You picked "${item.note}"`;
  if (item.status === "approved" && item.ask.kind === "reply") return `You approved: "${item.note}"`;
  return item.note;
}

/** The command a row for a tool on your computer ran: one line says it, the rest is here when you want it. */
/**
 * The call an agent wrote for you to send, as it goes out with `answer` in it.
 * It is sent as you, so you see it before you approve; the title is only the
 * agent's word for it. It starts open: what else the call says must
 * not be missed. A call your own lens or the app wrote needs no telling.
 */
export function SendsCall({ item, answer }: { item: FeedItem; answer: string }) {
  if (!item.reply_call || !(item.kind === "action" || item.by)) return null;
  let method = "";
  let args = item.reply_call;
  try {
    const call = fillReplyCall(item.reply_call, answer);
    method = call.method;
    args = JSON.stringify(call.args, null, 2);
  } catch {
    // What can't be filled in is shown as it was written.
  }
  return (
    <details className="row-details sends-call" open>
      <summary>
        Sends as you in {appName(item.app)}
        {item.source_label && ` ${item.source_label}`}: <code>{method || "?"}</code>
      </summary>
      <pre>{args}</pre>
    </details>
  );
}

function CommandDetails({ command }: { command: string }) {
  return (
    <details className="row-details">
      <summary>Details</summary>
      <pre>{command}</pre>
    </details>
  );
}

/** The body, when it says more than the title it starts with (a message's: its headline). */
function extraBody(item: FeedItem): string {
  const body = item.body.trim();
  if (item.kind === "message") return saysMore(item) ? body : "";
  const title = item.title.replace(/…$/, "").trim();
  if (!body || body === title) return "";
  return body;
}

/**
 * A message's text: its first lines on the row, read without a click, and
 * the rest behind "More", so a long answer does not push the buttons out of
 * reach.
 */
function MoreBody({ body }: { body: string }) {
  const [more, setMore] = useState(false);
  const id = useId();
  const preview = previewOf(body);
  const cut = preview !== body;
  return (
    <div className="more-body">
      <div id={id}>
        {(more || !cut || preview) && <Markdown className="quote more-text md-body" text={more || !cut ? body : preview} />}
      </div>
      {cut && (
        <button type="button" className="link small" aria-expanded={more} aria-controls={id} onClick={() => setMore((v) => !v)}>
          {more ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

/**
 * The PRs and runs your agent's answer links to, as Chat shows them: where
 * each stands, and Merge, a merge watch on this chain.
 */
function RowRefCards({ item, feed }: { item: FeedItem; feed: Feed }) {
  const { merge } = useMergeContext(feed, item.chain);
  return <RefCards text={item.body} busy={feed.busy} onSend={(request) => void feed.say(item.chain, request, [])} merge={merge} />;
}

/**
 * The way to a row's conversation in Chat, for its whole history: on your
 * agent's messages, and on any chain you started by saying something. A long
 * one says to continue there.
 */
function ChatLink({ item, feed, onChat }: { item: FeedItem; feed: Feed; onChat: (chain: string) => void }) {
  const root = useChainRoot(item.kind === "message" ? "" : item.chain, feed.loadChain);
  const chat = item.kind === "message" || (root?.kind === "message" && root.from === "you");
  if (!chat) return null;
  return (
    <button type="button" className="ghost small" onClick={() => onChat(item.chain)}>
      {item.chain_len > LONG_CHAT ? "Continue in chat" : "Open chat"}
    </button>
  );
}

/**
 * One chain: a line that opens in place, or with `card` a card in the strip of
 * what needs you, which says who wants what and carries its buttons, so it is
 * settled without opening. Opened, either shows the rest: the body, the flow,
 * Open in its app, Later and Archive.
 */
function Row({
  item,
  lane,
  archived,
  card,
  expanded,
  onToggle,
  feed,
  onChat,
  onOpenApp,
  onArchive,
  onLater,
}: {
  item: FeedItem;
  lane: Lane;
  archived?: boolean;
  card?: boolean;
  expanded: boolean;
  onToggle: () => void;
  feed: Feed;
  onChat?: (chain: string) => void;
  onOpenApp?: (item: FeedItem) => void;
  onArchive: (item: FeedItem) => void;
  onLater: (item: FeedItem) => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const bodyId = useId();
  useEffect(() => {
    if (expanded) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);
  // Your agent's answer in a chat you started reads as that chat: the answer stays in its thread.
  const root = useChainRoot(mayAnswer(item) ? item.chain : "", feed.loadChain);
  const chat = answersYou(item, root) ? root : null;
  return (
    <li ref={ref} className={`row ${card ? "need" : ""} ${expanded ? "open" : ""} ${item.needs_you ? "needs" : ""}`}>
      <button type="button" className={card ? "need-line" : "row-line"} aria-expanded={expanded} aria-controls={bodyId} onClick={onToggle}>
        {card ? <NeedHead item={item} /> : <PeopleLine item={item} chat={chat} turnShown={expanded && turnShows(item)} />}
      </button>
      {/* On a card the answer is always there: the reason the strip exists. */}
      {card && <Settle item={item} feed={feed} onArchive={onArchive} />}
      {expanded && (
        <RowBody
          id={bodyId}
          item={item}
          lane={lane}
          archived={archived}
          card={card}
          feed={feed}
          onChat={onChat}
          onOpenApp={onOpenApp}
          onArchive={onArchive}
          onLater={onLater}
        />
      )}
    </li>
  );
}

/** Whether a row's body shows your agent's turn (Working…, its steps, Stop), so its line need not say it too. */
export function turnShows(item: FeedItem): boolean {
  return item.kind === "message" && item.from === "you" && item.status === "thinking";
}

/**
 * Everything about a chain, opened: the body, the answer or the decision,
 * Open chat, Later and Archive, its links, its flow, and a box to talk to
 * your agent about it. A row opens into it; Team shows the open one the same.
 */
export function RowBody({
  id,
  item,
  lane,
  archived,
  card,
  feed,
  onChat,
  onOpenApp,
  onArchive,
  onLater,
}: {
  id?: string;
  item: FeedItem;
  lane: Lane;
  archived?: boolean;
  /** Its card already carries the answer and the decision. */
  card?: boolean;
  feed: Feed;
  onChat?: (chain: string) => void;
  onOpenApp?: (item: FeedItem) => void;
  onArchive: (item: FeedItem) => void;
  onLater: (item: FeedItem) => void;
}) {
  const body = extraBody(item);
  const command = localCommand(item);
  const openable = Boolean(onOpenApp) && canOpen(item);
  const noRetry = noRetryLine(item, appName);
  return (
    <div id={id} className="row-body">
      {command ? (
        <CommandDetails command={command} />
      ) : (
        body &&
        (item.kind === "action" ? (
          <p className="write-text">{writeText(item)}</p>
        ) : item.kind === "message" && saysMore(item) ? (
          <MoreBody key={item.id} body={body} />
        ) : (
          <p className="quote">{body}</p>
        ))
      )}
      {item.kind === "message" && item.from === "agent" && findRefs(item.body).length > 0 && <RowRefCards item={item} feed={feed} />}
      {/* Your agent's turn on what you said: its steps as they happen, the answer as it is written, and Stop. */}
      <WorkBlock item={item} clock={Date.now} busy={feed.busy} onStop={(id) => void feed.stop(id)} />
      <Typed item={item} />
      {item.breach && <p className="breach">Your agent {item.breach}.</p>}
      {item.why && item.kind === "action" && <p className="why">Why: {item.why}</p>}
      {item.note && <p className="note">{answerLine(item)}</p>}
      {replaced(item) && <p className="note replaced">{REPLACED}</p>}
      {noRetry && <p className="note">{noRetry}</p>}
      <LateHint item={item} live={agentLive(feed.settings?.agents)} ai={feed.ai} />
      {!card && resolvable(item) && (
        <div className="row-answer">
          <Resolver key={item.id} item={item} feed={feed} />
        </div>
      )}
      {/* The decision comes before the flow: a long history must not push Approve out of reach. */}
      <div className="actions">
        {!card && <Choices item={item} busy={feed.busy} onDecide={(d) => void feed.resolve(item.id, d)} />}
        {openable && (
          <button type="button" className="ghost small" onClick={() => onOpenApp?.(item)}>
            Open in {appName(item.app)}
            <kbd>O</kbd>
          </button>
        )}
        {onChat && <ChatLink item={item} feed={feed} onChat={onChat} />}
        <span className="grow" />
        {archived ? (
          <button type="button" className="ghost small" disabled={feed.busy} onClick={() => void feed.unarchive([item.chain])}>
            Unarchive
          </button>
        ) : (
          <>
            {lane !== "done" && (
              <button type="button" className="ghost small" disabled={feed.busy} onClick={() => onLater(item)}>
                Later
                <kbd>S</kbd>
              </button>
            )}
            {/* A card that can only be archived already carries Archive. */}
            {!(card && noRetry) && (
              <button type="button" className="ghost small" disabled={feed.busy} onClick={() => onArchive(item)}>
                Archive
                <kbd>E</kbd>
              </button>
            )}
          </>
        )}
      </div>
      <LinkChips feed={feed} chain={item.chain} onOpenApp={onOpenApp} onOpenChat={onChat} canAdd={false} />
      {item.chain_len > 1 && <Story chain={item.chain} lead={item} feed={feed} />}
      <AskAgent
        key={item.chain}
        feed={feed}
        chain={item.chain}
        label={item.kind === "message" ? "Say more to your agent" : "Talk to your agent about this"}
      />
    </div>
  );
}

/** A sentence's face: a teammate's initials, an app's badge, you or your agent. */
function Face({ s, item, size }: { s: Sentence; item: FeedItem; size: "sm" | "md" }) {
  if (s.actor === "person") {
    return (
      <span className={`badge badge-${size} badge-person`} title={s.who} aria-hidden="true">
        {s.initials}
      </span>
    );
  }
  if (s.actor === "app") return <Badge app={item.app} size={size} />;
  return (
    <span className={`badge badge-${size} ${s.actor === "you" ? "badge-you" : "badge-agent"}`} aria-hidden="true">
      {s.actor === "you" ? "You" : <Spark />}
    </span>
  );
}

/**
 * A row: who did what, as one sentence, with where under it.
 * `chat` is the message of yours that started the chain when the row is your
 * agent's answer to it: the row is that conversation, and the answer is in its thread.
 */
function PeopleLine({ item, chat, turnShown = false }: { item: FeedItem; chat: FeedItem | null; turnShown?: boolean }) {
  const shown = chat ?? item;
  const s = sentenceOf(shown, appName);
  // Opened, your agent's turn shows under the message: the line does not say it twice.
  const working = turnShown ? "" : progressLine(item);
  const place = placeOf(shown, appName);
  return (
    <>
      <Face s={s} item={shown} size="md" />
      <span className="row-text">
        <span className="row-title people-sentence">
          <strong>{s.who}</strong> {s.verb}
          {s.what && <span className="people-what"> {s.what}</span>}
        </span>
        <span className="row-where">{working ? `Working: ${working}` : chat ? `Agent replied${place ? ` · ${place}` : ""}` : place || whereOf(shown)}</span>
      </span>
      {!turnShown && <Status item={chat ? { ...chat, status: "answered" } : item} />}
      {item.chain_len > 1 && <span className="row-steps">{item.chain_len}</span>}
      <span className="row-time">{timeLabel(item.chain_at || item.at)}</span>
    </>
  );
}

/** A card's head: who wants what, as a sentence, with where and when under it. */
function NeedHead({ item }: { item: FeedItem }) {
  const s = sentenceOf(item, appName);
  const working = progressLine(item);
  return (
    <>
      <Face s={s} item={item} size="sm" />
      <span className="need-text">
        <span className="need-sentence">
          <strong>{s.who}</strong> {s.verb}
          {s.what && <span className="need-object">{s.what}</span>}
        </span>
        <span className="need-where">
          {working
            ? `Working: ${working}`
            : `${item.app ? appName(item.app) : "Your agent"}${item.source_label ? ` · ${item.source_label}` : ""} · ${timeLabel(item.chain_at || item.at)}`}
        </span>
      </span>
      <Status item={item} />
    </>
  );
}

/**
 * What settles a card, right on it: the reply, the options, Approve and
 * Decline; or, for a failure no retry can fix, Archive.
 */
function Settle({ item, feed, onArchive }: { item: FeedItem; feed: Feed; onArchive: (item: FeedItem) => void }) {
  const c = choicesFor(item);
  const decides = Boolean(c.approve) || c.decline || c.keep || c.undo || c.archive;
  if (!resolvable(item) && !decides) return null;
  return (
    <div className="need-settle">
      {resolvable(item) && <Resolver key={item.id} item={item} feed={feed} />}
      {decides && (
        <div className="actions">
          <Choices item={item} busy={feed.busy} onDecide={(d) => void feed.resolve(item.id, d)} />
          {c.archive && (
            <button type="button" className="ghost small" disabled={feed.busy} onClick={() => onArchive(item)}>
              Archive
            </button>
          )}
        </div>
      )}
    </div>
  );
}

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
function Track({ track }: { track: Milestone[] }) {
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
function Story({ chain, lead, feed }: { chain: string; lead: FeedItem; feed: Feed }) {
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

/**
 * Talk to your agent: about a chain, or with `chain` "" about anything, which
 * starts a chain of its own. Your agent answers in that chain, and whatever it
 * proposes or does because of it lands there too, under your rules.
 */
export function AskAgent({
  feed,
  chain,
  label,
  onPosted,
}: {
  feed: Feed;
  chain: string;
  label: string;
  onPosted?: (message: FeedItem) => void;
}) {
  const id = useId();
  const [text, setText] = useState("");
  // Images go with it as they do in Chat: picked, pasted or dropped.
  const picker = useImagePicker(feed.images);
  const sendable = (text.trim() || picker.picked.length > 0) && !feed.busy && !picker.uploading;
  const send = async () => {
    const t = text.trim();
    if (!sendable) return;
    const attachments = await picker.upload();
    if (!attachments) return;
    // Which agent answers is set per app in Settings → Agents, not per message.
    const posted = await feed.say(chain, t, attachments);
    if (!posted) return;
    setText("");
    picker.clear();
    onPosted?.(posted);
  };
  return (
    <form
      className={`ask ${chain ? "ask-inline" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onDragOver={picker.onDragOver}
      onDrop={picker.onDrop}
    >
      <PickedImages picker={picker} />
      <label htmlFor={`${id}-ask`} className="ask-label">
        <Spark />
        <span className={chain ? "" : "sr-only"}>{label}</span>
      </label>
      <textarea
        id={`${id}-ask`}
        value={text}
        rows={1}
        aria-label={label}
        placeholder={chain ? "Ask about this, or tell your agent what to do next…" : "Tell your agent… (Enter to send)"}
        onChange={(e) => setText(e.target.value)}
        onPaste={picker.onPaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <AttachButton picker={picker} busy={feed.busy} />
      <button type="submit" className="primary small" disabled={!sendable}>
        {picker.uploading ? "Uploading…" : "Send"}
      </button>
    </form>
  );
}

/** How long a message may wait before the feed wonders where your agent is. */
const AGENT_LATE_MS = 10_000;

/** Under a message nothing has picked up: a hint that no agent may be running. */
function LateHint({ item, live, ai }: { item: FeedItem; live: boolean; ai: Feed["ai"] }) {
  const waiting = item.kind === "message" && item.from === "you" && item.status === "waiting";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!waiting) return;
    const left = item.status_at + AGENT_LATE_MS - Date.now();
    if (left <= 0) {
      setNow(Date.now());
      return;
    }
    const timer = window.setTimeout(() => setNow(Date.now()), left);
    return () => window.clearTimeout(timer);
  }, [waiting, item.status_at]);
  if (!waiting || now - item.status_at < AGENT_LATE_MS) return null;
  return (
    <p className="hint" role="status">
      {notPickedUp(live, ai)}
    </p>
  );
}

/**
 * What a typed row adds: the type's facts (when, due, the game), and a poll's
 * options when it cannot be answered from here.
 */
function Typed({ item }: { item: FeedItem }) {
  if (!item.item_type) return null;
  const facts = typedFacts(item);
  const f = fieldsOf(item);
  const options = item.item_type === "poll" && !resolvable(item) && Array.isArray(f.options) ? (f.options as unknown[]).map(String) : [];
  return (
    <div className="typed">
      <span className="type-tag">{TYPE_LABELS[item.item_type] ?? item.item_type}</span>
      {facts.length > 0 && (
        <dl className="typed-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {options.length > 0 && (
        <div className="chips" aria-label="Options">
          {options.map((o) => (
            <span key={o} className="chip static">
              {o}
            </span>
          ))}
          <span className="muted small-text">Vote in {appLook(item.app).name}</span>
        </div>
      )}
    </div>
  );
}
