/**
 * Organization-wide changes from a session bound to Hyperfeed Sheets' frontend,
 * done on the node's consent page.
 *
 * Served from its own origin, a passkey session is bound to the app's package
 * and the node refuses it organization-wide calls. connect's org-app calls
 * (`removeFromApp`, `leaveApp`, `leaveOrg`) go to the consent page themselves;
 * an organization role, which connect has no call for, goes through
 * {@link setWorkspaceRole}. An unbound session (the cluster's own page, a dev
 * node) makes the calls itself, as before.
 *
 * The trip there and back is the shared `orgTrip`; {@link returnFromConsent}
 * reads the node's decision when the page sends the person back.
 */
import {
  consentReturn,
  passkeyConfirm,
  type CalimeroClient,
  type PasskeyProvider,
} from '@calimero-network/mero-js';
import {
  appConsentIntent,
  orgTrip,
  resumeAppConsent,
  setConsentDefaults,
  type ClientRoutes,
  type ConsentClient,
  type MaybeMe,
  type OrgChange,
  type OrgRoleName,
} from '@calimero-apps/connect';
import { confirmConsentHandoff } from '@calimero-apps/passkey';
import '@calimero-apps/passkey/passkey.css';
import { nodeBasename } from '@calimero-apps/node-served';

import { APP_DISPLAY_NAME, APP_NAME, APP_ROUTE } from '../config';

export type { OrgRoleName } from '@calimero-apps/connect';

/** Where the role change waits while the person is on the consent page (this tab only). */
export const ORG_CONSENT_KEY = `${APP_NAME}:org-consent-intent`;

/** The app page, where the consent page sends the person back. */
export function consentReturnTo(location: Pick<Location, 'href'> = window.location): string {
  const url = new URL(location.href);
  return new URL(APP_ROUTE.replace(/^\//, ''), new URL(nodeBasename(url, '/'), url.origin)).toString();
}

/** The dialog shown before leaving for the consent page, with the code the page will show. */
function handoff(code: string | undefined, action?: string): Promise<boolean> {
  return confirmConsentHandoff({ code: code ?? '', appName: APP_DISPLAY_NAME, ...(action ? { action } : {}) });
}

/** connect's org-app calls send the person back to the app page, after the shared handoff dialog. Once, at start-up. */
export function setupConsent(): void {
  setConsentDefaults({ returnTo: consentReturnTo(), confirm: (started) => handoff(started.code) });
}

const roleTrip = orgTrip<Extract<OrgChange, { kind: 'setMemberRole' }>>({
  key: ORG_CONSENT_KEY,
  returnTo: consentReturnTo,
  confirm: (started, { role }) =>
    handoff(started.code, role === 'admin' ? 'Make them an admin of this workspace' : 'Change their role in this workspace'),
});

/** Gives `account` the workspace (organization) role `role`: on the consent page from a bound session. */
export async function setWorkspaceRole(
  client: MaybeMe & ConsentClient & ClientRoutes<{ orgs: 'setMember' }>,
  org: string,
  account: string,
  role: OrgRoleName,
  passkey: () => PasskeyProvider,
): Promise<void> {
  await roleTrip.ask(client, { kind: 'setMemberRole', org, account, role });
  await client.orgs.setMember({ org, account, role }, { confirm: passkeyConfirm(passkey()) });
}

/** What the consent page did, when it sent the person back here. */
export type ConsentOutcome =
  | { kind: 'setMemberRole'; approved: boolean; org: string | null; role: OrgRoleName | null }
  | { kind: 'removeMember' | 'leaveOrg'; approved: boolean; org: string | null };

/**
 * On load: the node's decision on what this tab sent to the consent page,
 * `null` when the page was not opened by it or the return is the shared
 * dialogs' (creating a workspace, inviting, joining: they resume their own).
 */
export async function returnFromConsent(
  client: Pick<CalimeroClient, 'resumeConsent'>,
  href: string = window.location.href,
): Promise<ConsentOutcome | null> {
  if (!consentReturn(href)) return null;
  if (roleTrip.kept()) {
    const back = await roleTrip.resume(client, href);
    if (!back?.intent) return null;
    return { kind: back.intent.kind, approved: back.approved, org: back.intent.org, role: back.intent.role };
  }
  const intent = appConsentIntent();
  if (intent?.kind !== 'removeMember' && intent?.kind !== 'leaveOrg') return null;
  const back = await resumeAppConsent(client);
  if (!back || (back.kind !== 'removeMember' && back.kind !== 'leaveOrg')) return null;
  return { kind: back.kind, approved: back.approved, org: back.intent?.org ?? null };
}

/** What to tell the person about `outcome`. */
export function consentOutcomeCopy(outcome: ConsentOutcome): string {
  if (!outcome.approved) return 'Not approved: nothing was changed.';
  switch (outcome.kind) {
    case 'setMemberRole':
      return outcome.role === 'admin' ? 'They are now an admin of this workspace.' : 'Their workspace role was changed.';
    case 'removeMember':
      return 'They were removed from the workspace.';
    case 'leaveOrg':
      return 'You left the workspace.';
  }
}
