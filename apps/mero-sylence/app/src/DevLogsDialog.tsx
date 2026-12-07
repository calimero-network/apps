import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { MeetingView } from "./generated/client";
import { checkCall, devReport, type RecordingView } from "./lib/callCheck";
import { entries } from "./lib/devlog";
import { BASE } from "./route";
import { Icon } from "./ui";
import "./devlogs.css";

const MARK = { ok: "✓", warn: "!", fail: "✕" } as const;

const time = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
};

/**
 * "Get developer logs" on a call: whether it was saved correctly, and every request this
 * browser made for it (method, time, outcome), to copy or download for a developer. No
 * titles, names, transcripts or notes are in it.
 */
export function DevLogsDialog({
  open,
  meeting,
  loadedLines,
  recording,
  onClose,
}: {
  open: boolean;
  meeting: MeetingView;
  loadedLines: number;
  recording: RecordingView | null;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [copied, setCopied] = useState(false);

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
    if (!open) setCopied(false);
  }, [open]);

  const report = useMemo(() => {
    if (!open) return null;
    const log = entries();
    return devReport(meeting, checkCall(meeting, loadedLines, recording, log), BASE, log);
  }, [open, meeting, loadedLines, recording]);

  const json = report ? JSON.stringify(report, null, 2) : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* no clipboard: Download still works */
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `sylence-logs-${meeting.id.slice(0, 8)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <dialog
      ref={ref}
      className="dialog confirm-dialog devlogs-dialog"
      aria-labelledby="devlogs-title"
      onKeyDown={onKeyDown}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      data-testid="devlogs"
    >
      {report && (
        <div className="dialog-body">
          <div className="confirm-head">
            <h2 id="devlogs-title">Developer logs</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
              <Icon name="x" />
            </button>
          </div>
          <p className="dim small">
            Whether this call was saved correctly, and every request this browser made for it. Share it with a developer
            when something went wrong. It holds no titles, names, transcripts or notes.
          </p>

          <h3 className="devlogs-sub">Saved correctly?</h3>
          <ul className="devlogs-checks" aria-label="Checks">
            {report.checks.map((c) => (
              <li key={c.id} className={c.status} data-testid={`check-${c.id}`}>
                <span className="devlogs-mark" aria-label={c.status}>
                  {MARK[c.status]}
                </span>
                <span>
                  <b>{c.label}</b> <span className="dim">{c.note}</span>
                </span>
              </li>
            ))}
          </ul>

          <h3 className="devlogs-sub">
            Requests <span className="dim">({report.log.length})</span>
          </h3>
          {report.log.length === 0 ? (
            <p className="dim small">Nothing was asked for this call in this browser yet.</p>
          ) : (
            <ol className="devlogs-log" aria-label="Requests for this call">
              {report.log.slice(-200).map((e, i) => (
                <li key={`${e.at}-${i}`} className={e.ok ? "" : "failed"}>
                  <span className="devlogs-time">{time(e.at)}</span>
                  <span className="devlogs-kind">{e.kind}</span>
                  <span className="devlogs-name">{e.name}</span>
                  <span className="devlogs-ms">{e.ms === undefined ? "" : `${e.ms} ms`}</span>
                  <span className="devlogs-out">
                    {e.ok ? "ok" : [e.status, e.code, e.error].filter(Boolean).join(" · ")}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {report.otherFailures.length > 0 && (
            <p className="dim small">
              Also included: the last {report.otherFailures.length} failed requests elsewhere on this page.
            </p>
          )}

          <div className="confirm-actions">
            <button type="button" className="btn ghost" onClick={() => void copy()} data-testid="devlogs-copy">
              <Icon name={copied ? "check" : "copy"} /> {copied ? "Copied" : "Copy logs"}
            </button>
            <button type="button" className="btn primary" onClick={download} data-testid="devlogs-download">
              <Icon name="download" /> Download .json
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
