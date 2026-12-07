import { useEffect, useState } from "react";
import type { CalimeroClient } from "@calimero-network/mero-js";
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
 *
 * A workspace with apps of its own (its Cloud AI endpoint, created with it) is
 * one unit: its update is an `upgradeUnit`, which moves them together, and it
 * runs the newest only once each of them is in the range its release asks for.
 */
export function WorkspaceUpdate({ appId, compact = false }: { appId: string; compact?: boolean }) {
  const signedIn = useMaybeSignedIn();
  const client = signedIn?.client ?? null;
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  // An app of the workspace's own outside its release's range, with no newer Sylence offered.
  const [behind, setBehind] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!client) return;
    let live = true;
    setUpdate(null);
    setBehind(false);
    setFailed(false);
    readUnitUpdate(client, appId).then(
      (u) => {
        if (!live) return;
        setBehind(u.behind);
        setUpdate(u.update);
      },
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
  // What the update moves to: the offered release, or, for a unit left behind, the one it runs.
  const target = next ?? (behind ? running : undefined);
  const go = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await startUpgrade(client, appId, target, upgradeReturnTo(window.location.href), {
        ...(running ? { from: running } : {}),
        unit: update.unit,
      });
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
        ) : behind ? (
          <>This workspace runs Sylence{running ? <> {running}</> : null}, but its Cloud AI endpoint has not been updated with it yet.</>
        ) : (
          <>This workspace runs the newest Sylence{running ? <> ({running})</> : null}.</>
        )}
      </p>
      {target && update.mayApprove && (
        <>
          <p className="dim ws-update-sub">
            Your node opens its approval page, and you confirm with your passkey.
            {update.unit ? " Sylence and its Cloud AI endpoint update together." : null} Meetings and notes stay as they are; only the code changes.
          </p>
          <button type="button" className="btn primary small" onClick={() => void go()} disabled={busy} data-testid="workspace-update-go">
            <Icon name="up" size={14} /> {busy ? "Opening…" : "Update workspace"}
          </button>
        </>
      )}
      {target && !update.mayApprove && <p className="dim ws-update-sub">{approversCopy(update.approvers)}</p>}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The workspace's update, and whether an app of its own is left outside the
 * range its release asks for (`GET /apps/{app}/links`) while no newer Sylence
 * is offered: a unit an `upgrade` moved alone.
 */
async function readUnitUpdate(client: CalimeroClient, appId: string): Promise<{ update: AppUpdate; behind: boolean }> {
  const update = await readAppUpdate(client, appId);
  if (!update.unit || update.available || !update.running) return { update, behind: false };
  const { links } = await client.apps.links({ app: appId });
  return { update, behind: links.some((l) => l.mode === "create" && l.inRange === false) };
}
