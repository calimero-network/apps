import { type AppInfo, type CalimeroClient, type PasskeyProvider } from "@calimero-network/mero-js";
import {
  INVITE_PARAMS,
  appPeople,
  appTarget,
  finishAppOrg,
  createInviteStore,
  inviteLinkBase as sharedInviteLinkBase,
  isAppOnly,
  listAppInfos,
  orgInstanceOptions,
  sourcePackage,
  type AppOrgView,
  type AppSource,
  type ClientRoutes,
  type InviteStore,
  type KeyValueStorage,
  type PendingInvite,
} from "@calimero-apps/connect";
import { rememberLastUsedName, setOrgName, type OrgNameClient } from "@calimero-apps/names";
import { nodeBasename } from "@calimero-apps/node-served";

/**
 * v1 → Calimero 1.0, for this app:
 *
 * | v1 | here |
 * |---|---|
 * | a workspace: a context of the app | an **app instance** (`createApp(name, source, { org })`) |
 * | the namespace it lives in | an **organization** (`createOrg`) |
 * | a namespace invitation link (deflate + base58) | an **org invite** token in `?invite=` or `#invite=` (the shared invite dialogs mint and redeem it) |
 * | the name a person set for the namespace (`@calimero-apps/names`) | org **member metadata** `{ name }` |
 * | joining the context and waiting for it to sync | nothing: everyone in the app's team reaches its instances |
 *
 * The org gets this app's own **app team** (core#4890), through
 * `@calimero-apps/connect`'s org-app module: a new org's team is open
 * (everyone in the org has the app), workspaces use team access on it,
 * invites name it, and the people offered for the team are its people. Once
 * an admin keeps the org's apps apart in Calimero Home (`shared`), an invite
 * gives Sylence only. An org without one (made before app teams, a node
 * without them, a raw dev bundle) is legacy: organization access, as before.
 */

/** The app's name where an owner or admin is told who may add it to an org. */
export const PRODUCT_NAME = "Sylence";

/** An org this account is in. */
export interface OrgRow {
  orgId: string;
  name: string;
  /** `owner` | `admin` | `member` | `guest`. */
  role: string;
}

/** A workspace: an instance of this app. */
export interface WorkspaceRow {
  appId: string;
  name: string;
  org: string | null;
  owner: string;
}

interface MeOrgs {
  orgs?: Array<{ orgId: string; name: string; role: string }>;
}

/** The instances of this app (the dev bundle, or the package) the account reaches. */
export async function listInstances(client: ClientRoutes<{ apps: "list" }>, source: AppSource): Promise<AppInfo[]> {
  const filter = typeof source === "string" ? { bundle: source } : { package: source.package };
  return listAppInfos(client, filter);
}

