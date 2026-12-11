import { useEffect, useId, useRef, type ReactNode } from "react";
import { Icon } from "./ui";

/**
 * "Delete this?": a small dialog with a red button and Cancel. Closes on Esc,
 * ✕, Cancel or a click outside, but not while `busy`. The same look as
 * `DeleteWorkspaceDialog`, without the name to type back.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel = "Delete",
  busy = false,
  onCancel,
  onConfirm,
  testId,
}: {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel?: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  testId?: string;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const pressedOutside = useRef(false);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      if (typeof el.showModal === "function") el.showModal();
      else el.setAttribute("open", "");
    } else if (!open && el.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
    }
  }, [open]);

  const cancel = () => {
    if (!busy) onCancel();
  };

  return (
    <dialog
      ref={ref}
      className="dialog confirm-dialog"
      aria-labelledby={titleId}
      data-testid={testId}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      onMouseDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (pressedOutside.current && e.target === e.currentTarget) cancel();
        pressedOutside.current = false;
      }}
    >
      {open && (
        <form
          className="dialog-body"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) onConfirm();
          }}
        >
          <div className="confirm-head">
            <span className="confirm-icon" aria-hidden="true">
              <Icon name="trash" size={18} />
            </span>
            <button type="button" className="icon-btn" aria-label="Close" onClick={cancel} disabled={busy}>
              <Icon name="x" />
            </button>
          </div>
          <h2 id={titleId}>{title}</h2>
          {children}
          <div className="confirm-actions">
            <button type="button" className="btn ghost" onClick={cancel} disabled={busy} autoFocus>
              Cancel
            </button>
            <button type="submit" className="btn danger" disabled={busy}>
              {confirmLabel}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
