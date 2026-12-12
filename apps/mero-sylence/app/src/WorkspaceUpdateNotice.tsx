import { useEffect, useState } from "react";
import type { CalimeroClient } from "@calimero-network/mero-js";
import { describeUpdateRefusal, finishUpgrade, readAppUpdate, startUpgrade, upgradeReturnTo, type AppUpdate } from "@calimero-apps/passkey";

/**
 * One quiet line for whoever may approve it, when a newer Sylence is published for this
 * workspace: "A newer version of this workspace is available · Update". The page reaches
 * everyone at once, but a workspace keeps its code until it is updated, and features
 * that need the new code wait until then. Update opens the node's approval page
 * (`startUpgrade`); coming back from it, its parameters leave the address bar.
 * Nothing shows while reading, when there is no update, or when a read fails.
 */
export function WorkspaceUpdateNotice({
  client,
  appId,
  href = () => window.location.href,
  replaceUrl = (url: string) => window.history.replaceState(window.history.state, "", url),
  navigate,
}: {
  client: CalimeroClient;
  appId: string;
  href?: () => string;
  replaceUrl?: (url: string) => void;
  navigate?: (url: string) => void;
}) {
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setUpdate(null);
    void (async () => {
      try {
        // Back from the approval page: the node ran the upgrade if it was approved.
        const back = await finishUpgrade(client, href()).catch(() => null);
        if (back && live) replaceUrl(back.href);
        const u = await readAppUpdate(client, appId);
        if (live) setUpdate(u);
      } catch {
        /* nothing to say */
      }
    })();
    return () => {
      live = false;
    };
    // `href`, `replaceUrl`: read once per workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, appId]);

  if (!update?.available || !update.mayApprove) return null;
  const next = update.available.version;

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await startUpgrade(client, appId, next, upgradeReturnTo(href()), {
        ...(update.running ? { from: update.running.version } : {}),
        unit: update.unit,
        ...(navigate ? { navigate } : {}),
      });
    } catch (e) {
      setError(describeUpdateRefusal(e, update.approvers));
      setBusy(false);
    }
  };

  return (
    <p className="dim small ws-update-notice" data-testid="workspace-update">
      A newer version of this workspace is available ·{" "}
      <button type="button" className="link" onClick={() => void go()} disabled={busy} data-testid="workspace-update-go">
        {busy ? "Opening…" : "Update"}
      </button>
      {error && (
        <span className="err" role="alert">
          {" "}
          {error}
        </span>
      )}
    </p>
  );
}
