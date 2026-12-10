import { useState } from "react";
import "./share-links.css";

export interface ShareControlsProps {
  /** Mints a link and returns its URL; ShareControls copies it. */
  mint: () => Promise<string>;
  /** Withdraws links; what it withdraws is the app's call, named by `revokeLabel`. */
  revoke: () => Promise<void>;
  copiedNote: string;
  revokeLabel: string;
  revokedNote: string;
  /** Keeps revoke off, e.g. until the caller's role is known. */
  revokeDisabled?: boolean;
  compact?: boolean;
}

type Outcome = { kind: "ok" | "error"; text: string } | null;

export function ShareControls({
  mint,
  revoke,
  copiedNote,
  revokeLabel,
  revokedNote,
  revokeDisabled = false,
  compact = false,
}: ShareControlsProps) {
  const [outcome, setOutcome] = useState<Outcome>(null);

  const run = async (work: () => Promise<string>) => {
    try {
      setOutcome({ kind: "ok", text: await work() });
    } catch (e) {
      setOutcome({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    }
  };

  const copy = () =>
    run(async () => {
      await navigator.clipboard.writeText(await mint());
      return copiedNote;
    });

  const withdraw = () =>
    run(async () => {
      await revoke();
      return revokedNote;
    });

  return (
    <div className="sl-row" onClick={(e) => e.stopPropagation()}>
      <button type="button" className="sl-button" aria-label="Copy share link" title="Copy share link" onClick={copy}>
        {compact ? "Link" : "Copy share link"}
      </button>
      <button
        type="button"
        className="sl-button sl-button--danger"
        aria-label={revokeLabel}
        title={revokeLabel}
        disabled={revokeDisabled}
        onClick={withdraw}
      >
        {revokeLabel}
      </button>
      {outcome && (
        <span
          className={outcome.kind === "error" ? "sl-note sl-note--bad" : "sl-note"}
          role={outcome.kind === "error" ? "alert" : "status"}
        >
          {outcome.text}
        </span>
      )}
    </div>
  );
}
