import { useEffect, useRef, useState, type SyntheticEvent, type ReactNode } from "react";
import { Folder, Target } from "@calimero-network/mero-icons";
import type { FolderView } from "./generated/client";
import type { Workspace } from "./useWorkspace";
import { useRead } from "./useWorkspace";
import { Icon } from "./ui";
import { inPopover, Popover } from "./Popover";
import "./folders.css";
import { plainError } from "./lib/errors";
import { LoadError } from "./LoadError";

/** The limits the contract holds collections to (logic/src/lib.rs). */
export const FOLDER_NAME_MAX = 80;
export const FOLDERS_MAX = 200;
export const FOLDER_MEETINGS_MAX = 100;

export type FolderKind = "plain" | "interview";

export const KIND_LABEL: Record<FolderKind, string> = { plain: "Collection", interview: "Interview review" };

/** A collection's icon: a target for interview review, else a folder. */
export function FolderMark({ kind, size = 16 }: { kind: string; size?: number }) {
  return (
    <span className={`folder-mark${kind === "interview" ? " lens" : ""}`} aria-hidden="true">
      {kind === "interview" ? <Target size={size} /> : <Folder size={size} />}
    </span>
  );
}

/** A modal `<dialog>`: opens with `open`, closes on Esc, ✕ or a click on the backdrop. */
export function Modal({
  open,
  onClose,
  labelledBy,
  className = "",
  children,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  className?: string;
  children: ReactNode;
  testId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      if (typeof d.showModal === "function") d.showModal();
      else d.setAttribute("open", "");
    } else if (!open && d.open) {
      if (typeof d.close === "function") d.close();
      else d.removeAttribute("open");
    }
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`dialog ${className}`}
      aria-labelledby={labelledBy}
      data-testid={testId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (pressedOutside.current && e.target === e.currentTarget) onClose();
        pressedOutside.current = false;
      }}
    >
      {open && children}
    </dialog>
  );
}

/**
 * "New collection": a name and what it is for. An interview-review
 * collection reads its calls against a brief for a role (written next).
 */
