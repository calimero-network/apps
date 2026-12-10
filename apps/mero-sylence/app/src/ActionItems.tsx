import { useMemo, useState, type ReactNode } from "react";
import { AssigneeChip, useMemberNames } from "./Assignee";
import { assignables, type Assignable } from "./lib/assignee";
import { Trash } from "@calimero-network/mero-icons";
import type { ActionView } from "./sylenceApi";
import type { Workspace } from "./useWorkspace";
import { PersonName } from "./names";
import { formatClock } from "./lib/transcript";
import { Icon } from "./ui";
import { findActions } from "../../extension/src/lib/actionItems";
import type { SegmentView } from "./sylenceApi";
import "./polish.css";
import { plainError } from "./lib/errors";

/**
 * A meeting's action items: anyone in the workspace adds, ticks and edits
 * them; the author, the meeting's recorder or the workspace's owner removes
 * one (the contract says the same and refuses anyone else).
 */
export function ActionItems({
  workspace,
  meetingId,
  actions,
  me,
  recorder,
  isOwner,
  segmentStart,
  speakers = [],
  segments,
  regenerate,
}: {
  workspace: Pick<Workspace, "act">;
  meetingId: string;
  actions: ActionView[] | null;
  me: string;
  recorder: string;
  isOwner: boolean;
  /** Where a source segment starts, for the "from 3:05" link; `undefined` when not loaded. */
  segmentStart?: (seq: number) => number | undefined;
  /** The call's speakers by the name shown, with their colour: offered first when assigning. */
  speakers?: readonly { name: string; color: string }[];
  /** The transcript, to find action items in after the call (the extension's switch may have been off). */
  segments?: readonly SegmentView[];
  /** "Regenerate" (the meeting page's `RegenerateActions`), shown in the header for whoever may use it. */
  regenerate?: ReactNode;
}) {
  const memberNames = useMemberNames();
  const people = useMemo(() => assignables(speakers, memberNames), [speakers, memberNames]);
  const [text, setText] = useState("");
  const [assignee, setAssignee] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(plainError(e));
    }
  };

  const add = async () => {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    await run(async () => {
      await workspace.act((c) => c.addAction({ meetingId, text: body, assignee: assignee.trim(), sourceSeq: null }));
      setText("");
      setAssignee("");
    });
    setBusy(false);
  };

  const open = actions?.filter((a) => !a.done).length ?? 0;
  const [finding, setFinding] = useState(false);
  const [foundNote, setFoundNote] = useState<string | null>(null);
  /** Finds action items in the transcript ("I'll…", "can you…"), skipping ones already there. */
  const find = async () => {
    if (!segments?.length) return;
    setFinding(true);
    setFoundNote(null);
    await run(async () => {
      const found = findActions(
        segments.map((s) => ({ seq: s.seq, speaker: s.speaker, name: s.name, text: s.text })),
        (actions ?? []).map((a) => a.text),
      );
      for (const a of found) {
        await workspace.act((c) => c.addAction({ meetingId, text: a.text, assignee: a.assignee, sourceSeq: a.sourceSeq }));
      }
      setFoundNote(found.length ? `Found ${found.length} new` : "Nothing new found");
    });
    setFinding(false);
  };

  return (
    <section className="card actions-card" aria-labelledby="actions-title">
      <div className="card-head">
        <span className="section-icon" aria-hidden="true">
          <Icon name="check" size={14} />
        </span>
        <h2 id="actions-title">Action items</h2>
        {actions && <span className="pill">{open} open</span>}
        {segments && segments.length > 0 && (
          <button
            type="button"
            className="btn small ghost actions-find"
            onClick={() => void find()}
            disabled={finding}
            title="Find action items in the transcript"
            data-testid="find-actions"
          >
            <Icon name="sparkle" size={14} /> {finding ? "Finding…" : (foundNote ?? "Find in transcript")}
          </button>
        )}
        {regenerate}
      </div>
      {actions === null && <p className="empty">Loading…</p>}
      {actions && actions.length === 0 && (
        <p className="empty">None yet. Add one below, or turn a line of the transcript into one.</p>
      )}
      {actions && actions.length > 0 && (
        <ul className="action-list">
          {actions.map((a) => (
            <ActionRow
              key={a.id}
              action={a}
              canRemove={a.createdBy === me || recorder === me || isOwner}
              from={a.sourceSeq !== null ? segmentStart?.(a.sourceSeq) : undefined}
              onToggle={() => run(() => workspace.act((c) => c.setActionDone({ actionId: a.id, done: !a.done })))}
              people={people}
              onEdit={(t, who) => run(() => workspace.act((c) => c.editAction({ actionId: a.id, text: t, assignee: who })))}
              onRemove={() => run(() => workspace.act((c) => c.removeAction({ actionId: a.id })))}
            />
          ))}
        </ul>
      )}
      <form
        className="action-add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          aria-label="New action item"
          placeholder="Add an action item"
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <AssigneeChip name={assignee} people={people} onAssign={setAssignee} label="the new action item" />
        <button type="submit" className="btn primary" disabled={busy || !text.trim()}>
          <Icon name="plus" /> Add
        </button>
      </form>
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function ActionRow({
  action,
  canRemove,
  from,
  people,
  onToggle,
  onEdit,
  onRemove,
}: {
  action: ActionView;
  people: readonly Assignable[];
  canRemove: boolean;
  from?: number;
  onToggle: () => void;
  onEdit: (text: string, assignee: string) => Promise<unknown>;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState<{ text: string } | null>(null);

  if (draft) {
    return (
      <li className="action editing">
        <form
          className="action-edit"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.text.trim()) return;
            void onEdit(draft.text.trim(), action.assignee).then(() => setDraft(null));
          }}
        >
          <input
            aria-label="Action item text"
            autoFocus
            maxLength={500}
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setDraft(null)}
          />
          <button type="submit" className="btn small primary">
            Save
          </button>
          <button type="button" className="btn small ghost" onClick={() => setDraft(null)}>
            Cancel
          </button>
        </form>
      </li>
    );
  }

  return (
    <li className={action.done ? "action done" : "action"} data-testid="action-item">
      <label className="action-check">
        <input type="checkbox" checked={action.done} onChange={onToggle} aria-label={`Done: ${action.text}`} />
        <span className="action-text">{action.text}</span>
      </label>
      <span className="action-meta">
        <AssigneeChip name={action.assignee} people={people} label={action.text} onAssign={(who) => void onEdit(action.text, who)} />
        {from !== undefined && <span className="dim">from {formatClock(from)}</span>}
        <span className="dim">
          added by <PersonName account={action.createdBy} />
        </span>
      </span>
      <span className="row-tools">
        <button
          type="button"
          className="icon-btn"
          aria-label={`Edit ${action.text}`}
          onClick={() => setDraft({ text: action.text })}
        >
          <Icon name="pen" size={14} />
        </button>
        {canRemove && (
          <button type="button" className="icon-btn danger" aria-label={`Remove ${action.text}`} onClick={onRemove}>
            <Trash size={14} aria-hidden="true" />
          </button>
        )}
      </span>
    </li>
  );
}
