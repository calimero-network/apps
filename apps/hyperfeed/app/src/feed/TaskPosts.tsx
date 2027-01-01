import { useEffect, useState } from "react";
import type { FeedItem } from "../hyperfeedTypes";
import type { Feed } from "../useFeed";
import { timeLabel } from "../format";
import { TASKS_SHOWN, taskOf, type TaskPost } from "../tasks";
import { CheckpointDetails } from "../CheckpointDetails";
import { WatchList } from "../WatchList";
import type { CheckpointView } from "../checkpoint";
import { Badge, appName } from "./Badge";
import { Spark } from "./AgentDigestCard";
import { LinkChips } from "./LinkChips";
import { Track } from "./Chain";

/** How many of the newest candidates are read to find the tasks on top. */
const TASKS_READ = 6;

/**
 * What you asked your agent to do, as posts on top of the feed: the goal, who
 * is on it, where it stands, and the latest step, live. A post opens its chain.
 * Only a chain you started is a task, so the newest few candidates are read.
 */
export function TaskPosts({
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

export function Bell() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z" />
      <path d="M10 20.5a2 2 0 004 0" />
    </svg>
  );
}