export function NewFolderDialog({
  open,
  onClose,
  onCreate,
  initialKind = "plain",
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (name: string, kind: FolderKind) => Promise<unknown>;
  initialKind?: FolderKind;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<FolderKind>(initialKind);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setName("");
      setKind(initialKind);
      setError(null);
    }
  }, [open, initialKind]);
  const trimmed = name.trim();
  const submit = async (e: SyntheticEvent) => {
    e.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(trimmed, kind);
      onClose();
    } catch (err) {
      setError(plainError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} labelledBy="new-folder-title" className="folder-dialog" testId="new-folder-dialog">
      <form className="dialog-body" onSubmit={(e) => void submit(e)}>
        <div className="confirm-head">
          <span className="confirm-icon neutral" aria-hidden="true">
            <Folder size={18} />
          </span>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <h2 id="new-folder-title">New collection</h2>
        <label className="field">
          <span className="field-label">Name</span>
          <input
            autoFocus
            value={name}
            maxLength={FOLDER_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            placeholder={kind === "interview" ? "e.g. Backend engineer, Q1" : "e.g. Customer calls"}
            data-testid="folder-name"
          />
        </label>
        <fieldset className="kind-picker">
          <legend className="field-label">What it's for</legend>
          {(["plain", "interview"] as const).map((k) => (
            <label key={k} className={`kind-option${kind === k ? " active" : ""}`}>
              <input type="radio" name="folder-kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
              <FolderMark kind={k} size={18} />
              <span>
                <span className="kind-title">{k === "plain" ? "Keep calls together" : "Interview review"}</span>
                <span className="kind-text">
                  {k === "plain"
                    ? "Related calls in one place. A call can be in several collections."
                    : "Write a brief for the role, review each candidate's interview against it, and compare them."}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        {error && (
          <p className="err small" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary" disabled={!trimmed || busy} data-testid="create-folder">
          {busy ? <span className="btn-spinner" aria-hidden="true" /> : <Icon name="plus" />} Create collection
        </button>
      </form>
    </Modal>
  );
}

/**
 * The workspace's collections: one card each (name, kind, calls), and "New
 * collection". Opening one, or making one, goes to its page.
 */
export function FoldersPage({
  workspace,
  onOpen,
}: {
  workspace: Pick<Workspace, "act" | "client" | "version">;
  onOpen: (id: string) => void;
}) {
  const folders = useRead(workspace.client, workspace.version, (c) => c.listFolders(), []);
  const [creating, setCreating] = useState<FolderKind | null>(null);
  const list = folders.data ?? [];
  const full = list.length >= FOLDERS_MAX;
  const newButton = (kind: FolderKind, label: string, primary = false) => (
    <button
      type="button"
      className={`btn small${primary ? " primary" : ""}`}
      onClick={() => setCreating(kind)}
      disabled={full || !workspace.client}
      title={full ? `A workspace keeps at most ${FOLDERS_MAX} collections` : undefined}
      data-testid={kind === "interview" ? "new-interview-folder" : "new-folder"}
    >
      {kind === "interview" ? <Target size={14} aria-hidden="true" /> : <Icon name="plus" size={14} />} {label}
    </button>
  );
  return (
    <section className="folders" aria-labelledby="folders-title" data-testid="folders">
      <div className="folders-head">
        <h2 id="folders-title" className="folders-title">
          Collections
        </h2>
        <span className="spacer" />
        {list.length > 0 && newButton("plain", "New collection")}
      </div>
      {folders.error && <LoadError stale={folders.data !== null} error={folders.error} onRetry={folders.retry} />}
      {!folders.data && !folders.error && <FoldersSkeleton />}
      {folders.data && list.length === 0 && (
        <div className="card folders-empty">
          <span className="folders-empty-mark" aria-hidden="true">
            <Folder size={22} />
          </span>
          <h3>Keep related calls together</h3>
          <p className="dim">
            A collection groups calls, and a call can be in several. An interview review also reads each candidate's call against a brief for
            the role and ranks them.
          </p>
          <div className="row folders-empty-actions">
            {newButton("plain", "New collection", true)}
            {newButton("interview", "New interview review")}
          </div>
        </div>
      )}
      {list.length > 0 && (
        <ul className="folder-grid">
          {list.map((f) => (
            <li key={f.id}>
              <button type="button" className="folder-card" onClick={() => onOpen(f.id)} data-testid="folder-card">
                <FolderMark kind={f.kind} size={18} />
                <span className="folder-card-main">
                  <span className="folder-card-name" title={f.name}>
                    {f.name}
                  </span>
                  <span className="folder-card-meta">
                    {f.meetings} {f.meetings === 1 ? "call" : "calls"}
                    {f.kind === "interview" && (
                      <>
                        <span className="dot" aria-hidden="true" />
                        {KIND_LABEL.interview}
                      </>
                    )}
                  </span>
                </span>
                <Icon name="right" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <NewFolderDialog
        open={creating !== null}
        initialKind={creating ?? "plain"}
        onClose={() => setCreating(null)}
        onCreate={async (name, kind) => {
          const made = await workspace.act((c) => c.createFolder({ name, kind }));
          onOpen(made.id);
        }}
      />
    </section>
  );
}

function FoldersSkeleton() {
  return (
    <ul className="folder-grid" aria-busy="true" aria-label="Loading collections">
      {[0, 1, 2].map((i) => (
        <li key={i} className="folder-card skeleton" />
      ))}
    </ul>
  );
}

/**
 * "Add to collection": a menu of the workspace's collections with a tick on
 * the ones the meeting is in; a click adds or takes it out. "New collection"
 * makes one and puts the meeting in it.
 */
export function AddToFolder({
  workspace,
  meetingId,
  compact = false,
}: {
  workspace: Pick<Workspace, "act" | "client" | "version">;
  meetingId: string;
  /** An icon button (a meetings-list row) rather than a labelled one. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [tick, setTick] = useState(0);
  const folders = useRead(workspace.client, open ? workspace.version + tick : -1, (c) => (open ? c.listFolders() : Promise.resolve([] as FolderView[])), [open]);
  const mine = useRead(
    workspace.client,
    open ? workspace.version + tick : -1,
    (c) => (open ? c.meetingFolders({ meetingId }) : Promise.resolve([] as string[])),
    [open, meetingId],
  );
  const inIt = new Set(mine.data ?? []);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!inPopover(e.target) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const toggle = async (f: FolderView) => {
    setBusy(f.id);
    setError(null);
    try {
      if (inIt.has(f.id)) await workspace.act((c) => c.removeFromFolder({ folderId: f.id, meetingId }));
      else await workspace.act((c) => c.addToFolder({ folderId: f.id, meetingId }));
      setTick((t) => t + 1);
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={compact ? "icon-btn row-folder-btn" : "btn small ghost"}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={compact ? "Add to collection" : undefined}
        title="Add to collection"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        data-testid="add-to-folder"
      >
        <Folder size={compact ? 16 : 14} aria-hidden="true" />
        {!compact && " Collections"}
      </button>
      {open && (
        <Popover anchor={button.current} width={260} label="Collections" className="folder-menu">
          <div className="folder-menu-body" role="menu">
            {!folders.data && !folders.error && <p className="dim small folder-menu-note">Loading collections…</p>}
            {folders.data?.length === 0 && <p className="dim small folder-menu-note">No collections yet.</p>}
            {folders.data?.map((f) => {
              const checked = inIt.has(f.id);
              const full = !checked && f.meetings >= FOLDER_MEETINGS_MAX;
              return (
                <button
                  key={f.id}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={checked}
                  className="folder-menu-item"
                  disabled={busy !== null || full}
                  title={full ? `A collection holds at most ${FOLDER_MEETINGS_MAX} calls` : undefined}
                  onClick={() => void toggle(f)}
                >
                  <FolderMark kind={f.kind} />
                  <span className="folder-menu-name">{f.name}</span>
                  {busy === f.id ? (
                    <span className="btn-spinner" aria-hidden="true" />
                  ) : (
                    <span className={`folder-check${checked ? " on" : ""}`} aria-hidden="true">
                      {checked && <Icon name="check" size={12} />}
                    </span>
                  )}
                </button>
              );
            })}
            {error && (
              <p className="err small folder-menu-note" role="alert">
                {error}
              </p>
            )}
            <button
              type="button"
              role="menuitem"
              className="folder-menu-item new"
              onClick={() => {
                setOpen(false);
                setCreating(true);
              }}
            >
              <Icon name="plus" /> New collection
            </button>
          </div>
        </Popover>
      )}
      <NewFolderDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreate={async (name, kind) => {
          const made = await workspace.act((c) => c.createFolder({ name, kind }));
          await workspace.act((c) => c.addToFolder({ folderId: made.id, meetingId }));
        }}
      />
    </>
  );
}
