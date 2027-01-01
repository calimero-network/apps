/**
 * What a session opened on Hyperfeed Design's frontend may not do itself, done on
 * the node's consent page instead.
 *
 * A passkey session opened on the app's served origin is bound to its package
 * (`/auth/me`'s `app`), and the node refuses it every organization-wide
 * change: an organization role, removing someone from the organization,
 * leaving it, deleting it. The node's consent page does each of those for the
 * person, with their passkey, on the node's own origin. Creating a team,
 * inviting and joining are the shared dialogs'.
 *
 * The trip there and back is the shared `orgTrip`; this is what Design asks
 * and how it says it. `components/ConsentReturn` finishes it.
 */
import { consentReturn } from "@calimero-network/mero-js";
import { leavingPage, orgTrip, type OrgChange, type OrgTripReturn } from "@calimero-apps/connect";
import { confirmConsentHandoff } from "@calimero-apps/passkey";

import { getApi } from "./client";
import { nodeBasename } from "../utils/servedByNode";

/** What the app was doing when it sent the person to the consent page. */
export type ConsentIntent = Exclude<OrgChange, { kind: "setCapabilities" | "renameOrg" }>;

/** Where the intent waits while the person is on the consent page (this tab only). */
export const CONSENT_INTENT_KEY = "mero-design:consent-intent";

/** What `intent` asks the node to approve, in the words the person used. */
export function consentAction(intent: ConsentIntent): string {
  switch (intent.kind) {
    case "setMemberRole":
      return intent.role === "admin" ? "Make them an admin of this team" : "Change their role in this team";
    case "removeMember":
      return "Remove them from this team's organization";
    case "leaveOrg":
      return "Leave this team's organization";
    case "deleteOrg":
      return "Delete this team and every board in it";
    case "setBytesEgress":
      return intent.on
        ? "Let people outside this workspace open links to this board"
        : "Stop people outside this workspace opening links to this board";
  }
}

const trip = orgTrip<ConsentIntent>({
  key: CONSENT_INTENT_KEY,
  // The app's root on this origin.
  returnTo: () => new URL(nodeBasename(), window.location.origin).toString(),
  confirm: (started, intent) =>
    confirmConsentHandoff({ code: started.code ?? "", appName: "Hyperfeed Design", action: consentAction(intent) }),
});

/** The intent waiting for the consent page's return, if any. */
export const consentIntent = trip.kept;

/**
 * An organization-wide change: on a session bound to the app's frontend,
 * sends the person to the consent page and never settles while this page
 * unloads. `false` on an unbound session, which makes the change itself.
 * Throws `ConsentNotStarted` when the person chose not to go.
 */
export async function askOrgConsent(intent: ConsentIntent): Promise<false> {
  const { client, after } = getApi();
  // `after` runs once the page is opening, so a refreshed session is kept before this page unloads.
  return (await trip.start(client, intent).finally(after)) ? leavingPage<false>() : false;
}

let returned: string | null = null;

/**
 * Before the router mounts: the URL the consent page sent the person back
 * to, when this tab kept an intent for it. The root sends a signed-in visitor
 * on, which drops the URL's parameters before the return could be read.
 */
export function captureConsentReturn(href: string = window.location.href): void {
  if (trip.kept() && consentReturn(href)) returned = href;
}

/** Whether {@link captureConsentReturn} kept a return to finish. */
export function hasConsentReturn(): boolean {
  return returned !== null;
}

/** The node's decision on the captured return, once; `null` when there is none. */
export async function returnFromConsent(): Promise<OrgTripReturn<ConsentIntent> | null> {
  const href = returned;
  if (!href) return null;
  returned = null;
  const { client, after } = getApi();
  return trip.resume(client, href).finally(after);
}
