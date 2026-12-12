import { useEffect, useState } from "react";
import { describeError, type ConsentOptions } from "@calimero-apps/connect";
import { confirmConsentHandoff, useHomeLink } from "@calimero-apps/passkey";

import { workspaceDeletion, type WorkspaceDeletion } from "./lib/manage";
import { BASE } from "./route";
import { PRODUCT } from "./session";
import { useSessionApi, useSignedIn } from "./sessionContext";
import { besideTopLayer } from "./topLayer";

/**
 * The consent page's options for deleting `name` with its organization: back
 * to Sylence's root on this origin, after the handoff dialog that shows the
 * code the node's page shows too. The delete dialog is modal, so it steps out
 * of the top layer while the handoff shows: on top, it takes the clicks.
 */
export function deleteConsentOptions(name: string, orgName: string): ConsentOptions {
  return {
    returnTo: `${window.location.origin}${BASE}`,
    confirm: (started) =>
      besideTopLayer(() =>
        confirmConsentHandoff({
          code: started.code ?? "",
          appName: PRODUCT,
          action: `Delete “${name || "this workspace"}” and its organization “${orgName}”`,
        }),
      ),
  };
}

/**
 * How `workspace` can be deleted from this page (`workspaceDeletion`), checked
 * while `workspace` is given: `plan` is `null` until known. `homeUrl` is the
 * cluster's page (Calimero Home) on its organization, where the app knows it.
 */
export function useWorkspaceDeletion(workspace: { appId: string; org: string | null } | null): {
  plan: WorkspaceDeletion | null;
  homeUrl: string | null;
  error: string | null;
} {
  const { client, source, after } = useSignedIn();
  const { api } = useSessionApi();
  const [plan, setPlan] = useState<WorkspaceDeletion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const homeUrl = useHomeLink(api.session, workspace?.org ?? null);
  const appId = workspace?.appId ?? null;
  const org = workspace?.org ?? null;
  useEffect(() => {
    setPlan(null);
    setError(null);
    if (!appId) return;
    let live = true;
    workspaceDeletion(client, source, { appId, org })
      .then((p) => live && setPlan(p))
      .catch((e: unknown) => live && setError(describeError(e)))
      .finally(after);
    return () => {
      live = false;
    };
  }, [client, source, after, appId, org]);
  return { plan, homeUrl, error };
}
