import { useEffect, useState } from "react";
import { Icon } from "./ui";

/**
 * An error that stays on screen until it is dismissed: what failed, the
 * node's message, and a button to copy it. A later reload of the page's data
 * does not clear it.
 */
export function ErrorToast({ title, message, onDismiss }: { title: string; message: string | null; onDismiss: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [message]);
  if (!message) return null;
  const copy = () => {
    void navigator.clipboard
      ?.writeText(`${title}\n${message}`)
      .then(() => setCopied(true))
      .catch(() => undefined);
  };
  return (
    <div className="error-toast" role="alert" data-testid="error-toast">
      <span className="error-toast-icon">
        <Icon name="alert" size={18} />
      </span>
      <div className="error-toast-body">
        <strong>{title}</strong>
        <pre className="error-toast-message">{message}</pre>
      </div>
      <div className="error-toast-actions">
        <button type="button" className="btn ghost small" onClick={copy}>
          <Icon name={copied ? "check" : "copy"} size={14} />
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className="icon-btn" aria-label="Dismiss" onClick={onDismiss}>
          <Icon name="x" size={14} />
        </button>
      </div>
    </div>
  );
}
