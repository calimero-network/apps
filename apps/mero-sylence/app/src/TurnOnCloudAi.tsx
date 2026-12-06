import { useState } from "react";
import { describeError } from "@calimero-apps/connect";

import { CloudAiNeedsUpdate, turnOnCloudAi } from "./lib/cloudAi";
import { useOrg } from "./names";
import { useMaybeSignedIn } from "./sessionContext";
import { Icon } from "./ui";

/**
 * "Turn on Cloud AI" for the open workspace's organization: its owner or an
 * admin approves it on the node's consent page. Anyone else is told who can.
 */
export function TurnOnCloudAi() {
  const signedIn = useMaybeSignedIn();
  const { org, members } = useOrg();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!signedIn || !org) return null;
  const role = members?.roles.get(signedIn.accountId);
  if (role !== "owner" && role !== "admin") {
    return <span className="dim">Ask the workspace&apos;s owner to turn it on.</span>;
  }
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await turnOnCloudAi(signedIn.client, org);
    } catch (e) {
      setError(e instanceof CloudAiNeedsUpdate ? e.message : describeError(e));
    } finally {
      setBusy(false);
      signedIn.after();
    }
  };
  return (
    <span className="turn-on-cloud-ai">
      <button type="button" className="btn small primary" onClick={() => void start()} disabled={busy} data-testid="turn-on-cloud-ai">
        <Icon name="sparkle" size={14} /> {busy ? "Opening…" : "Turn on Cloud AI"}
      </button>
      {error && (
        <span className="err small" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
