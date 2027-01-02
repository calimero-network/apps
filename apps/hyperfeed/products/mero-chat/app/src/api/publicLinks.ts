import { passkeyConfirm } from "@calimero-network/mero-js";
import type { PublicLinksAnswer } from "@calimero-apps/share-links";

import { after, getClient, passkey } from "./calimero";
import { askOrgConsent } from "./consent";

const READ_TTL_MS = 30_000; // many messages ask at once; the switch rarely moves

const reads = new Map<string, { at: number; answer: Promise<PublicLinksAnswer> }>();

/** Whether links to conversation `app` open for people outside the workspace, and whether the caller may change that. */
export function readPublicLinks(app: string): Promise<PublicLinksAnswer> {
  const kept = reads.get(app);
  if (kept && Date.now() - kept.at < READ_TTL_MS) return kept.answer;
  const answer = (async () => {
    try {
      return await getClient().apps.bytesEgressRead({ app });
    } finally {
      after();
    }
  })();
  reads.set(app, { at: Date.now(), answer });
  answer.catch(() => reads.delete(app));
  return answer;
}

/** Turns public links of conversation `app` on or off: on the node's consent page for a frontend session, else directly. */
export async function setPublicLinks(app: string, on: boolean): Promise<void> {
  if (await askOrgConsent({ kind: "setBytesEgress", app, on })) return;
  reads.delete(app);
  try {
    await getClient().apps.bytesEgressSet({ app, on }, { confirm: passkeyConfirm(passkey()) });
  } finally {
    after();
  }
}
