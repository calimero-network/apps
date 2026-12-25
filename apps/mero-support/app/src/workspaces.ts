import { ORG_CAPABILITIES, type AppInfo, type CalimeroClient, type PasskeyProvider } from '@calimero-network/mero-js';
import {
  appPeople,
  appTeamIdIn,
  appTarget,
  finishAppOrg,
  createInviteStore,
  inviteLinkBase as sharedInviteLinkBase,
  isAppOnly,
  leaveApp,
  leaveOrg,
  listAppInfos,
  orgInstanceOptions,
  orgsWithApp,
  removeFromApp,
  removeFromAppTeam,
  sourcePackage,
  type AppOrgView,
  type AppSource,
  type ClientRoutes,
  type ConsentClient,
  type LeftApp,
  type PendingInvite,
  getOrgAll,
} from '@calimero-apps/connect';
import { nodeBasename } from '@calimero-apps/node-served';

import { APP_NAME, APP_ROUTE, PRODUCT_NAME } from './config';
import { consentOptions } from './orgConsent';

/**
 * A help desk on Calimero 1.0, as Hyperfeed CRM keeps its workspaces and pipelines:
 *
 * | the console | Calimero 1.0 |
 * |---|---|
 * | a help desk's organization: the company and its agents | an **organization** (`createOrg`, the shared create dialog) |
 * | a desk: one website's inbox, knowledge base and settings | an **app instance** of `com.calimero.mero-support` in the org (`apps.create`) |
 * | an agent | a member of the org (the desk's `require_member`); admins change settings |
 * | an agent's name | org **member metadata** `{ name }`, which Mero Chat and Calimero Home read too |
 * | inviting an agent | an **org invite** token in `?invite=` naming this app's team (the shared invite dialog) |
 *
 * The org gets this app's own **app team** through `@calimero-apps/connect`'s
 * org-app module, as every productivity app's does: a new organization's team
 * is open (everyone in the org is an agent), desks use team access on it,
 * invites name it and the Members page lists its people. An org without one is
 * legacy: organization access, as before.
 */

/** An organization this account is in that holds desks or was made for this app. */
export interface Organization {
  orgId: string;
  name: string;
  role: string;
}

/** A desk: an app instance of this app in the organization. */
export interface DeskEntry {
  /** The app instance id: what the desk's calls, events and public links name. */
  appId: string;
  name: string;
}

const filterOf = (source: AppSource) => (typeof source === 'string' ? { bundle: source } : { package: source.package });

/**
 * The organizations that hold desks or were made for this app. An org made for
 * another app is offered only under "Connect an existing organization".
 */
