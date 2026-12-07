import { useEffect, useState } from "react";
import { isFrontendBound } from "@calimero-apps/connect";

import { finishShareConsent, shareConsentIntent, type ShareConsentReturn, type ShareLinkContract } from "./lib/shareLinks";
import { useMaybeSignedIn } from "./sessionContext";

/**
 * Whether turning public sharing on or off is approved on the node's consent
 * page (a session opened on Sylence's own frontend, as on Cloud) rather than
 * with a passkey prompt here. `false` until known, and outside a session.
 */
export function useApprovesOnPage(): boolean {
  const signedIn = useMaybeSignedIn();
  const client = signedIn?.client ?? null;
  const [onPage, setOnPage] = useState(false);
  useEffect(() => {
    if (!client) return setOnPage(false);
    let live = true;
    isFrontendBound(client)
      .then((bound) => live && setOnPage(bound))
      .catch(() => live && setOnPage(false));
    return () => {
      live = false;
    };
  }, [client]);
  return onPage;
}

/**
 * Back from the node's consent page with public sharing turned on or off for
 * workspace `appId`: records it in the workspace ({@link finishShareConsent})
 * and answers what to tell the person, `null` until then (and when there is
 * nothing to finish).
 */
export function useShareConsentReturn(
  appId: string,
  act: <T>(fn: (c: ShareLinkContract) => Promise<T>) => Promise<T>,
): { result: ShareConsentReturn | null; dismiss: () => void } {
  const signedIn = useMaybeSignedIn();
  const client = signedIn?.client ?? null;
  const after = signedIn?.after;
  const [result, setResult] = useState<ShareConsentReturn | null>(null);
  useEffect(() => {
    if (!client || shareConsentIntent()?.app !== appId) return;
    let live = true;
    finishShareConsent(client, appId, act)
      .then((r) => live && setResult(r))
      .catch(() => undefined)
      .finally(() => after?.());
    return () => {
      live = false;
    };
    // Once per workspace on load: `act` is the workspace's, stable for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, appId]);
  return { result, dismiss: () => setResult(null) };
}
