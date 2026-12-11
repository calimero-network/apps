import { useState } from "react";
import { AssigneeChip } from "./Assignee";
import { ConfirmDialog } from "./ConfirmDialog";
import type { Assignable } from "./lib/assignee";
import "./polish.css";

/**
 * An action item being edited, as a card: its text across the full width,
 * who it is for under it, then Cancel and Save on the right. Enter saves
 * (Shift+Enter breaks the line), Esc cancels.
 */
export function ActionEditCard({
  text,
  assignee,
  people,
  onPicker,
  onSave,
  onCancel,
}: {
  text: string;
  assignee: string;
  people: readonly Assignable[];
  /** The assignee picker opened. */
  onPicker?: () => void;
  onSave: (text: string, assignee: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(text);
  const [who, setWho] = useState(assignee);
  const save = () => {
    if (draft.trim()) onSave(draft.trim(), who);
  };
  return (
    <form
      className="action-edit"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <textarea
        aria-label="Action item text"
        autoFocus
        rows={2}
        maxLength={500}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            save();
          }
        }}
      />
      <div className="action-edit-foot">
        <AssigneeChip name={who} people={people} label="this action item" onOpen={onPicker} onAssign={setWho} />
        <span className="action-edit-buttons">
          <button type="button" className="btn small ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn small primary" disabled={!draft.trim()}>
            Save
          </button>
        </span>
      </div>
    </form>
  );
}

/** "Delete this action item?", with the item's text, before it goes. */
export function RemoveActionDialog({ text, onCancel, onConfirm }: { text: string; onCancel: () => void; onConfirm: () => void }) {
  return (
    <ConfirmDialog open title="Delete this action item?" onCancel={onCancel} onConfirm={onConfirm} testId="remove-action-dialog">
      <p className="confirm-quote">{text}</p>
      <p className="empty">It is deleted for everyone in the workspace.</p>
    </ConfirmDialog>
  );
}
