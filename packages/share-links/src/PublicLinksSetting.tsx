import { useState } from "react";
import type { PublicLinksState } from "./usePublicLinks";
import "./share-links.css";

export interface PublicLinksSettingProps {
  state: PublicLinksState;
  /** Starts the change (the app sends the person to the node's consent page). */
  onChange: (on: boolean) => void | Promise<void>;
  /** What the links are shared out of, in the hint: "workspace" unless the app says otherwise. */
  place?: string;
  /** The app's own small-label class, so the title reads like its neighbours. */
  titleClassName?: string;
}

/** The "Public links" row of a settings screen: the switch's state and, for who may, the button. */
export function PublicLinksSetting({ state, onChange, place = "workspace", titleClassName = "sl-setting-title" }: PublicLinksSettingProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async () => {
    setBusy(true);
    setError(null);
    try {
      await onChange(!state.on);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const status =
    state.status === "loading" ? "Checking..." : state.status === "error" ? "Could not check this. Try again later." : state.on ? "On" : "Off";
  const badge = state.status === "ok" ? (state.on ? "sl-badge sl-badge--on" : "sl-badge") : "sl-note";

  return (
    <div className="sl-setting">
      <span className={titleClassName}>Public links</span>
      <span className={badge}>{status}</span>
      <p className="sl-setting-hint">Let people outside this {place} open links you share.</p>
      {state.status === "ok" &&
        (state.canChange ? (
          <button type="button" className="sl-action" disabled={busy} onClick={change}>
            {state.on ? "Turn off" : "Turn on"}
          </button>
        ) : (
          <p className="sl-setting-hint">Only the workspace owner or an admin can change this.</p>
        ))}
      {error && (
        <span className="sl-note sl-note--bad" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
