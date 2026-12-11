import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { Clock, FileText, Trash } from "@calimero-network/mero-icons";
import type { Brief, FolderMeeting, FolderView, MeetingView, Report, Review } from "./generated/client";
import type { Workspace } from "./useWorkspace";
import { useRead } from "./useWorkspace";
import { LoadError } from "./LoadError";
import { plainError } from "./lib/errors";
import type { FolderTab } from "./route";
import { Icon } from "./ui";
import { PlatformMark } from "./PlatformMark";
import { PersonName } from "./names";
import { useMemberNames } from "./Assignee";
import { inPopover, Popover } from "./Popover";
import { formatDuration, formatWhen, searchMeetings, speakerKey } from "./lib/transcript";
import { BRIEF_LIMITS, EMPTY_BRIEF, briefReady, callsToRead, labelName, type LensCall } from "./lib/lens";
import { FOLDER_MEETINGS_MAX, FOLDER_NAME_MAX, FolderMark, KIND_LABEL, Modal, type FolderKind } from "./Folders";
import { LensResults, LensRunner } from "./LensResults";
import { useLens } from "./useLens";
import "./folders.css";

type FolderWorkspace = Pick<Workspace, "act" | "client" | "version"> & Partial<Pick<Workspace, "subscribe">>;

/** A collection: its calls; for an interview review also the brief and the results. */
export function FolderPage({
  workspace,
  folderId,
  tab = "calls",
  onTab,
  onBack,
  onOpenMeeting,
}: {
  workspace: FolderWorkspace;
  folderId: string;
  tab?: FolderTab;
  onTab: (tab: FolderTab) => void;
  onBack: () => void;
  onOpenMeeting: (id: string, seq?: number) => void;
}) {
  const folder = useRead(workspace.client, workspace.version, (c) => c.getFolder({ folderId }), [folderId]);
  const items = useRead(workspace.client, workspace.version, (c) => c.folderMeetings({ folderId }), [folderId]);
  const lens = folder.data?.kind === "interview";
  const reviews = useRead(workspace.client, workspace.version, (c) => (lens ? c.lensReviews({ folderId }) : Promise.resolve([] as Review[])), [folderId, lens]);
  const report = useRead(workspace.client, workspace.version, (c) => (lens ? c.lensReport({ folderId }) : Promise.resolve(null as Report | null)), [folderId, lens]);

  if (folder.error && !folder.data) {
    return (
      <section className="card">
        <button type="button" className="btn small ghost" onClick={onBack}>
          <Icon name="left" size={14} /> All collections
        </button>
        {(folder.error as { appCode?: string }).appCode === "NotFound" ? (
          <p className="err" role="alert">
            This collection was deleted.
          </p>
        ) : (
          <LoadError error={folder.error} onRetry={folder.retry} />
        )}
      </section>
    );
  }
  if (!folder.data) return <FolderSkeleton />;
  const f = folder.data;
  const shownTab: FolderTab = lens ? tab : "calls";
  return (
    <div className="folder-page" data-testid="folder-page">
      <FolderHeader workspace={workspace} folder={f} onBack={onBack} />
      {lens && (
        <nav className="tabs folder-tabs" role="tablist" aria-label="Collection">
          {(["calls", "brief", "results"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={shownTab === t} className={shownTab === t ? "tab active" : "tab"} onClick={() => onTab(t)}>
              {t === "calls" ? "Calls" : t === "brief" ? "Brief" : "Results"}
              {t === "calls" && <span className="count">{f.meetings}</span>}
              {t === "brief" && !briefReady(f.brief) && <span className="tab-dot" aria-label="to write" />}
            </button>
          ))}
        </nav>
      )}
      {shownTab === "calls" && (
        <CallsTab workspace={workspace} folder={f} items={items.data} error={items.error} onRetry={items.retry} reviews={reviews.data ?? []} onOpenMeeting={onOpenMeeting} />
      )}
      {shownTab === "brief" && <BriefEditor workspace={workspace} folder={f} onSaved={() => onTab("results")} />}
      {shownTab === "results" && (
        <ResultsTab
          workspace={workspace}
          folder={f}
          items={items.data ?? []}
          reviews={reviews.data ?? []}
          report={report.data ?? null}
          onOpenMeeting={onOpenMeeting}
          onEditBrief={() => onTab("brief")}
        />
      )}
    </div>
  );
}

