/**
 * What a session opened on Hyperfeed Calendar's frontend may not do itself, done on
 * the node's consent page instead.
 *
 * On Calimero Cloud the app is served from its package's frontend origin, and
 * a passkey session opened there is bound to the package (`/auth/me`'s `app`):
 * the node refuses it organization-wide changes (a team's roles, removing
 * someone from the organization, leaving it, deleting it). The node's consent
 * page does each of them for the person, with their passkey, on the node's own
 * origin. Creating a team and inviting are the shared dialogs'.
 *
 * The trip there and back is the shared `orgTrip`; this is what Calendar asks
 * and how it says it. `ConsentReturn` finishes it.
 */
import { consentReturn } from "@calimero-network/mero-js";
import { orgTrip, type OrgChange } from "@calimero-apps/connect";
import { nodeBasename } from "@calimero-apps/node-served";
import { confirmConsentHandoff } from "@calimero-apps/passkey";

import { APP } from "./session";

const PRODUCT_NAME = "Hyperfeed Calendar";

/** The two roles the members panel moves people between. */
export type TeamRoleName = "admin" | "member";

/** What the app was doing when it sent the person to the consent page. `name` is what the screens called them. */
export type ConsentIntent =
  | (Extract<OrgChange, { kind: "setMemberRole" }> & { role: TeamRoleName; name: string })
  | (Extract<OrgChange, { kind: "removeMember" }> & { name: string })
  | Extract<OrgChange, { kind: "leaveOrg" | "deleteOrg" }>;

/** Where the intent waits while the person is on the consent page (this tab only). */
export const CONSENT_INTENT_KEY = `${APP}:consent-intent`;

/**
 * The address this page was opened on, read before anything renders: the
 * front door redirects a signed-in visitor, which drops the consent page's
 * `?request_id=…&result=…` before the return is read.
 */
const LANDED_ON = typeof window !== "undefined" ? window.location.href : "";

/** What `intent` asks the node to approve, in the words the screens use. */
export function consentAction(intent: ConsentIntent): string {
  switch (intent.kind) {
    case "setMemberRole":
      return intent.role === "admin" ? `Make ${intent.name} an admin of this team` : `Make ${intent.name} a member again`;
    case "removeMember":
      return `Remove ${intent.name} from this team`;
    case "leaveOrg":
      return "Leave this team";
    case "deleteOrg":
      return "Delete this team and its calendars";
  }
}

const trip = orgTrip<ConsentIntent>({
  key: CONSENT_INTENT_KEY,
  // The app's root on this origin.
  returnTo: () => new URL(nodeBasename(new URL(window.location.href), "/"), window.location.origin).toString(),
  confirm: (started, intent) =>
    confirmConsentHandoff({ code: started.code ?? "", appName: PRODUCT_NAME, action: consentAction(intent) }),
});

/** Asks the consent page for `intent` on a bound session; `false` on any other, which makes the change itself. */
export const askOrgConsent = trip.ask;

/** Whether this page is the consent page's return for an intent this tab kept. */
export function consentReturnPending(): boolean {
  return LANDED_ON !== "" && consentReturn(LANDED_ON) !== null && trip.kept() !== null;
}

/** On load: the node's decision on what this tab asked, with the intent kept for it. */
export const returnFromConsent = (client: Parameters<typeof trip.resume>[0]) => trip.resume(client, LANDED_ON);
