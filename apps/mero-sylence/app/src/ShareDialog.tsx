import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ExcerptCard } from "./SharedExcerpt";
import {
  buildExcerpt,
  DEFAULT_INCLUDE,
  encodeExcerpt,
  ExcerptError,
  excerptText,
  MAX_LINES,
  shareUrl,
  type ShareInclude,
  type SourceLine,
} from "./lib/share";
import { BASE } from "./route";
import { Icon } from "./ui";
import "./polish.css";
import "./share.css";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const TOGGLES: { key: keyof ShareInclude; label: string }[] = [
  { key: "names", label: "Speaker names" },
  { key: "title", label: "Meeting title and date" },
  { key: "timestamps", label: "Timestamps" },
  { key: "platform", label: "Call platform" },
];

/**
 * "Share N lines": a preview of exactly what the link shows, switches for what
 * goes in it, then a public link to copy. The link carries the lines in its
 * fragment, so nothing is stored on a server; ids, account keys, call links
 * and audio are never part of it. Esc, ✕, Close or a click outside close;
 * focus stays inside and goes back where it was.
 */
export function ShareDialog({
  open,
  meeting,
  lines,
  nameOf,
  colorOf,
  onClose,
  origin = window.location.origin,
  base = BASE,
}: {
  open: boolean;
  meeting: { title: string; startedAt: string | number; platform: string };
  /** The selected lines, in call order. */
  lines: readonly SourceLine[];
  nameOf: (label: string) => string;
  colorOf: (label: string) => number;
  onClose: () => void;
  origin?: string;
  base?: string;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const pressedOutside = useRef(false);
  const returnTo = useRef<HTMLElement | null>(null);
  const [include, setInclude] = useState<ShareInclude>(DEFAULT_INCLUDE);
  const [encoded, setEncoded] = useState<{ payload: string } | { error: string } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState<"link" | "text" | null>(null);
  const linkInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (typeof el.showModal === "function") el.showModal();
      else el.setAttribute("open", "");
      el.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    } else if (!open && el.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
      returnTo.current?.focus();
      returnTo.current = null;
    }
  }, [open]);

  // A fresh dialog starts from the defaults.
  useEffect(() => {
    if (!open) return;
    setInclude(DEFAULT_INCLUDE);
    setLink(null);
    setCopied(null);
  }, [open]);

  const tooMany = lines.length > MAX_LINES;
  // By value: a re-read of the meeting (a live call) keeps the link already made.
  const { title, startedAt, platform } = meeting;
  const excerpt = useMemo(
    () =>
      tooMany || !lines.length
        ? null
        : buildExcerpt({ meeting: { title, startedAt, platform }, lines, nameOf, colorOf, include }),
    [title, startedAt, platform, lines, nameOf, colorOf, include, tooMany],
  );

  // Encoded as the switches change, so the dialog can say whether the link fits.
  useEffect(() => {
    if (!open || !excerpt) return;
    let live = true;
    setEncoded(null);
    setLink(null);
    encodeExcerpt(excerpt)
      .then((payload) => live && setEncoded({ payload }))
      .catch((e: unknown) => live && setEncoded({ error: e instanceof ExcerptError ? e.message : "The link could not be made." }));
    return () => {
      live = false;
    };
  }, [open, excerpt]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 1_600);
    return () => clearTimeout(t);
  }, [copied]);

  useEffect(() => {
    if (!link) return;
    linkInput.current?.focus();
    linkInput.current?.select();
  }, [link]);

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const copy = async (what: "link" | "text", value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
    } catch {
      // No clipboard (an insecure origin, a refused permission): leave the link selected to copy by hand.
      if (what === "link") linkInput.current?.select();
    }
  };

  const payload = encoded && "payload" in encoded ? encoded.payload : null;
  const error = tooMany
    ? `A link holds at most ${MAX_LINES} lines; ${lines.length.toLocaleString()} are selected. Select fewer lines.`
    : encoded && "error" in encoded
      ? encoded.error
      : null;
  const n = lines.length;

  return (
    <dialog
      ref={ref}
      className="dialog confirm-dialog share-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-title"
      aria-describedby="share-desc"
      data-testid="share-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (pressedOutside.current && e.target === e.currentTarget) onClose();
        pressedOutside.current = false;
      }}
    >
      {open && (
        <div className="dialog-body">
          <div className="confirm-head">
            <span className="share-icon" aria-hidden="true">
              <Icon name="link" size={18} />
            </span>
            <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
              <Icon name="x" />
            </button>
          </div>
          <h2 id="share-title">
            Share {n.toLocaleString()} {n === 1 ? "line" : "lines"}
          </h2>
          <p id="share-desc" className="share-lede">
            Anyone with the link can read these lines, no account needed. The lines travel inside the link itself: nothing is
            stored on a server. Ids, call links and audio are never included.
          </p>
          <fieldset className="share-include">
            <legend>Include</legend>
            {TOGGLES.map((t) => (
              <label key={t.key} className="share-toggle">
                <input
                  type="checkbox"
                  data-autofocus={t.key === "names" ? "" : undefined}
                  checked={include[t.key]}
                  onChange={(e) => setInclude((inc) => ({ ...inc, [t.key]: e.target.checked }))}
                />
                {t.label}
              </label>
            ))}
          </fieldset>
          {excerpt && (
            <div className="share-preview" aria-label="Preview of the shared page" role="region" tabIndex={0}>
              <ExcerptCard excerpt={excerpt} headingLevel={2} />
            </div>
          )}
          {error ? (
            <p className="share-status too-long" role="alert" data-testid="share-too-long">
              {error}
            </p>
          ) : link ? (
            <div className="share-link">
              <input ref={linkInput} readOnly aria-label="Public link" value={link} onFocus={(e) => e.currentTarget.select()} data-testid="share-link" />
              <button type="button" className="btn primary" onClick={() => void copy("link", link)}>
                <Icon name={copied === "link" ? "check" : "copy"} size={14} /> {copied === "link" ? "Copied" : "Copy link"}
              </button>
            </div>
          ) : null}
          <p className="visually-hidden-text" role="status">
            {copied === "link" ? "Link copied" : copied === "text" ? "Text copied" : link ? "Link created" : ""}
          </p>
          <div className="confirm-actions">
            {excerpt && (
              <button type="button" className="btn ghost" onClick={() => void copy("text", excerptText(excerpt))}>
                <Icon name={copied === "text" ? "check" : "form"} size={14} /> {copied === "text" ? "Copied" : "Copy as text"}
              </button>
            )}
            <span className="spacer" />
            <button type="button" className="btn ghost" onClick={onClose}>
              {link ? "Done" : "Cancel"}
            </button>
            {!link && (
              <button
                type="button"
                className="btn primary"
                disabled={!payload || !!error}
                onClick={() => payload && setLink(shareUrl(payload, origin, base))}
              >
                <Icon name="link" size={14} /> {payload || error ? "Create link" : "Preparing…"}
              </button>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