function FolderSkeleton() {
  return (
    <div className="folder-page" aria-busy="true" aria-label="Loading the collection">
      <div className="card folder-head skeleton-block tall" />
      <div className="card skeleton-block" />
    </div>
  );
}

// ── header: name, kind, delete ────────────────────────────────────────────────

function FolderHeader({ workspace, folder, onBack }: { workspace: FolderWorkspace; folder: FolderView; onBack: () => void }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(folder.name);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(plainError(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const rename = async (e: SyntheticEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n || n === folder.name) return setRenaming(false);
    if (await run(() => workspace.act((c) => c.renameFolder({ folderId: folder.id, name: n })))) setRenaming(false);
  };
  const kind = folder.kind as FolderKind;
  return (
    <header className="card folder-head">
      <div className="meeting-head-top">
        <button type="button" className="btn small ghost" onClick={onBack}>
          <Icon name="left" size={14} /> All collections
        </button>
        {folder.canManage && (
          <div className="meeting-tools">
            <button type="button" className="btn small ghost" onClick={() => setDeleting(true)} data-testid="delete-folder">
              <Trash size={14} aria-hidden="true" /> Delete
            </button>
          </div>
        )}
      </div>
      <div className="folder-head-main">
        <FolderMark kind={folder.kind} size={22} />
        <div className="folder-head-text">
          {renaming ? (
            <form className="title-form" onSubmit={(e) => void rename(e)}>
              <input autoFocus aria-label="Collection name" value={name} maxLength={FOLDER_NAME_MAX} onChange={(e) => setName(e.target.value)} />
              <button type="submit" className="btn small primary" disabled={busy || !name.trim()}>
                Save
              </button>
              <button type="button" className="btn small ghost" onClick={() => (setRenaming(false), setName(folder.name))}>
                Cancel
              </button>
            </form>
          ) : (
            <h1 className="folder-title">
              {folder.name}
              {folder.canManage && (
                <button type="button" className="icon-btn" aria-label="Rename collection" title="Rename" onClick={() => (setName(folder.name), setRenaming(true))}>
                  <Icon name="pen" size={14} />
                </button>
              )}
            </h1>
          )}
          <p className="meeting-meta">
            <span>
              {folder.meetings} {folder.meetings === 1 ? "call" : "calls"}
            </span>
            <span className="dot" aria-hidden="true" />
            <span>
              Made by <PersonName account={folder.createdBy} />
            </span>
          </p>
        </div>
        {folder.canManage ? (
          <div className="segmented folder-kind" role="radiogroup" aria-label="Collection kind">
            {(["plain", "interview"] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                className={kind === k ? "active" : ""}
                disabled={busy}
                onClick={() => kind !== k && void run(() => workspace.act((c) => c.setFolderKind({ folderId: folder.id, kind: k })))}
              >
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
        ) : (
          <span className="badge">{KIND_LABEL[kind] ?? folder.kind}</span>
        )}
      </div>
      {error && (
        <p className="err small" role="alert">
          {error}
        </p>
      )}
      <Modal open={deleting} onClose={() => setDeleting(false)} labelledBy="delete-folder-title" className="confirm-dialog" testId="delete-folder-dialog">
        <div className="dialog-body">
          <div className="confirm-head">
            <span className="confirm-icon" aria-hidden="true">
              <Icon name="trash" size={18} />
            </span>
            <button type="button" className="icon-btn" aria-label="Close" onClick={() => setDeleting(false)}>
              <Icon name="x" />
            </button>
          </div>
          <h2 id="delete-folder-title">Delete “{folder.name}”?</h2>
          <p className="empty">
            The collection{folder.kind === "interview" ? ", its brief and its reviews go" : " goes"} for everyone in the workspace. The {folder.meetings}{" "}
            {folder.meetings === 1 ? "call" : "calls"} in it stay where they are.
          </p>
          {error && <p className="err small">{error}</p>}
          <div className="confirm-actions">
            <button type="button" className="btn ghost" onClick={() => setDeleting(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={busy}
              data-testid="confirm-delete-folder"
              onClick={() =>
                void run(() => workspace.act((c) => c.deleteFolder({ folderId: folder.id }))).then((ok) => {
                  if (ok) {
                    setDeleting(false);
                    onBack();
                  }
                })
              }
            >
              Delete collection
            </button>
          </div>
        </div>
      </Modal>
    </header>
  );
}

// ── calls ─────────────────────────────────────────────────────────────────────

/** Every speaker label of a meeting, the recorder first, with the name it reads as. */
export function speakerOptions(m: Pick<MeetingView, "speakers" | "speakerNames">): { label: string; name: string }[] {
  const seen = new Set<string>();
  const out: { label: string; name: string }[] = [];
  for (const s of m.speakers) {
    const label = speakerKey(s.speaker, s.name);
    if (seen.has(label)) continue;
    seen.add(label);
    out.push({ label, name: labelName(m, label) });
  }
  return out.sort((a, b) => Number(b.label === "you") - Number(a.label === "you"));
}

/** The speaker labels of a meeting someone could be the candidate of: everyone but the recorder. */
export function candidateOptions(m: Pick<MeetingView, "speakers" | "speakerNames">): { label: string; name: string }[] {
  return speakerOptions(m).filter((o) => o.label !== "you");
}

function CallsTab({
  workspace,
  folder,
  items,
  error,
  onRetry,
  reviews,
  onOpenMeeting,
}: {
  workspace: FolderWorkspace;
  folder: FolderView;
  items: FolderMeeting[] | null;
  error: Error | null;
  onRetry: () => void;
  reviews: Review[];
  onOpenMeeting: (id: string) => void;
}) {
  const stale = useMemo(
    () => new Set(items ? callsToRead(folder.brief, items.map((item) => ({ item, candidate: item.candidate || null })), reviews).map((c) => c.item.meeting.id) : []),
    [items, folder.brief, reviews],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const lens = folder.kind === "interview";
  const reviewOf = new Map(reviews.map((r) => [r.meetingId, r]));
  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    setFailure(null);
    try {
      await fn();
    } catch (e) {
      setFailure(plainError(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="card folder-calls" aria-label="Calls in this collection">
      <div className="card-head">
        <h2>Calls</h2>
        <span className="spacer" />
        <AddCalls workspace={workspace} folder={folder} inFolder={new Set(items?.map((i) => i.meeting.id))} />
      </div>
      {error && <LoadError stale={items !== null} error={error} onRetry={onRetry} />}
      {failure && (
        <p className="err small" role="alert">
          {failure}
        </p>
      )}
      {!items && !error && <p className="dim">Loading…</p>}
      {items?.length === 0 && (
        <div className="folder-empty">
          <FolderMark kind={folder.kind} size={22} />
          <p>
            {lens
              ? "Add the interview calls to compare. Each call has one candidate: Sylence guesses who it is, and you can confirm who's who."
              : "No calls here yet. Add some with “Add calls”, or from a call's page."}
          </p>
        </div>
      )}
      {items && items.length > 0 && (
        <ul className="meeting-list folder-call-list">
          {items.map(({ meeting: m, candidate, interviewers }) => {
            const review = reviewOf.get(m.id);
            return (
              <li key={m.id} className="folder-call">
                <button type="button" className="meeting-row" onClick={() => onOpenMeeting(m.id)} data-testid="folder-call">
                  <PlatformMark platform={m.platform} />
                  <span className="meeting-main">
                    <span className="meeting-title">{m.title}</span>
                    <span className="meeting-meta">
                      <span>{formatWhen(m.startedAt)}</span>
                      <span className="dot" aria-hidden="true" />
                      <span>
                        <Clock size={12} aria-hidden="true" /> {m.durationMs ? formatDuration(m.durationMs) : "—"}
                      </span>
                      <span className="dot" aria-hidden="true" />
                      <span>
                        <FileText size={12} aria-hidden="true" /> {m.words.toLocaleString()} words
                      </span>
                    </span>
                  </span>
                </button>
                <div className="folder-call-tools">
                  {lens && (
                    <>
                      {review && <ScoreBadge value={review.overall} stale={stale.has(m.id)} />}
                      <RolesPicker
                        meeting={m}
                        candidate={candidate}
                        interviewers={interviewers}
                        guessed={review && !candidate ? review.name : null}
                        busy={busy === m.id}
                        onSave={(c, i) => act(m.id, () => workspace.act((x) => x.setRoles({ folderId: folder.id, meetingId: m.id, candidate: c, interviewers: i })))}
                      />
                    </>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove ${m.title} from this collection`}
                    title="Remove from the collection (the call stays)"
                    disabled={busy === m.id}
                    onClick={() => void act(m.id, () => workspace.act((c) => c.removeFromFolder({ folderId: folder.id, meetingId: m.id })))}
                    data-testid="remove-from-folder"
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** A call's overall score in the list; dimmed when the review is out of date. */
function ScoreBadge({ value, stale }: { value: number; stale: boolean }) {
  return (
    <span className={`badge score-badge${stale ? " muted" : ""}`} title={stale ? "Overall score (out of date: review it again)" : "Overall score"}>
      {value}
    </span>
  );
}

/**
 * Who's who in one call: the candidate (or "Auto", the page's guess) and the
 * interviewers. Every speaker not picked as the candidate is read as an
 * interviewer either way; confirming them is for the team's record.
 */
export function RolesPicker({
  meeting,
  candidate,
  interviewers,
  guessed,
  busy,
  onSave,
}: {
  meeting: Pick<MeetingView, "title" | "speakers" | "speakerNames">;
  candidate: string;
  interviewers: readonly string[];
  /** Who the last review took as the candidate when nobody was picked. */
  guessed: string | null;
  busy: boolean;
  onSave: (candidate: string, interviewers: string[]) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(candidate);
  const [team, setTeam] = useState<string[]>([...interviewers]);
  const button = useRef<HTMLButtonElement>(null);
  const everyone = speakerOptions(meeting);
  const options = candidateOptions(meeting);
  useEffect(() => {
    if (!open) return;
    setPick(candidate);
    setTeam([...interviewers]);
    const away = (e: MouseEvent) => {
      if (!inPopover(e.target) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
    // Reset to what is saved each time it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const shown = candidate ? labelName(meeting, candidate) : guessed ? `Auto: ${guessed}` : "Auto";
  const save = async () => {
    await onSave(pick, pick ? team.filter((t) => t !== pick) : []);
    setOpen(false);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="btn small ghost roles-btn"
        aria-expanded={open}
        aria-label={`Who's who in ${meeting.title}: candidate ${shown}`}
        disabled={busy}
        onClick={() => setOpen((o) => !o)}
        data-testid="roles-button"
      >
        <Icon name="user" size={14} /> {shown}
      </button>
      {open && (
        <Popover anchor={button.current} width={300} label={`Who's who in ${meeting.title}`} className="folder-menu roles-menu">
          <div className="folder-menu-body roles-body" data-testid="roles-picker">
            <label className="field">
              <span className="field-label">Candidate</span>
              <select value={pick} onChange={(e) => setPick(e.target.value)} data-testid="candidate-select">
                <option value="">{guessed ? `Auto (${guessed})` : "Auto: who talks most"}</option>
                {options.map((o) => (
                  <option key={o.label} value={o.label}>
                    {o.name}
                  </option>
                ))}
                {candidate && !options.some((o) => o.label === candidate) && <option value={candidate}>{candidate}</option>}
              </select>
            </label>
            <fieldset className="field roles-team" disabled={!pick}>
              <legend className="field-label">Interviewers</legend>
              {!pick && <p className="dim small">Pick the candidate first; until then everyone else counts as an interviewer.</p>}
              {pick &&
                everyone
                  .filter((o) => o.label !== pick)
                  .map((o) => (
                    <label key={o.label} className="roles-option">
                      <input
                        type="checkbox"
                        checked={team.includes(o.label)}
                        onChange={(e) => setTeam((t) => (e.target.checked ? [...t, o.label] : t.filter((x) => x !== o.label)))}
                      />
                      {o.name}
                    </label>
                  ))}
            </fieldset>
            <div className="roles-actions">
              <button type="button" className="btn small ghost" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn small primary" disabled={busy} onClick={() => void save()} data-testid="save-roles">
                Save
              </button>
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}

/** "Add calls": the workspace's meetings not in the collection, searchable; a click adds one. */
function AddCalls({ workspace, folder, inFolder }: { workspace: FolderWorkspace; folder: FolderView; inFolder: ReadonlySet<string> }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const meetings = useRead(workspace.client, open ? workspace.version : -1, (c) => (open ? c.listMeetings() : Promise.resolve([] as MeetingView[])), [open]);
  const shown = useMemo(() => searchMeetings((meetings.data ?? []).filter((m) => !inFolder.has(m.id)), query).slice(0, 50), [meetings.data, inFolder, query]);
  const full = folder.meetings >= FOLDER_MEETINGS_MAX;
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!inPopover(e.target) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="btn small"
        aria-expanded={open}
        disabled={full}
        title={full ? `A collection holds at most ${FOLDER_MEETINGS_MAX} calls` : undefined}
        onClick={() => setOpen((o) => !o)}
        data-testid="add-calls"
      >
        <Icon name="plus" size={14} /> Add calls
      </button>
      {open && (
        <Popover anchor={button.current} width={340} label="Add calls" className="folder-menu">
          <div className="folder-menu-body">
            <div className="search folder-menu-search">
              <Icon name="search" />
              <input type="search" autoFocus aria-label="Search calls" placeholder="Search calls" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            {!meetings.data && <p className="dim small folder-menu-note">Loading calls…</p>}
            {meetings.data && shown.length === 0 && <p className="dim small folder-menu-note">{query ? "No call matches." : "Every call is in this collection already."}</p>}
            <div className="folder-menu-scroll">
              {shown.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="folder-menu-item"
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy(m.id);
                    setError(null);
                    try {
                      await workspace.act((c) => c.addToFolder({ folderId: folder.id, meetingId: m.id }));
                    } catch (e) {
                      setError(plainError(e));
                    } finally {
                      setBusy(null);
                    }
                  }}
                  data-testid="add-call"
                >
                  <PlatformMark platform={m.platform} size={20} />
                  <span className="folder-menu-name">
                    {m.title}
                    <span className="dim small"> · {formatWhen(m.startedAt)}</span>
                  </span>
                  {busy === m.id ? <span className="btn-spinner" aria-hidden="true" /> : <Icon name="plus" size={14} />}
                </button>
              ))}
            </div>
            {error && (
              <p className="err small folder-menu-note" role="alert">
                {error}
              </p>
            )}
          </div>
        </Popover>
      )}
    </>
  );
}

// ── the brief ─────────────────────────────────────────────────────────────────

/** Edits a folder's brief: role, what it needs, what to look for, questions, weighted criteria. */
export function BriefEditor({
  workspace,
  folder,
  onSaved,
}: {
  workspace: Pick<Workspace, "act">;
  folder: Pick<FolderView, "id" | "brief" | "briefBy" | "briefAt">;
  onSaved?: () => void;
}) {
  const [draft, setDraft] = useState<Brief>(() => folder.brief ?? EMPTY_BRIEF);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const savedJson = JSON.stringify(folder.brief);
  const dirty = JSON.stringify(draft) !== savedJson;
  // Someone else saved meanwhile and nothing here is edited: show theirs.
  useEffect(() => {
    if (!dirty) setDraft(JSON.parse(savedJson) as Brief);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedJson]);
  const set = (patch: Partial<Brief>) => {
    setSaved(false);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const L = BRIEF_LIMITS;
  const names = draft.criteria.map((c) => c.name.trim().toLowerCase()).filter(Boolean);
  const duplicate = names.find((n, i) => names.indexOf(n) !== i);
  const save = async (e: SyntheticEvent) => {
    e.preventDefault();
    if (duplicate) return;
    setBusy(true);
    setError(null);
    try {
      await workspace.act((c) =>
        c.setBrief({
          folderId: folder.id,
          brief: {
            ...draft,
            questions: draft.questions.map((q) => q.trim()).filter(Boolean),
            criteria: draft.criteria.filter((c) => c.name.trim()).map((c) => ({ name: c.name.trim(), weight: c.weight })),
          },
        }),
      );
      setSaved(true);
      onSaved?.();
    } catch (err) {
      setError(plainError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card brief" onSubmit={(e) => void save(e)} aria-labelledby="brief-title" data-testid="brief-editor">
      <div className="card-head">
        <h2 id="brief-title">Brief for the role</h2>
        <span className="spacer" />
        {folder.briefAt !== "0" && folder.briefBy && (
          <span className="dim small">
            Last edited by <PersonName account={folder.briefBy} /> · {formatWhen(folder.briefAt)}
          </span>
        )}
      </div>
      <p className="dim brief-lede">Every interview in this collection is graded against this brief. Change it any time and review the calls again.</p>
      <label className="field">
        <span className="field-label">Job title</span>
        <input value={draft.role} maxLength={L.role} onChange={(e) => set({ role: e.target.value })} placeholder="e.g. Senior backend engineer" data-testid="brief-role" />
      </label>
      <label className="field">
        <span className="field-label">What the role needs</span>
        <textarea rows={3} value={draft.needs} maxLength={L.text} onChange={(e) => set({ needs: e.target.value })} placeholder="Skills, experience, the team they join" />
        <span className="field-count">
          {draft.needs.length.toLocaleString()} / {L.text.toLocaleString()}
        </span>
      </label>
      <label className="field">
        <span className="field-label">What to look for</span>
        <textarea rows={3} value={draft.lookFor} maxLength={L.text} onChange={(e) => set({ lookFor: e.target.value })} placeholder="Signals of a great fit, red flags" />
        <span className="field-count">
          {draft.lookFor.length.toLocaleString()} / {L.text.toLocaleString()}
        </span>
      </label>
      <fieldset className="field brief-list">
        <legend className="field-label">
          Must-cover questions or topics <span className="dim">(optional, up to {L.questions})</span>
        </legend>
        {draft.questions.map((q, i) => (
          <div className="brief-row" key={i}>
            <input
              aria-label={`Question ${i + 1}`}
              value={q}
              maxLength={L.question}
              onChange={(e) => set({ questions: draft.questions.map((x, j) => (j === i ? e.target.value : x)) })}
              placeholder="e.g. How would you shard a write-heavy table?"
            />
            <button type="button" className="icon-btn" aria-label={`Remove question ${i + 1}`} onClick={() => set({ questions: draft.questions.filter((_, j) => j !== i) })}>
              <Icon name="x" size={14} />
            </button>
          </div>
        ))}
        {draft.questions.length < L.questions && (
          <button type="button" className="btn small ghost brief-add" onClick={() => set({ questions: [...draft.questions, ""] })} data-testid="add-question">
            <Icon name="plus" size={14} /> Add question
          </button>
        )}
      </fieldset>
      <fieldset className="field brief-list">
        <legend className="field-label">
          Criteria and weights <span className="dim">(up to {L.criteria}; 1 = nice to have, 5 = essential)</span>
        </legend>
        {draft.criteria.map((c, i) => (
          <div className="brief-row criterion" key={i}>
            <input
              aria-label={`Criterion ${i + 1}`}
              value={c.name}
              maxLength={L.criterion}
              onChange={(e) => set({ criteria: draft.criteria.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
              placeholder="e.g. Distributed systems"
            />
            <div className="weight" role="radiogroup" aria-label={`Weight of ${c.name || `criterion ${i + 1}`}`}>
              {[1, 2, 3, 4, 5].map((w) => (
                <button
                  key={w}
                  type="button"
                  role="radio"
                  aria-checked={c.weight === w}
                  aria-label={`Weight ${w}`}
                  className={w <= c.weight ? "on" : ""}
                  onClick={() => set({ criteria: draft.criteria.map((x, j) => (j === i ? { ...x, weight: w } : x)) })}
                />
              ))}
              <span className="weight-n">{c.weight}</span>
            </div>
            <button type="button" className="icon-btn" aria-label={`Remove criterion ${i + 1}`} onClick={() => set({ criteria: draft.criteria.filter((_, j) => j !== i) })}>
              <Icon name="x" size={14} />
            </button>
          </div>
        ))}
        {duplicate && <p className="err small">“{duplicate}” is there twice.</p>}
        {draft.criteria.length < L.criteria && (
          <button type="button" className="btn small ghost brief-add" onClick={() => set({ criteria: [...draft.criteria, { name: "", weight: 3 }] })} data-testid="add-criterion">
            <Icon name="plus" size={14} /> Add criterion
          </button>
        )}
      </fieldset>
      {error && (
        <p className="err small" role="alert">
          {error}
        </p>
      )}
      <div className="brief-actions">
        {saved && !dirty && (
          <span className="dim small" role="status">
            <Icon name="check" size={14} /> Saved
          </span>
        )}
        <button type="button" className="btn ghost" disabled={!dirty || busy} onClick={() => setDraft(JSON.parse(savedJson) as Brief)}>
          Discard changes
        </button>
        <button type="submit" className="btn primary" disabled={!dirty || busy || !draft.role.trim() || !!duplicate} data-testid="save-brief">
          {busy && <span className="btn-spinner" aria-hidden="true" />} Save brief
        </button>
      </div>
    </form>
  );
}

// ── results ───────────────────────────────────────────────────────────────────

function ResultsTab({
  workspace,
  folder,
  items,
  reviews,
  report,
  onOpenMeeting,
  onEditBrief,
}: {
  workspace: FolderWorkspace;
  folder: FolderView;
  items: FolderMeeting[];
  reviews: Review[];
  report: Report | null;
  onOpenMeeting: (id: string, seq?: number) => void;
  onEditBrief: () => void;
}) {
  const memberNames = useMemberNames();
  const calls: LensCall[] = useMemo(() => items.map((item) => ({ item, candidate: item.candidate || null })), [items]);
  const inFolder = new Set(items.map((i) => i.meeting.id));
  const current = reviews.filter((r) => inFolder.has(r.meetingId));
  const stale = new Set(callsToRead(folder.brief, calls, current).map((c) => c.item.meeting.id));
  const lens = useLens({ workspace: { ...workspace, client: workspace.client ?? null }, folderId: folder.id, brief: folder.brief, calls, reviews: current, memberNames });
  return (
    <>
      <LensRunner
        lens={lens}
        ready={briefReady(folder.brief)}
        calls={items.length}
        toRead={stale.size}
        report={report}
        onEditBrief={onEditBrief}
      />
      <LensResults
        collection={folder.name}
        items={items}
        reviews={current}
        report={report}
        stale={stale}
        brief={folder.brief}
        running={lens.state.phase === "running"}
        onReview={(id) => void lens.run(true, id)}
        onOpenMeeting={onOpenMeeting}
      />
    </>
  );
}
