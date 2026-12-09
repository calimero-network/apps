import { useEffect, useRef, useState } from "react";
import type { WorkspaceDeletion } from "./lib/manage";
import { Icon } from "./ui";

/**
 * "Delete <workspace>?": a dialog that spells out what goes, and asks for the
 * workspace's name typed back before the red button works. Closes on Esc, ✕,
 * Cancel or a click outside, but not while the delete is running.
 *
 * `plan` says how it can be deleted from here (`workspaceDeletion`): `null`
 * while that is being checked; with its organization (said plainly); or not
 * from here, with why and where instead, and no delete button at all.
 * Without one it is a plain delete.
 */
export function DeleteWorkspaceDialog({
  name,
  open,
  busy,
  error,
  plan,
  homeUrl,
  onCancel,
  onConfirm,
}: {
  name: string;
  open: boolean;
  busy: boolean;
  error?: string | null;
  plan?: WorkspaceDeletion | null;
  /** The cluster's page (Calimero Home) on the workspace's organization, where it applies. */
  homeUrl?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const pressedOutside = useRef(false);
  const [typed, setTyped] = useState("");
  const wanted = name.trim() || "delete";

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      setTyped("");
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
  const matches = typed.trim() === wanted;
  const how = plan === undefined ? { how: "direct" as const } : plan;
  const title = name || "this workspace";

  return (
    <dialog
      ref={ref}
      className="dialog confirm-dialog"
      aria-labelledby="delete-ws-title"
      data-testid="delete-workspace-dialog"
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
            if (matches && !busy) onConfirm();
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
          {how === null ? (
            <>
              <h2 id="delete-ws-title">Delete {title}?</h2>
              {error ? (
                <p className="err small">{error}</p>
              ) : (
                <p className="empty" role="status">
                  Checking what goes with it…
                </p>
              )}
              <div className="confirm-actions">
                <button type="button" className="btn ghost" onClick={cancel}>
                  Cancel
                </button>
              </div>
            </>
          ) : how.how === "elsewhere" ? (
            <>
              <h2 id="delete-ws-title">{title} can&apos;t be deleted here</h2>
              <p className="empty" data-testid="delete-elsewhere">
                {elsewhereWhy(how)}
              </p>
              {homeUrl && how.why !== "notOwner" && (
                <p>
                  <a className="inline-link" href={homeUrl} target="_blank" rel="noopener noreferrer" data-testid="delete-in-home">
                    Open Calimero Home <Icon name="right" size={12} />
                  </a>
                </p>
              )}
              <div className="confirm-actions">
                <button type="button" className="btn ghost" onClick={cancel}>
                  Close
                </button>
              </div>
            </>
          ) : (
            <>
          <h2 id="delete-ws-title">Delete {title}?</h2>
          <p className="empty">
            Every meeting, recording, transcript and action item in it is deleted for everyone in the workspace. This
            can&apos;t be undone.
          </p>
          {how.how === "org" && (
            <p className="empty" data-testid="delete-org-note">
              Its organization <b>“{how.orgName}”</b> is deleted with it. It holds nothing else: no other workspace or
              app. Your Calimero node asks you to approve with your passkey.
            </p>
          )}
          <label className="confirm-label">
            <span>
              Type <b>{wanted}</b> to confirm
            </span>
            <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} disabled={busy} aria-label={`Type ${wanted} to confirm`} />
          </label>
          {error && <p className="err small">{error}</p>}
          <div className="confirm-actions">
            <button type="button" className="btn ghost" onClick={cancel} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn danger" disabled={!matches || busy}>
              {busy ? "Deleting…" : "Delete workspace"}
            </button>
          </div>
            </>
          )}
        </form>
      )}
    </dialog>
  );
}

/** Why a workspace is not deleted from here, and what to do instead. */
function elsewhereWhy(plan: Extract<WorkspaceDeletion, { how: "elsewhere" }>): string {
  if (plan.why === "notOwner") {
    return `Deleting a workspace from Sylence deletes its organization “${plan.orgName}” with it, and only the organization's owner can do that. Ask its owner to delete it.`;
  }
  if (plan.why === "noOrg") {
    return "This workspace has no organization of its own. Delete it on the cluster's page (Calimero Home).";
  }
  return `This workspace shares its organization “${plan.orgName}” with other workspaces or apps, so it isn't deleted from here. Delete it on the cluster's page (Calimero Home).`;
}
