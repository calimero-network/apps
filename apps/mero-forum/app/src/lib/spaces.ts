import {
  passkeyConfirm,
  ORG_CAPABILITIES,
  type AppInfo,
  type CalimeroClient,
  type PasskeyProvider,
} from "@calimero-network/mero-js";
import {
  appPeople,
  appTarget,
  appTeamIdIn,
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
  type InviteStore,
  type KeyValueStorage,
  type LeftApp,
  type MaybeMe,
  type PendingInvite,
  getOrgAll,
} from "@calimero-apps/connect";
import { nodeBasename } from "@calimero-apps/node-served";

import { APP_NAME } from "../config";
import { askOrgConsent } from "./orgConsent";

/**
 * v1 → Calimero 1.0, for this app:
 *
 * | v1 | here |
 * |---|---|
 * | a space: a namespace of the app | an **organization** (`createOrg`) |
 * | a forum: a subgroup + the context bound to it | an **app instance** in the org (`createApp(name, source, { org })`) |
 * | the forum's name: the subgroup alias | the instance's `name` |
 * | a namespace (or forum) invitation: a signed payload in a deflate+base58 link | an **org invite** token in `?invite=` (`invite` is a passkey step-up; `redeemInvite` after sign-in); a forum link also carries `&forum=<app id>` |
 * | the name a person set for the whole space: namespace member metadata | org **member metadata** `{ name }` |
 * | joining a forum context, waiting for it to sync | nothing: everyone in the app's team reaches its instances, and nothing has to replicate first |
 *
 * The org gets this app's own **app team** (core#4890), through
 * `@calimero-apps/connect`'s org-app module: a new space's team is open
 * (everyone in the org has the app), forums use team access on it, invites
 * name it, and the member count is its people. Once an admin keeps the org's
 * apps apart in Calimero Home (`shared`), an invite gives Hyperfeed Forum only and
 * Leave leaves Hyperfeed Forum only (offering the org when it was the last app).
 * An org without one (made before app teams, a node without them, a raw dev
 * bundle) is legacy: organization access, as before.
 */

/** The app's name where an owner or admin is told who may add it, and in invite notes. */
export const PRODUCT_NAME = "Hyperfeed Forum";

/** A space this account is in. Field names are what the screens called them. */
export interface NamespaceRow {
  /** The org id. */
  namespaceId: string;
  name: string;
  /** `owner` | `admin` | `member` | `guest`. */
  role: string;
  forumCount: number;
  memberCount: number;
}

/** A forum: an instance of this app in the space's org. */
export interface ForumRow {
  /** The app instance id. */
  forumId: string;
  /** The same id: v1 told the subgroup and its context apart. */
  contextId: string;
  name: string;
  /** The account that created the instance: it (or a space admin) may delete it. */
  owner: string;
}

/** What `/me` answers about orgs. */
interface MeOrgs {
  orgs?: Array<{ orgId: string; name: string; role: string }>;
}

/** The instances of this app (the dev bundle, or the package) the account reaches. */
export async function listInstances(client: ClientRoutes<{ apps: "list" }>, source: AppSource): Promise<AppInfo[]> {
  const filter = typeof source === "string" ? { bundle: source } : { package: source.package };
  return listAppInfos(client, filter);
}

function byName<T extends { name: string }>(key: (row: T) => string) {
  return (a: T, b: T) => a.name.localeCompare(b.name) || key(a).localeCompare(key(b));
}

/** The spaces this account is in (orgs holding forums, or made for them), with their forum and member counts. */
export async function listSpaces(
  client: ClientRoutes<{ auth: "me"; apps: "list"; orgs: "get" }>,
  source: AppSource,
): Promise<NamespaceRow[]> {
  // Only the spaces made for forums or holding one: an org made for another
  // app is offered under "Connect to an existing organization" instead.
  const [orgs, apps] = await Promise.all([orgsWithApp(client, source, { marked: true }), listInstances(client, source)]);
  const rows = await Promise.all(
    orgs.map(async (o) => {
      const members = await readMembers(client, o.orgId).catch(() => null);
      return {
        namespaceId: o.orgId,
        name: o.name,
        role: o.role,
        forumCount: apps.filter((a) => a.org === o.orgId).length,
        memberCount: members ? members.roles.size : 0,
      };
    }),
  );
  return rows.sort(byName((r) => r.namespaceId));
}

/** The forums in `org`, by name. */
export async function listForums(
  client: ClientRoutes<{ apps: "list" }>,
  source: AppSource,
  org: string,
): Promise<ForumRow[]> {
  return (await listInstances(client, source))
    .filter((a) => a.org === org)
    .map((a) => ({ forumId: a.appId, contextId: a.appId, name: a.name, owner: a.owner }))
    .sort(byName((r) => r.forumId));
}

/**
 * What a member may do unless an admin sets otherwise, as v1 set it on a new
 * namespace: create forums and invite people (and join open teams, the node's
 * own default).
 */