export async function listOrganizations(
  client: ClientRoutes<{ auth: 'me'; apps: 'list'; orgs: 'get' }>,
  source: AppSource,
): Promise<Organization[]> {
  return (await orgsWithApp(client, source, { marked: true }))
    .map((o) => ({ orgId: o.orgId, name: o.name, role: o.role }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.orgId.localeCompare(b.orgId));
}

/** The desks (instances of this app: the dev bundle, or the package) in `org`, by name. */
export async function listDesks(
  client: ClientRoutes<{ apps: 'list' }>,
  source: AppSource,
  org: string,
): Promise<DeskEntry[]> {
  const apps: AppInfo[] = await listAppInfos(client, filterOf(source));
  return apps
    .filter((a) => a.org === org)
    .map((a) => ({ appId: a.appId, name: a.name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.appId.localeCompare(b.appId));
}

/** The organization the desk `app` is in, or `null` when this account does not reach it. */
export async function findOrg(
  client: ClientRoutes<{ apps: 'list' }>,
  source: AppSource,
  app: string,
): Promise<string | null> {
  return (await listAppInfos(client, filterOf(source))).find((a) => a.appId === app)?.org ?? null;
}

/** What an agent may do unless an admin sets otherwise: add desks and invite agents (and join open teams). */
export const MEMBER_DEFAULTS =
  ORG_CAPABILITIES.CREATE_APP | ORG_CAPABILITIES.INVITE_MEMBERS | ORG_CAPABILITIES.JOIN_OPEN_TEAMS;

export interface CreatedOrganization {
  orgId: string;
  /** Set when the org exists but its member defaults could not be set (a cancelled passkey). */
  warning: string | null;
}

/**
 * What follows an organization the node approved: its mark, this app's team,
 * and the member defaults (a passkey step-up, skipped on a session bound to the
 * app; declined, the org stays).
 */
export async function finishOrganization(
  client: ClientRoutes<{ orgs: 'capabilities' | 'get' | 'metadata' | 'appTeamsScope' }>,
  orgId: string,
  passkey: () => PasskeyProvider,
  source?: AppSource,
): Promise<CreatedOrganization> {
  const made = await finishAppOrg(client, orgId, source, passkey, { capabilities: MEMBER_DEFAULTS });
  return {
    orgId: made.orgId,
    warning: made.capabilitiesError
      ? 'The help desk was created, but agents you invite will not be able to add desks or invite others until an admin changes the defaults.'
      : null,
  };
}

/** A new desk in `org`, on this app's team where the org has one. Answers the instance id. */
export async function addDesk(
  client: Pick<CalimeroClient, 'session'> & ClientRoutes<{ apps: 'create'; orgs: 'get' | 'appTeamsScope' }>,
  source: AppSource,
  org: string,
  name: string,
  passkey: () => PasskeyProvider,
): Promise<string> {
  return (
    await client.apps.create({
      name,
      ...appTarget(source),
      ...(await orgInstanceOptions(client, org, source, passkey, PRODUCT_NAME)),
    })
  ).appId;
}

// ── agents ───────────────────────────────────────────────────────────────────

/** The parts of `GET /orgs/{org}` the screens read. */
export interface OrgMembers {
  /** account -> `owner` | `admin` | `member` | `guest`. */
  roles: Map<string, string>;
  /** account -> its display name, where one is set. */
  names: Map<string, string>;
  /** Who has this app in the org, in org order: its app team's people; without one, every member. */
  people: string[];
  /** The org keeps its apps apart and this one has its team: invites and Remove are this app's only. */
  appOnly: boolean;
  /** This app's team in the org, which its invites name; `null` where there is none. */
  appTeam: string | null;
}

export async function readMembers(
  client: ClientRoutes<{ orgs: 'get' }>,
  org: string,
  source: AppSource | null = null,
): Promise<OrgMembers> {
  const o = (await getOrgAll(client, org)) as Record<string, unknown>;
  const view = o as AppOrgView;
  const pkg = sourcePackage(source);
  const members = (o.members ?? {}) as Record<string, string>;
  const meta = (o.memberMetadata ?? {}) as Record<string, unknown>;
  const names = new Map<string, string>();
  for (const [account, value] of Object.entries(meta)) {
    const name = (value as { name?: unknown } | null)?.name;
    if (typeof name === 'string' && name.trim()) names.set(account, name.trim());
  }
  return {
    roles: new Map(Object.entries(members)),
    names,
    people: appPeople(view, pkg),
    appOnly: isAppOnly(view, pkg),
    appTeam: appTeamIdIn(view, pkg),
  };
}

/**
 * Takes `account` out of the help desk: off this app's team where the org has
 * one (they stay in the organization), else out of the organization (on a
 * bound session, on the node's consent page). Answers which it was.
 */
export async function removeAgent(
  client: Pick<CalimeroClient, 'session'> &
    ClientRoutes<{ orgs: 'get' | 'teamRemoveMember' | 'removeMember' }> &
    ConsentClient,
  org: string,
  source: AppSource | null,
  account: string,
  passkey: () => PasskeyProvider,
): Promise<'app' | 'org'> {
  const view = (await client.orgs.get({ org })) as AppOrgView;
  if (appTeamIdIn(view, sourcePackage(source))) {
    await removeFromAppTeam(client, org, source, account, passkey);
    return 'app';
  }
  return removeFromApp(client, org, source, account, passkey, {
    consent: consentOptions('Remove them from this help desk'),
  });
}

/** The signed-in account leaves the help desk (as `removeAgent` takes others out). */
export async function leaveHelpDesk(
  client: Pick<CalimeroClient, 'session'> &
    ClientRoutes<{ orgs: 'get' | 'appTeamList' | 'teamRemoveMember' | 'removeMember' }> &
    ConsentClient,
  org: string,
  source: AppSource | null,
  passkey: () => PasskeyProvider,
  self: string | undefined = client.session?.accountId,
): Promise<LeftApp> {
  if (!self) throw new Error('Sign in to leave.');
  const view = (await client.orgs.get({ org })) as AppOrgView;
  const pkg = sourcePackage(source);
  if (appTeamIdIn(view, pkg) && !isAppOnly(view, pkg)) {
    await removeFromAppTeam(client, org, source, self, passkey);
    return { left: 'app', lastApp: false };
  }
  return leaveApp(client, org, source, passkey, { self, consent: consentOptions('Leave this help desk') });
}

/** The signed-in account leaves the organization altogether. On a bound session, on the consent page. */
export function leaveHelpDeskOrg(
  client: Pick<CalimeroClient, 'session'> & ClientRoutes<{ orgs: 'removeMember' }> & ConsentClient,
  org: string,
  passkey: () => PasskeyProvider,
  self?: string,
): Promise<void> {
  return leaveOrg(client, org, passkey, self, { consent: consentOptions('Leave this organization') });
}

// ── invitations ──────────────────────────────────────────────────────────────

/**
 * The page an invite link opens: this frontend's root, naming the page it was
 * made on and `org`, so an existing agent is told "you are already in" without
 * spending a use. The invite dialog adds the token.
 */
export function inviteLinkBase(org: string, location: Pick<Location, 'href'> = window.location): string {
  const url = new URL(location.href);
  const root = nodeBasename(url, '/');
  const route = url.pathname.startsWith(root) ? `/${url.pathname.slice(root.length)}` : url.pathname;
  return sharedInviteLinkBase({ org, route, root, origin: url.origin });
}

/** This app's pending invite (`@calimero-apps/connect`), captured in `index.tsx` before React mounts. */
export const invites = createInviteStore(APP_NAME);

/** Where to go once the invitation is accepted: the console route the link opened, else the inbox. */
export function inviteRoute(invite: Pick<PendingInvite, 'route'> | null): string {
  const route = invite?.route ?? null;
  return route && (route === APP_ROUTE || route.startsWith(`${APP_ROUTE}/`)) ? route : APP_ROUTE;
}
