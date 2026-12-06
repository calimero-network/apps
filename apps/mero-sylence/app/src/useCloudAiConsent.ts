import { useEffect, useState } from "react";

import { cloudAiIntent, finishCloudAiConsent, type CloudAiReturn } from "./lib/cloudAi";
import { useMaybeSignedIn } from "./sessionContext";

/**
 * Back from the node's consent page after turning on Cloud AI: what to tell
 * the person, `null` until then (and when this tab asked for nothing).
 */
export function useCloudAiConsentReturn(): { result: CloudAiReturn | null; dismiss: () => void } {
  const signedIn = useMaybeSignedIn();
  const client = signedIn?.client ?? null;
  const after = signedIn?.after;
  const [result, setResult] = useState<CloudAiReturn | null>(null);
  useEffect(() => {
    if (!client || !cloudAiIntent()) return;
    let live = true;
    finishCloudAiConsent(client)
      .then((r) => live && setResult(r))
      .catch(() => undefined)
      .finally(() => after?.());
    return () => {
      live = false;
    };
    // Once per client on load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);
  return { result, dismiss: () => setResult(null) };
}
