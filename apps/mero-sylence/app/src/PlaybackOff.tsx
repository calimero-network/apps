import { useState } from "react";
import { passkeyConfirm, type CalimeroClient, type PasskeyProvider } from "@calimero-network/mero-js";
import { refusedOnFrontend } from "@calimero-apps/connect";

import { useMaybeSignedIn } from "./sessionContext";
import { Icon } from "./ui";

/** Turns the workspace's bytes egress on (its owner, with a passkey): what lets its recordings play on this page. */
export async function turnOnPlayback(
  client: Pick<CalimeroClient, "apps">,
  appId: string,
  passkey: () => PasskeyProvider,
): Promise<void> {
  const apps = client.apps as unknown as {
    bytesEgressSet(args: { app: string; on: boolean }, options: { confirm: unknown }): Promise<unknown>;
  };
  await apps.bytesEgressSet({ app: appId, on: true }, { confirm: passkeyConfirm(passkey()) });
}

/**
 * Where the player stands when the node would not stream the recording to this
 * page: on Sylence's own page (as Calimero Cloud serves it) a recording leaves the
 * workspace's nodes only while the workspace's bytes egress is on. Its owner
 * turns it on here; anyone else is told who can.
 */
export function PlaybackOff({
  appId,
  isOwner,
  onTurnedOn,
  turnOn = turnOnPlayback,
}: {
  appId: string;
  isOwner: boolean;
  onTurnedOn: () => void;
  turnOn?: typeof turnOnPlayback;
}) {
  const signedIn = useMaybeSignedIn();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    if (!signedIn) return;
    setBusy(true);
    setError(null);
    try {
      await turnOn(signedIn.client, appId, signedIn.passkey);
      onTurnedOn();
    } catch (e) {
      setError(
        refusedOnFrontend(e)
          ? `This page can't turn it on yet. Turn it on outside Sylence with: meroctl app egress ${appId} on`
          : e instanceof Error
            ? e.message
            : String(e),
      );
    } finally {
      setBusy(false);
      signedIn.after();
    }
  };
  return (
    <div className="playback-off" role="status" data-testid="playback-off">
      <Icon name="info" size={16} />
      <div className="playback-off-text">
        <p className="playback-off-title">Playback is off in this workspace</p>
        <p className="dim small">
          The recording is saved, and the transcript is all here. Playing it here sends the audio out of the workspace's
          nodes to this page, which its owner allows once for the workspace.
          {isOwner ? " You confirm it with your passkey." : " Ask the workspace's owner to turn playback on."}
        </p>
        {error && (
          <p className="small err" role="alert">
            {error}
          </p>
        )}
      </div>
      {isOwner && signedIn && (
        <button type="button" className="btn small primary" onClick={() => void start()} disabled={busy} data-testid="turn-on-playback">
          <Icon name="key" size={14} /> {busy ? "Turning on…" : "Turn on playback"}
        </button>
      )}
    </div>
  );
}
