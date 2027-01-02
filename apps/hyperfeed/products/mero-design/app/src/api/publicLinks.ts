import { passkeyConfirm } from "@calimero-network/mero-js";
import type { PublicLinksAnswer } from "@calimero-apps/share-links";

import { getApi } from "./client";
import { askOrgConsent } from "./consent";

/** Whether links to board `app` open for people outside the workspace, and whether the caller may change that. */
export async function readPublicLinks(app: string): Promise<PublicLinksAnswer> {
  const { client, after } = getApi();
  try {
    return await client.apps.bytesEgressRead({ app });
  } finally {
    after();
  }
}

/** Turns public links of board `app` on or off: on the node's consent page for a frontend session, else directly. */
export async function setPublicLinks(app: string, on: boolean): Promise<void> {
  if (await askOrgConsent({ kind: "setBytesEgress", app, on })) return;
  const { client, passkey, after } = getApi();
  try {
    await client.apps.bytesEgressSet({ app, on }, { confirm: passkeyConfirm(passkey()) });
  } finally {
    after();
  }
}
