/**
 * What a session opened on Chat's frontend may not do itself, done on the
 * node's consent page instead.
 *
 * On Calimero Cloud, Chat is served from its package's frontend origin
 * (`{label}.apps.…`), and a passkey session opened there is bound to Chat's
 * package (core#4934): it is refused creating an organization, minting an
 * invite and redeeming one (`403 FORBIDDEN: a session opened on an app's
 * frontend can use that app only; do this on the cluster's own page`). The
 * node's consent page does each of those for the person, with their passkey,
 * on the node's own origin (core#5014). Chat's organization-wide changes go
 * through here; creating a workspace, inviting and joining are the shared
 * dialogs'.
 *
 * The trip there and back is the shared `orgTrip`; this is what Chat asks and
 * how it says it. `ConsentReturn` finishes it.
 */
import { leavingPage, orgTrip, type OrgChange } from "@calimero-apps/connect";
import { confirmConsentHandoff } from "@calimero-apps/passkey";

import { run } from "./platform";
import { nodeBasename } from "../utils/servedByNode";

export type { OrgRoleName } from "@calimero-apps/connect";

/** What Chat was doing when it sent the person to the consent page. */
export type ConsentIntent = Exclude<OrgChange, { kind: "setCapabilities" }>;

/** Where the intent waits while the person is on the consent page (this tab only). */
export const CONSENT_INTENT_KEY = "mero-chat:consent-intent";

/** What `intent` asks the node to approve, in the words the person used. */
export function consentAction(intent: ConsentIntent): string {
  switch (intent.kind) {
    case "setMemberRole":
      return intent.role === "admin" ? "Make them an admin of this organization" : "Change their role in this organization";
    case "removeMember":
      return "Remove them from this organization";
    case "leaveOrg":
      return "Leave this workspace's organization";
    case "renameOrg":
      return `Rename the workspace to “${intent.name}”`;
    case "deleteOrg":
      return "Delete this workspace and everything in it";
    case "setBytesEgress":
      return intent.on
        ? "Let people outside this workspace open links to this conversation's files"
        : "Stop people outside this workspace opening links to this conversation's files";
  }
}

const trip = orgTrip<ConsentIntent>({
  key: CONSENT_INTENT_KEY,
  // Chat's own root on this origin.
  returnTo: () => new URL(nodeBasename(), window.location.origin).toString(),
  confirm: (started, intent) =>
    confirmConsentHandoff({ code: started.code ?? "", appName: "Hyperfeed Chat", action: consentAction(intent) }),
});

/** The intent waiting for the consent page's return, if any. */
export const consentIntent = trip.kept;

/**
 * An organization-wide change: on a session bound to Chat's frontend, sends
 * the person to the consent page and never settles while this page unloads.
 * `false` for an unbound session, which makes the change itself. Throws
 * `ConsentNotStarted` when the person chose not to go.
 */
export async function askOrgConsent(intent: ConsentIntent): Promise<false> {
  // `run` settles once the page is opening, so a refreshed session is kept before this page unloads.
  return (await run((c) => trip.start(c, intent))) ? leavingPage<false>() : false;
}

/** On load: the node's decision on what this tab asked, with the intent kept for it. */
export const returnFromConsent = () => run((c) => trip.resume(c));
