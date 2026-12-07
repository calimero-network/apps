import { useEffect, useRef, type KeyboardEvent } from "react";
import { formatMb, type ModelToDownload } from "./lib/modelDownloads";
import { Icon } from "./ui";
import "./polish.css";
import "./modelDownload.css";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * "Download a model to this browser?": asked before the page downloads model
 * weights from Hugging Face. Lists each model with its size and its page at the
 * pinned commit. Esc, ✕, Cancel or a click outside cancel; focus stays in the
 * dialog and goes back where it was when it closes.
 */
export function ModelDownloadDialog({
  open,
  models,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  models: readonly ModelToDownload[];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const pressedOutside = useRef(false);
  const returnTo = useRef<HTMLElement | null>(null);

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

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key !== "Tab") return;
    // The browser keeps focus in a modal dialog; this also covers one opened without showModal.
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

  const total = models.reduce((sum, m) => sum + m.sizeMb, 0);
  const one = models.length === 1;

  return (
    <dialog
      ref={ref}
      className="dialog confirm-dialog model-dl-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="model-dl-title"
      aria-describedby="model-dl-desc"
      data-testid="model-download-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (pressedOutside.current && e.target === e.currentTarget) onCancel();
        pressedOutside.current = false;
      }}
    >
      {open && (
        <div className="dialog-body">
          <div className="confirm-head">
            <span className="model-dl-icon" aria-hidden="true">
              <Icon name="download" size={18} />
            </span>
            <button type="button" className="icon-btn" aria-label="Close" onClick={onCancel}>
              <Icon name="x" />
            </button>
          </div>
          <h2 id="model-dl-title">Download a model to this browser?</h2>
          <ul className="model-dl-list" aria-label={one ? "Model to download" : "Models to download"}>
            {models.map((m) => (
              <li key={m.repo} className="model-dl-item" data-testid="model-download-item">
                <span className="model-dl-text">
                  <span className="model-dl-name">{m.name}</span>
                  <a className="model-dl-link" href={m.href} target="_blank" rel="noopener noreferrer">
                    {m.repo}
                    <Icon name="link" size={12} />
                    <span className="visually-hidden-text"> (opens in a new tab)</span>
                  </a>
                </span>
                <span className="model-dl-size">{formatMb(m.sizeMb)}</span>
              </li>
            ))}
            {!one && total > 0 && (
              <li className="model-dl-item model-dl-total" aria-label={`In all ${formatMb(total)}`}>
                <span className="model-dl-name">In all</span>
                <span className="model-dl-size">{formatMb(total)}</span>
              </li>
            )}
          </ul>
          <p id="model-dl-desc" className="empty">
            {one ? "It downloads" : "They download"} once from Hugging Face and {one ? "stays" : "stay"} in this browser; remove {one ? "it" : "them"} any time
            under Profile → AI models on this device. The transcript never leaves this laptop.
          </p>
          <div className="confirm-actions">
            <button type="button" className="btn ghost" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="btn primary" onClick={onConfirm} data-autofocus>
              Download and continue
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
