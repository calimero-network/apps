/**
 * A workspace's organization-wide changes: an organization role, a member's
 * permissions and the member defaults.
 *
 * A session opened on the app's served origin is bound to its frontend, and
 * the node refuses it every organization-wide call. On such a session each of
 * these goes to the node's consent page (a full-page trip, after the
 * "Approve on your Calimero node" dialog), and `finishOrgConsent` says
 * what came of it when the page sends the person back. An unbound session
 * (the cluster's own page, a dev node) makes the call itself.
 *
 * Removing someone and leaving are each app's `workspaces.ts`, with these options.
 */
import { consentReturn, passkeyConfirm, type CalimeroClient, type PasskeyProvider } from '@calimero-network/mero-js';
import {
  appConsentIntent,
  goToConsent,
  isFrontendBound,
  orgTrip,
  resumeAppConsent,
  setConsentDefaults,
  type ClientRoutes,
  type ConsentClient,
  type ConsentOptions,
  type MaybeMe,
  type OrgChange,
} from '@calimero-apps/connect';
import { nodeBasename } from '@calimero-apps/node-served';
import { confirmConsentHandoff } from '@calimero-apps/passkey';

/** The routes these changes use, and the consent page on a bound session. */
export type OrgClient = ClientRoutes<{ orgs: 'setMember' | 'capabilities' }> & MaybeMe & ConsentClient;

type RoleChange = Extract<OrgChange, { kind: 'setMemberRole' }> & { role: 'admin' | 'member' };

/** What to tell the person once the consent page sent them back. */
export interface ConsentNotice {
  variant: 'success' | 'info' | 'error';
  description: string;
}

/** The app's root on this origin, where the consent page sends the person back. */
export function consentReturnTo(location: Pick<Location, 'href' | 'origin'> = window.location): string {
  return new URL(nodeBasename(new URL(location.href), '/'), location.origin).toString();
}

export interface WorkspaceConsentOptions {
  /** The app's name in stored keys. */
  appName: string;
  /** The app as the handoff dialog names it. */
  productName: string;
  /** What the app calls an organization: `workspace`, `help desk`. */
  place: string;
}

export type WorkspaceConsent = ReturnType<typeof workspaceConsent>;

/** An app's organization-wide changes, in its own words. One per app, at module scope. */
export function workspaceConsent({ appName, productName, place }: WorkspaceConsentOptions) {
  /** The consent options for one change: the handoff dialog, saying what is approved. */
  const consentOptions = (action?: string): ConsentOptions => ({
    ...(typeof window !== 'undefined' ? { returnTo: consentReturnTo() } : {}),
    confirm: (started) =>
      confirmConsentHandoff({ code: started.code ?? '', appName: productName, ...(action ? { action } : {}) }),
  });

  // connect keeps its own kinds (removing, leaving, permissions); a role is kept here.
  const roleTrip = orgTrip<RoleChange>({
    key: `${appName}:consent-role`,
    returnTo: consentReturnTo,
    confirm: (started, { role }) =>
      confirmConsentHandoff({
        code: started.code ?? '',
        appName: productName,
        action: role === 'admin' ? `Make them an admin of this ${place}` : `Make them a member of this ${place}`,
      }),
  });

  return {
    consentOptions,

    /** Every org-app call from `@calimero-apps/connect` uses the app's handoff dialog. Once, at start-up. */
    installConsentDefaults: () => setConsentDefaults(consentOptions()),

    /** Gives `account` the organization role `role`. On a bound session, on the consent page. */
    async setOrgRole(
      client: OrgClient,
      org: string,
      account: string,
      role: RoleChange['role'],
      passkey: () => PasskeyProvider,
    ): Promise<void> {
      await roleTrip.ask(client, { kind: 'setMemberRole', org, account, role });
      await client.orgs.setMember({ org, account, role }, { confirm: passkeyConfirm(passkey()) });
    },

    /**
     * Sets a member's capability mask (`account`), or the member defaults
     * (none). On a bound session, on the consent page.
     */
    async setOrgCapabilities(
      client: OrgClient,
      org: string,
      capabilities: number,
      passkey: () => PasskeyProvider,
      account?: string,
    ): Promise<void> {
      const change = { org, capabilities, ...(account ? { account } : {}) };
      if (await isFrontendBound(client)) {
        return goToConsent<void>(
          client,
          { kind: 'setCapabilities', ...change },
          consentOptions(account ? `Change what they can do in this ${place}` : 'Change what new members can do'),
        );
      }
      await client.orgs.capabilities(change, { confirm: passkeyConfirm(passkey()) });
    },

    /**
     * On load: what came of a change this tab sent to the consent page, or
     * `null` when the page was not opened by it (or it was another dialog's:
     * creating a workspace, inviting and joining finish their own).
     */
    async finishOrgConsent(
      client: Pick<CalimeroClient, 'resumeConsent'>,
      href: string = window.location.href,
    ): Promise<ConsentNotice | null> {
      if (!consentReturn(href)) return null;
      const kept = appConsentIntent()?.kind;
      const ours = kept === 'removeMember' || kept === 'leaveOrg' || kept === 'setCapabilities';
      if (!roleTrip.kept() && !ours) return null;
      const said = (approved: boolean, description: string): ConsentNotice =>
        approved ? { variant: 'success', description } : { variant: 'info', description: 'Not approved. Nothing was changed.' };
      try {
        if (roleTrip.kept()) {
          const back = await roleTrip.resume(client, href);
          if (!back?.intent) return null;
          return said(
            back.approved,
            back.intent.role === 'admin' ? `They are now an admin of this ${place}.` : 'Their role has been changed.',
          );
        }
        const back = await resumeAppConsent(client);
        switch (back?.kind) {
          case 'removeMember':
            return said(back.approved, `They have been removed from the ${place}.`);
          case 'leaveOrg':
            // The list no longer has it, so it is closed on load.
            return said(back.approved, `You have left the ${place}.`);
          case 'setCapabilities':
            return said(back.approved, 'Permissions updated.');
          default:
            return null;
        }
      } catch {
        return { variant: 'error', description: 'This approval did not come from a request made here. Nothing was changed.' };
      }
    },
  };
}
