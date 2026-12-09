import { useEffect, useRef, useState } from "react";
import type { MeetingView } from "./sylenceApi";
import { inPopover, Popover } from "./Popover";
import { usePresence } from "./usePresence";
import { Icon } from "./ui";

/** The speech model a meeting's transcript came from, as the page names it. */
function speechModelOf(m: Pick<MeetingView, "revised" | "model">): string {
  return m.revised ? "whisper-large-v3-turbo, after the call" : m.model || "—";
}

/**
 * "Info" in the meeting's header: a popover with the speech model, language,
 * call link, meeting id and recorder, the link and the id each with a copy button.
 */
export function MeetingInfo({ meeting: m }: { meeting: MeetingView }) {
  const [open, setOpen] = useState(false);
  const presence = usePresence(open);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!button.current?.contains(e.target as Node) && !inPopover(e.target)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="btn info-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        data-testid="meeting-info"
      >
        <Icon name="info" size={15} /> Info
      </button>
      {presence.mounted && (
        <Popover anchor={button.current} closing={presence.closing} width={340} label="Meeting info" className="info-popover">
          <dl className="info-list">
            <dt>Speech model</dt>
            <dd>{speechModelOf(m)}</dd>
            <dt>Language</dt>
            <dd>{m.language || "Detected"}</dd>
            {m.url && (
              <>
                <dt>Call link</dt>
                <dd className="info-copyable">
                  <span className="mono wrap-anywhere">{m.url}</span>
                  <CopyButton value={m.url} label="Copy call link" />
                </dd>
              </>
            )}
            <dt>Meeting id</dt>
            <dd className="info-copyable">
              <span className="mono wrap-anywhere">{m.id}</span>
              <CopyButton value={m.id} label="Copy meeting id" />
            </dd>
            <dt>Recorder</dt>
            <dd className="mono wrap-anywhere">{m.recorder}</dd>
          </dl>
        </Popover>
      )}
    </>
  );
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const t = setTimeout(() => setCopied(null), 1_600);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      className="icon-btn info-copy"
      aria-label={copied ? "Copied" : copied === false ? "Copy failed" : label}
      title={copied ? "Copied" : copied === false ? "Your browser did not let the page copy" : label}
      onClick={() => {
        Promise.resolve()
          .then(() => navigator.clipboard.writeText(value))
          .then(
          () => setCopied(true),
          () => setCopied(false),
        );
      }}
    >
      <Icon name={copied ? "check" : "copy"} size={14} />
    </button>
  );
}