export const MEMBER_DEFAULTS =
  ORG_CAPABILITIES.CREATE_APP | ORG_CAPABILITIES.INVITE_MEMBERS | ORG_CAPABILITIES.JOIN_OPEN_TEAMS;

/**
 * What follows a space the node approved: its mark, the member defaults (a
 * passkey step-up, skipped on a session bound to the app; refused, only its
 * owner and admins can then create forums and invite) and this app's own team, open.
 */
export async function finishSpace(
  client: ClientRoutes<{ orgs: "capabilities" | "get" | "metadata" | "appTeamsScope" }>,
  orgId: string,
  passkey: () => PasskeyProvider,
  source?: AppSource,
): Promise<{ namespaceId: string; warning: string | null }> {
  const made = await finishAppOrg(client, orgId, source, passkey, { capabilities: MEMBER_DEFAULTS });
  return {
    namespaceId: made.orgId,
    warning: made.capabilitiesError
      ? "The space was created, but people you invite will not be able to create forums or invite others."
      : null,
  };
}

/**
 * Deletes the org and, with it, every forum in it. A passkey step-up; from
 * the app's own frontend, on the node's consent page (the promise then never
 * settles while the page unloads).
 */
export async function deleteSpace(
  client: MaybeMe & Partial<Pick<CalimeroClient, "openConsentPage">> & ClientRoutes<{ orgs: "delete" }>,
  org: string,
  passkey: () => PasskeyProvider,
  name = "",
): Promise<void> {
  if (await askOrgConsent(client, { kind: "deleteOrg", org, name })) return;
  await client.orgs.delete({ org }, { confirm: passkeyConfirm(passkey()) });
}

/** `getOrg` for `org`, and Hyperfeed Forum's own team there (`null` without one, or under a raw bundle). */
async function forumTeam(
  client: ClientRoutes<{ orgs: "get" }>,
  org: string,
  source: AppSource | null,
): Promise<{ view: AppOrgView; team: string | null } | null> {
  const pkg = sourcePackage(source);
  if (!pkg) return null;
  const view = (await client.orgs.get({ org })) as AppOrgView;
  return { view, team: appTeamIdIn(view, pkg) };
}

/**
 * Leaves the space, which is leaving Hyperfeed Forum. In an org that keeps its
 * apps apart, its team only, with `lastApp` set when it was the caller's last
 * app there (offer {@link leaveSpaceOrg}). Elsewhere, where the org has Mero
 * Forum's team, off that team (a team call, which a session on the app's own
 * frontend may make); Hyperfeed Forum is the org's app there, so `lastApp` is set
 * too. A space without that team leaves the org (on the node's consent page
 * from the app's frontend).
 */
export async function leaveSpace(
  client: Pick<CalimeroClient, "session"> &
    ClientRoutes<{ orgs: "get" | "appTeamList" | "teamRemoveMember" | "removeMember" }>,
  org: string,
  source: AppSource | null,
  passkey: () => PasskeyProvider,
): Promise<LeftApp> {
  const found = await forumTeam(client, org, source);
  if (found?.team && !isAppOnly(found.view, sourcePackage(source))) {
    const self = client.session?.accountId;
    if (!self) throw new Error("Sign in to leave.");
    await removeFromAppTeam(client, org, source, self, passkey);
    return { left: "app", lastApp: true };
  }
  return leaveApp(client, org, source, passkey);
}

/** Leaves the organization altogether, every app in it. A passkey step-up. */
export function leaveSpaceOrg(
  client: Pick<CalimeroClient, "session"> & ClientRoutes<{ orgs: "removeMember" }>,
  org: string,
  passkey: () => PasskeyProvider,
): Promise<void> {
  return leaveOrg(client, org, passkey);
}

/**
 * Takes `account` out of the space (the space's owners and admins), which is
 * taking them out of Hyperfeed Forum: off its team wherever the org has one (a
 * team call; a passkey step-up), and they stay in the organization. A space
 * without that team removes them from the org (`removeFromApp`: on the node's
 * consent page from the app's frontend). Answers which it was.
 */
export async function removeFromSpace(
  client: Pick<CalimeroClient, "session"> & ClientRoutes<{ orgs: "get" | "teamRemoveMember" | "removeMember" }>,
  org: string,
  source: AppSource | null,
  account: string,
  passkey: () => PasskeyProvider,
): Promise<"app" | "org"> {
  if ((await forumTeam(client, org, source))?.team) {
    await removeFromAppTeam(client, org, source, account, passkey);
    return "app";
  }
  return removeFromApp(client, org, source, account, passkey);
}

/** The forum created in an org the account connects to forums ("Connect to an existing organization"). */
export const CONNECTED_FORUM_NAME = "General";

