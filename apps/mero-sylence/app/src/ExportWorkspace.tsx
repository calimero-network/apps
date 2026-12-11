import { useEffect, useRef, useState } from "react";
import { BILLING_ENABLED, CREDITS_HASH, isPremium } from "./lib/billing";
import {
  archiveName,
  canPickFile,
  downloadSink,
  exportWorkspace,
  isCancel,
  pickFileSink,
  recorderNameOf,
  type ArchiveSink,
  type ExportProgress,
  type ExportResult,
  type ExportSource,
} from "./lib/exportWorkspace";
import { saveFile } from "./lib/saveFile";
import { formatBytes } from "./lib/upload";
import { recordingBlob } from "./useRecording";
import type { WorkspaceBlobs } from "./useWorkspace";
import { Icon } from "./ui";
import "./export.css";

type Run =
  | { status: "idle" }
  | { status: "running"; progress: ExportProgress }
  | { status: "done"; result: ExportResult }
  | { status: "failed"; message: string };

const START: ExportProgress = { done: 0, total: 0, bytes: 0, current: null, part: 1, parts: 1 };

/** Where the archive goes: a file the person picks (streamed), else downloads split under 2 GB. */
export interface ExportTarget {
  pick: (name: string) => Promise<{ sink: ArchiveSink; split: boolean } | null>;
}

const browserTarget: ExportTarget = {
  pick: async (name) => {
    if (canPickFile()) {
      const sink = await pickFileSink(name);
      return sink ? { sink, split: false } : null;
    }
    return { sink: downloadSink(saveFile), split: true };
  },
};

/**
 * "Export workspace", on the Profile page: every meeting, transcript, recording, summary,
 * action item and collection as a .zip that opens offline. Premium ({@link isPremium}):
 * without it, a lock and a short upsell. While it runs, a dialog with the meetings done,
 * the bytes written and Cancel.
 */
export function ExportWorkspace({
  client,
  blobs,
  workspaceName,
  me,
  nameOf,
  premium = isPremium,
  target = browserTarget,
}: {
  /** `null` until the workspace is connected. */
  client: ExportSource | null;
  blobs: WorkspaceBlobs;
  workspaceName: string;
  me: string;
  nameOf: (account: string) => string | null;
  premium?: () => Promise<boolean>;
  target?: ExportTarget;
}) {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [run, setRun] = useState<Run>({ status: "idle" });
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    void premium().then((ok) => live && setAllowed(ok));
    return () => {
      live = false;
    };
  }, [premium]);

  // Leaving the page stops an export in progress.
  useEffect(() => () => abort.current?.abort(), []);

  const start = async () => {
    if (!client || run.status === "running") return;
    // Asked first: the file picker needs the click that started it.
    let where: Awaited<ReturnType<ExportTarget["pick"]>>;
    try {
      where = await target.pick(archiveName(workspaceName, new Date()));
    } catch (e) {
      setRun({ status: "failed", message: e instanceof Error ? e.message : String(e) });
      return;
    }
    if (!where) return;
    const ctl = new AbortController();
    abort.current = ctl;
    setRun({ status: "running", progress: START });
    try {
      const result = await exportWorkspace(
        {
          client,
          audio: (m) => recordingBlob(blobs, m.id, m.audio!),
          workspaceName,
          recorderName: (recorder) => recorderNameOf(recorder, me, nameOf),
          signal: ctl.signal,
          onProgress: (progress) => {
            if (!ctl.signal.aborted) setRun({ status: "running", progress });
          },
        },
        where.sink,
        where.split,
      );
      setRun({ status: "done", result });
    } catch (e) {
      setRun(isCancel(e) || ctl.signal.aborted ? { status: "idle" } : { status: "failed", message: e instanceof Error ? e.message : String(e) });
    } finally {
      if (abort.current === ctl) abort.current = null;
    }
  };

  const cancel = () => abort.current?.abort();
  const close = () => setRun({ status: "idle" });

  return (
    <section className="card export-card" data-testid="export-workspace" aria-labelledby="export-title">
      <div className="export-head">
        <span className="export-icon" aria-hidden="true">
          <Icon name={allowed === false ? "lock" : "download"} size={16} />
        </span>
        <div>
          <h2 id="export-title">Export workspace</h2>
          <p className="dim small">
            Every meeting with its transcript, recording, summary, action items, people and collections, in a .zip that opens offline in any browser. Read-only.
          </p>
        </div>
      </div>
      {allowed === null ? (
        <p className="dim small">Checking your plan…</p>
      ) : allowed ? (
        <div className="row">
          <button type="button" className="btn primary" disabled={!client || run.status === "running"} onClick={() => void start()} data-testid="export-start">
            <Icon name="download" /> Export workspace
          </button>
        </div>
      ) : (
        <div className="export-upsell" data-testid="export-locked">
          <p>
            <strong>Part of the Cloud plan.</strong>{" "}
            <span className="dim">Take your whole workspace with you, and keep a copy that works without Sylence.</span>
          </p>
          {BILLING_ENABLED ? (
            <a className="btn small" href={CREDITS_HASH}>
              <Icon name="sparkle" size={12} /> See plans
            </a>
          ) : (
            <span className="soon-tag">Coming soon</span>
          )}
        </div>
      )}
      <ExportDialog run={run} workspaceName={workspaceName} onCancel={cancel} onClose={close} />
    </section>
  );
}

