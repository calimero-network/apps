import { useEffect, useState } from "react";
import { approversCopy, describeUpdateRefusal, readAppUpdate, startUpgrade, upgradeReturnTo, type AppUpdate } from "@calimero-apps/passkey";
import { useMaybeSignedIn } from "./sessionContext";
import { Icon } from "./ui";

/**
 * The Sylence release this workspace runs, and "Update workspace" when a newer
 * one is published. The page and the workspace's code are separate: a new
 * release of the page reaches everyone at once, but each workspace keeps its
 * own code until an owner or admin approves the update on the node's consent
 * page. Until then, features that need new code (sharing lines) answer
 * `UnknownMethod`.
 */
export function WorkspaceUpdate({ appId, compact = false }: { appId: string; compact?: boolean }) {
  const signedIn = useMaybeSignedIn();
  const client = signedIn?.client ?? null;
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!client) return;
    let live = true;
    setUpdate(null);
    setFailed(false);
    readAppUpdate(client, appId).then(
      (u) => live && setUpdate(u),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [client, appId]);

  if (!client) return null;
  if (failed) {
    return compact ? null : <p className="dim">Could not read which release this workspace runs.</p>;
  }
  if (!update) return compact ? null : <p className="dim">Checking for updates…</p>;

  const running = update.running?.version;
  const next = update.available?.version;
  const go = async () => {
    if (!next) return;
    setBusy(true);
    setError(null);
    try {
      await startUpgrade(client, appId, next, upgradeReturnTo(window.location.href), running ? { from: running } : {});
    } catch (e) {
      setError(describeUpdateRefusal(e, update.approvers));
      setBusy(false);
    }
  };

  return (
    <div className={compact ? "ws-update compact" : "ws-update"} data-testid="workspace-update">
      <p className="ws-update-line">
        {next ? (
          <>
            <b>Sylence {next}</b> is available for this workspace{running ? <> (it runs {running})</> : null}.
          </>
        ) : (
          <>This workspace runs the newest Sylence{running ? <> ({running})</> : null}.</>
        )}
      </p>
      {next && update.mayApprove && (
        <>
          <p className="dim ws-update-sub">Your node opens its approval page, and you confirm with your passkey. Meetings and notes stay as they are; only the code changes.</p>
          <button type="button" className="btn primary small" onClick={() => void go()} disabled={busy} data-testid="workspace-update-go">
            <Icon name="up" size={14} /> {busy ? "Opening…" : "Update workspace"}
          </button>
        </>
      )}
      {next && !update.mayApprove && <p className="dim ws-update-sub">{approversCopy(update.approvers)}</p>}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
