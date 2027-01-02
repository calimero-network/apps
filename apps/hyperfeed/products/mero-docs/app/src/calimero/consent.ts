// What a session opened on Docs' own frontend may not do itself, done on the
// node's consent page instead.
//
// Served from its package's frontend origin, Docs' passkey session is bound to
// its package and the node refuses it everything organization-wide: an
// organization role, member defaults and capabilities, removing someone from
// the organization, leaving it and deleting it. The node's consent page does
// each of those for the person, with their passkey, on the node's own origin.
// Creating a workspace, inviting and joining are the shared dialogs'.
//
// The trip there and back is the shared `orgTrip`; this is what Docs asks and
// how it says it. `ConsentReturn` finishes it. An unbound session (the
// cluster's own page, a dev node) makes the calls itself.

import { ConsentNotStarted, orgTrip, type OrgChange } from '@calimero-apps/connect';
import { confirmConsentHandoff } from '@calimero-apps/passkey';

/** One member's permissions, organization-wide. */
export type CapabilitiesIntent = Extract<OrgChange, { kind: 'setCapabilities' }> & { account: string };

/** What Docs was doing when it sent the person to the consent page. */
export type ConsentIntent =
  /**
   * A workspace member's role: the organization's. `then`: the permissions
   * the workspace role comes with, asked for once the role is approved (a
   * second request: one consent page approves one change).
   */
  | (Extract<OrgChange, { kind: 'setMemberRole' }> & { then?: CapabilitiesIntent })
  | Exclude<OrgChange, { kind: 'setMemberRole' | 'renameOrg' | 'setBytesEgress' }>;

/** Where the intent waits while the person is on the consent page (this tab only). */
export const CONSENT_INTENT_KEY = 'mero-docs:consent-intent';

/** What `intent` asks the node to approve, in the words the person used. */
export function consentAction(intent: ConsentIntent): string {
  switch (intent.kind) {
    case 'setMemberRole':
      return intent.role === 'admin' ? 'Make them an admin of this workspace' : 'Change their role in this workspace';
    case 'setCapabilities':
      return intent.account ? 'Change their permissions in this workspace' : 'Change what new members can do';
    case 'removeMember':
      return 'Remove them from this workspace';
    case 'leaveOrg':
      return "Leave this workspace's organization";
    case 'deleteOrg':
      return 'Delete this workspace and everything in it';
  }
}

const trip = orgTrip<ConsentIntent>({
  key: CONSENT_INTENT_KEY,
  // The page they were on.
  returnTo: () => `${window.location.origin}${window.location.pathname}`,
  confirm: (started, intent) =>
    confirmConsentHandoff({ code: started.code ?? '', appName: 'Hyperfeed Docs', action: consentAction(intent) }),
});

/** The intent waiting for the consent page's return, if any. */
export const consentIntent = trip.kept;

/** Asks the consent page for `intent` on a bound session; `false` on any other, which makes the change itself. */
export const askOrgConsent = trip.ask;

/** On load: the node's decision on what this tab asked, with the intent kept for it. */
export const returnFromConsent = trip.resume;

/** Whether `error` is the person choosing not to go to the consent page: nothing to report. */
export const stayedInDocs = (error: unknown): boolean => error instanceof ConsentNotStarted;
