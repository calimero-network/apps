import { passkeyConfirm, type CalimeroClient, type PasskeyProvider } from "@calimero-network/mero-js";
import type { PublicLinksAnswer } from "@calimero-apps/share-links";

import { askOrgConsent } from "./orgConsent";

type AppsClient = Pick<CalimeroClient, "apps" | "openConsentPage">;

/** Whether links to document `app` open for people outside the workspace, and whether the caller may change that. */
export function readPublicLinks(client: Pick<CalimeroClient, "apps">, app: string): Promise<PublicLinksAnswer> {
  return client.apps.bytesEgressRead({ app });
}

/** Turns public links of document `app` on or off: on the node's consent page for a frontend session, else directly. */
export async function setPublicLinks(
  client: AppsClient,
  app: string,
  on: boolean,
  passkey: () => PasskeyProvider,
): Promise<void> {
  if (await askOrgConsent(client, { kind: "setBytesEgress", app, on })) return;
  await client.apps.bytesEgressSet({ app, on }, { confirm: passkeyConfirm(passkey()) });
}