/** The export's progress, and how it ended. Closes on Esc only when it isn't running. */
export function ExportDialog({
  run,
  workspaceName,
  onCancel,
  onClose,
}: {
  run: Run;
  workspaceName: string;
  onCancel: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const open = run.status !== "idle";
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

  const title = workspaceName || "this workspace";
  return (
    <dialog
      ref={ref}
      className="dialog confirm-dialog export-dialog"
      aria-labelledby="export-dialog-title"
      data-testid="export-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (run.status !== "running") onClose();
      }}
    >
      {open && (
        <div className="dialog-body">
          <div className="confirm-head">
            <span className="confirm-icon" aria-hidden="true">
              <Icon name={run.status === "done" ? "check" : run.status === "failed" ? "alert" : "download"} size={18} />
            </span>
          </div>
          {run.status === "running" && <Running progress={run.progress} title={title} onCancel={onCancel} />}
          {run.status === "done" && (
            <>
              <h2 id="export-dialog-title">Exported {title}</h2>
              <p className="dim" role="status">
                {run.result.meetings === 1 ? "1 meeting" : `${run.result.meetings} meetings`}, {formatBytes(run.result.bytes)}
                {run.result.parts.length > 1 ? `, in ${run.result.parts.length} archives` : ""}. Unzip it and open index.html.
              </p>
              {run.result.missingAudio.length > 0 && (
                <p className="small export-missing" data-testid="export-missing">
                  <Icon name="info" size={14} />{" "}
                  {run.result.missingAudio.length === 1
                    ? `The recording of “${run.result.missingAudio[0]}” could not be read and was left out.`
                    : `${run.result.missingAudio.length} recordings could not be read and were left out.`}
                </p>
              )}
              <div className="confirm-actions">
                <button type="button" className="btn primary" onClick={onClose} autoFocus>
                  Done
                </button>
              </div>
            </>
          )}
          {run.status === "failed" && (
            <>
              <h2 id="export-dialog-title">The export stopped</h2>
              <p className="err small" role="alert">
                {run.message}
              </p>
              <div className="confirm-actions">
                <button type="button" className="btn" onClick={onClose} autoFocus>
                  Close
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </dialog>
  );
}

function Running({ progress, title, onCancel }: { progress: ExportProgress; title: string; onCancel: () => void }) {
  const { done, total, bytes, current, part, parts } = progress;
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <>
      <h2 id="export-dialog-title">Exporting {title}</h2>
      <div className="export-progress" aria-live="polite">
        <div
          className="export-bar"
          role="progressbar"
          aria-label="Meetings exported"
          aria-valuemin={0}
          aria-valuemax={total || 1}
          aria-valuenow={done}
        >
          <span style={{ width: `${pct}%` }} />
        </div>
        <div className="export-stats">
          <span data-testid="export-count">{total ? `${done} of ${total} meetings` : "Reading the workspace…"}</span>
          <span className="mono dim" data-testid="export-bytes">
            {formatBytes(bytes)} written
          </span>
        </div>
        <p className="dim small export-current">
          {current ? `Reading “${current}”` : total && done === total ? "Finishing the archive…" : " "}
          {parts > 1 ? ` · archive ${part} of ${parts}` : ""}
        </p>
      </div>
      <p className="dim small">Keep this tab open until it finishes.</p>
      <div className="confirm-actions">
        <button type="button" className="btn ghost" onClick={onCancel} data-testid="export-cancel">
          Cancel
        </button>
      </div>
    </>
  );
}
