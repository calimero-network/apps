import { KEYS, type RecorderStatus, type Unsaved } from "../../lib/messages";
import { NOTES_MODELS } from "../../lib/notes";
import { AlertIcon, CheckIcon, ExternalIcon } from "../icons";
import { useStored } from "../hooks";
import { ask } from "../rpc";
import { UnsavedCalls } from "./Unsaved";

export function Saved({ status }: { status: RecorderStatus }) {
  const unsaved = useStored<Record<string, Unsaved>>("local", KEYS.unsaved);
  const left = status.meeting ? unsaved?.[status.meeting.id] : undefined;
  const open = () => {
    if (status.link) void chrome.tabs.create({ url: status.link });
  };
  return (
    <main className="body">
      <div className="hero" style={{ padding: "32px 8px 8px" }}>
        <span className="tile lg">{left ? <AlertIcon size={22} /> : <CheckIcon size={22} />}</span>
        <div>
          <h1 className="title">{!left ? "Meeting saved" : left.retryAt === 0 ? "Saving…" : "Not saved yet"}</h1>
          <p className="subtitle">{status.meeting?.title}</p>
        </div>
      </div>
      {((status.actions !== undefined && status.actions > 0) || status.wroteSummary) && (
        <div className="banner">
          <CheckIcon size={14} />
          <span className="grow">
            {savedNote(status.actions ?? 0, !!status.wroteSummary)}
          </span>
        </div>
      )}
      {status.audio && (
        <p className="by-line" data-testid="audio-kept">
          {status.audio.kept ? "Recording saved with the meeting: play it back on its page." : status.audio.why}
        </p>
      )}
      {status.improved && (
        <p className="by-line" data-testid="improved">
          {status.improved.done
            ? "Transcript improved after the call with Whisper large-v3 turbo."
            : `The live transcript was kept. ${status.improved.why}`}
        </p>
      )}
      {status.notesBy && (
        <p className="by-line" data-testid="notes-by">
          {status.notesBy.kind === "model"
            ? `Written by ${NOTES_MODELS[status.notesBy.model].name} on this laptop.`
            : status.notesBy.kind === "cloud"
              ? "Cloud AI is writing the summary and action items. They appear on the meeting page as they arrive."
              : (status.actions ?? 0) > 0
              ? `Found from phrases said in the call.${status.notesBy.why ? ` ${status.notesBy.why}` : ""}`
              : `No action items found. Sylence looks for phrases like “I’ll…”, “can you…” or “we need to…”.${status.notesBy.why ? ` ${status.notesBy.why}` : " Smart notes (Settings → Experimental) finds more."}`}
        </p>
      )}
      {status.error && (
        <div className="banner bad">
          <AlertIcon size={14} />
          <span className="grow">{status.error}</span>
        </div>
      )}
      {status.uploadError && <div className="banner">{status.uploadError}</div>}
      <UnsavedCalls />
      <div className="stack" style={{ marginTop: "auto" }}>
        <button className="btn primary block lg" onClick={open} disabled={!status.link}>
          Open in Sylence <ExternalIcon size={14} />
        </button>
        <button className="btn ghost block lg" onClick={() => void ask({ type: "dismiss" })}>
          Done
        </button>
      </div>
    </main>
  );
}

export function savedNote(actions: number, summary: boolean): string {
  const items = actions === 1 ? "1 action item" : `${actions} action items`;
  if (summary && actions > 0) return `A summary and ${items} added from the transcript.`;
  if (summary) return "A summary added from the transcript.";
  return `${items.charAt(0).toUpperCase()}${items.slice(1)} added from the transcript.`;
}