export async function listOrgs(client: ClientRoutes<{ auth: "me" }>): Promise<OrgRow[]> {
  const me = (await client.auth.me()) as MeOrgs;
  return (me.orgs ?? [])
    .map((o) => ({ orgId: o.orgId, name: o.name, role: o.role }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.orgId.localeCompare(b.orgId));
}

export async function listWorkspaces(
  client: ClientRoutes<{ apps: "list" }>,
  source: AppSource,
): Promise<WorkspaceRow[]> {
  return (await listInstances(client, source))
    .map((a) => ({ appId: a.appId, name: a.name, org: a.org, owner: a.owner }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.appId.localeCompare(b.appId));
}

/**
 * A new workspace: an instance in `org`, on the app's team, made first by an
 * owner or admin in an org whose other apps have teams (`orgInstanceOptions`),
 * or with organization access in a legacy org. Answers the instance id and org.
 */
export async function createWorkspace(
  client: Pick<CalimeroClient, "session"> & ClientRoutes<{ orgs: "get" | "appTeamsScope"; apps: "create" }>,
  source: AppSource,
  name: string,
  org: string,
  passkey: () => PasskeyProvider,
): Promise<{ appId: string; org: string }> {
  const appId = (
    await client.apps.create({
      name,
      ...appTarget(source),
      ...(await orgInstanceOptions(client, org, source, passkey, PRODUCT_NAME)),
    })
  ).appId;
  return { appId, org };
}

/**
 * A workspace in an org the node just approved: the org gets this app's open team first (`finishAppOrg`).
 * `onInstall` fires once the org is ready and the workspace itself is being made.
 */
export async function createWorkspaceInNewOrg(
  client: Pick<CalimeroClient, "session"> &
    ClientRoutes<{ orgs: "get" | "metadata" | "capabilities" | "appTeamsScope"; apps: "create" }>,
  source: AppSource,
  name: string,
  org: string,
  passkey: () => PasskeyProvider,
  onInstall?: () => void,
): Promise<{ appId: string; org: string }> {
  await finishAppOrg(client, org, source, passkey, { mark: false });
  onInstall?.();
  return createWorkspace(client, source, name, org, passkey);
}

// ── members ──────────────────────────────────────────────────────────────────

/** The parts of `GET /orgs/{org}` the screens read. */
export interface OrgMembers {
  /** account -> `owner` | `admin` | `member` | `guest`. */
  roles: Map<string, string>;
  /** account -> the name they set for the org, where one is set. */
  names: Map<string, string>;
  /** Who has this app in the org, in org order: its app team's people, else the org's (no guest once it has app teams). */
  people: string[];
  /** The org keeps its apps apart and this one has its team: an invite gives Sylence only. */
  appOnly: boolean;
}

export async function readMembers(
  client: ClientRoutes<{ orgs: "get" }>,
  org: string,
  source: AppSource | null = null,
): Promise<OrgMembers> {
  const o = (await client.orgs.get({ org })) as Record<string, unknown>;
  const pkg = sourcePackage(source);
  const members = (o.members ?? {}) as Record<string, string>;
  const meta = (o.memberMetadata ?? {}) as Record<string, unknown>;
  const names = new Map<string, string>();
  for (const [account, value] of Object.entries(meta)) {
    const name = (value as { name?: unknown } | null)?.name;
    if (typeof name === "string" && name.trim()) names.set(account, name.trim());
  }
  return {
    roles: new Map(Object.entries(members)),
    names,
    people: appPeople(o as AppOrgView, pkg),
    appOnly: isAppOnly(o as AppOrgView, pkg),
  };
}

/** Publishes the name `account` goes by across the org (org member metadata). */
export async function publishName(
  client: ClientRoutes<{ orgs: "memberMetadata" }>,
  org: string,
  account: string,
  name: string,
): Promise<void> {
  await client.orgs.memberMetadata({ org, account, metadata: { name } });
}

/** Where a name was saved: the workspaces whose org took it, and those whose org refused. */
export interface SavedName {
  saved: string[];
  failed: string[];
}

/**
 * Sets `account`'s name in every org that holds one of their Sylence
 * workspaces (the open one's org included even if the list can't be read),
 * and remembers it in this browser for the next workspace they create.
 * Answers the workspace names on each side.
 */
export async function saveNameToWorkspaces(
  client: OrgNameClient & ClientRoutes<{ apps: "list" }>,
  source: AppSource,
  account: string,
  name: string,
  openOrg: { org: string | null; name: string | null },
): Promise<SavedName> {
  const clean = name.trim();
  const rows = await listWorkspaces(client, source).catch(() => [] as WorkspaceRow[]);
  const byOrg = new Map<string, string[]>();
  if (openOrg.org) byOrg.set(openOrg.org, []);
  for (const row of rows) {
    if (row.org) byOrg.set(row.org, [...(byOrg.get(row.org) ?? []), row.name || "Unnamed workspace"]);
  }
  if (openOrg.org && byOrg.get(openOrg.org)?.length === 0) byOrg.set(openOrg.org, [openOrg.name || "this workspace"]);
  const result: SavedName = { saved: [], failed: [] };
  await Promise.all(
    [...byOrg].map(([org, workspaces]) =>
      setOrgName(client, org, account, clean).then(
        () => result.saved.push(...workspaces),
        () => result.failed.push(...workspaces),
      ),
    ),
  );
  rememberLastUsedName(clean);
  result.saved.sort((a, b) => a.localeCompare(b));
  result.failed.sort((a, b) => a.localeCompare(b));
  return result;
}

// ── invitations ──────────────────────────────────────────────────────────────

/**
 * The page an invitation link opens (the shared invite dialog adds the token),
 * landing in `workspace`. It also names `org`: the token does not say which org
 * it is for until it is redeemed, and redeeming spends it, so the link carries
 * the org for the app to tell an existing member "you are already in" without
 * spending a use.
 *
 * The link stays under the served `/{version}/` root until every cluster's
 * served-host redirect keeps the query string (core's served-redirect fix).
 */
export function inviteLinkBase(workspace: string, org: string, location: Pick<Location, "href"> = window.location): string {
  const url = new URL(location.href);
  return sharedInviteLinkBase({ org, extra: { workspace }, root: nodeBasename(url, "/"), origin: url.origin });
}

/** This app's pending invite (`@calimero-apps/connect`), with the workspace its link lands in. */
export const invites = createInviteStore("mero-sylence", { keep: ["workspace"] });

/** The workspace (app instance) a pending invite's link lands in, when it names one. */
export function inviteWorkspace(invite: PendingInvite | null): string | null {
  return invite?.extra.workspace ?? null;
}

const LEGACY_PENDING = "mero-sylence:pending-invite";

/**
 * Moves an invite an earlier build stored under its own key into the shared
 * store, so a link opened before the upgrade still joins after it.
 */
export function migrateLegacyInvite(store: KeyValueStorage | null = storage(), into: InviteStore = invites): void {
  try {
    const raw = store?.getItem(LEGACY_PENDING);
    if (!raw) return;
    store?.removeItem(LEGACY_PENDING);
    const old = JSON.parse(raw) as { token?: unknown; workspace?: unknown; org?: unknown };
    if (typeof old.token !== "string" || !old.token) return;
    into.put({
      token: old.token,
      org: typeof old.org === "string" && old.org ? old.org : null,
      team: null,
      doc: null,
      route: null,
      extra: typeof old.workspace === "string" && old.workspace ? { workspace: old.workspace } : {},
    });
  } catch {
    /* unreadable: nothing to move */
  }
}

function storage(): KeyValueStorage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** The invite link someone pasted, if it is one: an http(s) URL carrying an invite token. */
export function inviteUrl(text: string): URL | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const hashQuery = new URLSearchParams(url.hash.includes("?") ? url.hash.slice(url.hash.indexOf("?") + 1) : url.hash.replace(/^#/, ""));
  return url.searchParams.get(INVITE_PARAMS.token) || hashQuery.get(INVITE_PARAMS.token) ? url : null;
}