/**
 * A new forum in `org`, on this app's team (`orgInstanceOptions`: made first,
 * by an owner or admin, in an org whose other apps have teams; organization
 * access in a legacy org). Answers its instance id.
 */
export async function createForum(
  client: Pick<CalimeroClient, "session"> & ClientRoutes<{ apps: "create"; orgs: "get" | "appTeamsScope" }>,
  source: AppSource,
  org: string,
  name: string,
  passkey: () => PasskeyProvider,
): Promise<string> {
  return client.apps
    .create({ name, ...appTarget(source), ...(await orgInstanceOptions(client, org, source, passkey, PRODUCT_NAME)) })
    .then((r) => r.appId);
}

/** Deletes the forum instance, its posts and comments with it. */
export async function deleteForum(client: ClientRoutes<{ apps: "delete" }>, forumId: string): Promise<void> {
  await client.apps.delete({ app: forumId });
}

// ── members ──────────────────────────────────────────────────────────────────

/** The parts of `GET /orgs/{org}` the screens read. */
export interface OrgMembers {
  name: string;
  /** account -> `owner` | `admin` | `member` | `guest`. */
  roles: Map<string, string>;
  /** account -> the name they set for the space, where one is set. */
  names: Map<string, string>;
  /** Who has Hyperfeed Forum in the org, in org order: its app team, else the org (no guest once it has app teams). */
  people: string[];
  /** The org keeps its apps apart and this one has its team: invites, Remove and Leave are Hyperfeed Forum's only. */
  appOnly: boolean;
}

export async function readMembers(
  client: ClientRoutes<{ orgs: "get" }>,
  org: string,
  source: AppSource | null = null,
): Promise<OrgMembers> {
  const o = (await getOrgAll(client, org)) as Record<string, unknown>;
  const pkg = sourcePackage(source);
  const members = (o.members ?? {}) as Record<string, string>;
  const meta = (o.memberMetadata ?? {}) as Record<string, unknown>;
  const names = new Map<string, string>();
  for (const [account, value] of Object.entries(meta)) {
    const name = (value as { name?: unknown } | null)?.name;
    if (typeof name === "string" && name.trim()) names.set(account, name.trim());
  }
  return {
    name: typeof o.name === "string" ? o.name : "",
    roles: new Map(Object.entries(members)),
    names,
    people: appPeople(o as AppOrgView, pkg),
    appOnly: isAppOnly(o as AppOrgView, pkg),
  };
}

/** The caller's role in `org` (`/me`), or null when not in it. */
export async function roleIn(client: ClientRoutes<{ auth: "me" }>, org: string): Promise<string | null> {
  const me = (await client.auth.me()) as MeOrgs;
  return me.orgs?.find((o) => o.orgId === org)?.role ?? null;
}

/** The caller may delete the space (owner or admin), else only leave it. */
export function isSpaceAdmin(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** Publishes the name `account` goes by across the space (org member metadata). */
export async function publishSpaceName(
  client: ClientRoutes<{ orgs: "memberMetadata" }>,
  org: string,
  account: string,
  name: string,
): Promise<void> {
  await client.orgs.memberMetadata({ org, account, metadata: { name } });
}

// ── invitations ──────────────────────────────────────────────────────────────

/**
 * The page the shared invite dialog puts its token on (in the fragment): this
 * frontend's root, naming the space so an existing member is told "you are
 * already in" without spending a use, and with `forum` the forum to land in.
 *
 * The link stays under the served `/{version}/` root until every cluster's
 * served-host redirect keeps the query string (core's served-redirect fix).
 */
export function inviteLinkBase(org: string, forum?: string, location: Pick<Location, "href"> = window.location): string {
  const url = new URL(location.href);
  return sharedInviteLinkBase({ org, extra: { forum }, root: nodeBasename(url, "/"), origin: url.origin });
}

/** This app's pending invite (`@calimero-apps/connect`), with the forum its link lands in. */
export const invites = createInviteStore(APP_NAME, { keep: ["forum"] });

/** The forum a pending invite's link lands in, when it names one. */
export function inviteForum(invite: PendingInvite | null): string | null {
  return invite?.extra.forum ?? null;
}

const LEGACY_PENDING = `${APP_NAME}:pending-invite`;

/**
 * Moves an invite an earlier build stored under its own key into the shared
 * store, so a link opened before the upgrade still joins after it.
 */
export function migrateLegacyInvite(storage: KeyValueStorage = localStorage, into: InviteStore = invites): void {
  try {
    const raw = storage.getItem(LEGACY_PENDING);
    if (!raw) return;
    storage.removeItem(LEGACY_PENDING);
    const old = JSON.parse(raw) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    const token = str(old.token);
    if (!token) return;
    const forum = str(old.forum);
    into.put({ token, org: str(old.org), team: null, doc: null, route: str(old.route), extra: forum ? { forum } : {} });
  } catch {
    /* unreadable: nothing to move */
  }
}
