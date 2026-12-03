import { passkeyConfirm, type CalimeroClient, type ConsentRequest, type PasskeyProvider } from "@calimero-network/mero-js";
import {
  appConsentIntent,
  boundApp,
  forgetAppConsentIntent,
  goToConsent,
  isFrontendBound,
  leaveApp,
  refusedOnFrontend,
  removeFromApp,
  resumeAppConsent,
  sourcePackage,
  type AppSource,
  type ClientRoutes,
  type ConsentOptions,
  type LeftApp,
  type MaybeMe,
} from "@calimero-apps/connect";

import { listInstances, listOrgs, type WorkspaceRow } from "./orgs";

/**
 * Managing a workspace's people: an organization role, removing someone, and
 * leaving. The same paths Chat takes. A session opened on Sylence's own
 * frontend may not change the organization itself, so a role change goes
 * through the node's consent page there; removing and leaving go through
 * connect's app path, which picks the app's team or the consent page.
 */

/** The roles a manager can give here. The owner stays the owner. */
export type ManagedRole = "admin" | "member";

/** What a change did: done now, or the person was sent to the node's consent page. */
export type Outcome = "done" | "consent";

function returnTo(): string {
  return `${window.location.origin}${window.location.pathname}${window.location.hash}`;
}

async function roleOnConsentPage(client: CalimeroClient, org: string, account: string, role: ManagedRole): Promise<Outcome> {
  const request: ConsentRequest = { kind: "setMemberRole", subject: { org, account, role }, returnTo: returnTo() };
  await client.openConsentPage(request);
  return "consent";
}

/** Gives `account` the organization role `role` (owners and admins; one passkey). */
export async function setOrgRole(
  client: CalimeroClient,
  org: string,
  account: string,
  role: ManagedRole,
  passkey: () => PasskeyProvider,
): Promise<Outcome> {
  if (await isFrontendBound(client).catch(() => false)) return roleOnConsentPage(client, org, account, role);
  try {
    await client.orgs.setMember({ org, account, role }, { confirm: passkeyConfirm(passkey()) });
    return "done";
  } catch (e) {
    if (refusedOnFrontend(e)) return roleOnConsentPage(client, org, account, role);
    throw e;
  }
}

/** Takes `account` out of this workspace: off Sylence's team, or out of the organization where it has none. */
export async function removeMember(
  client: CalimeroClient,
  org: string,
  source: AppSource,
  account: string,
  passkey: () => PasskeyProvider,
): Promise<void> {
  await removeFromApp(client, org, source, account, passkey());
}

/** The signed-in account leaves the workspace. */
export async function leaveWorkspace(
  client: CalimeroClient,
  org: string,
  source: AppSource,
  passkey: () => PasskeyProvider,
): Promise<LeftApp> {
  return leaveApp(client, org, source, passkey());
}

/** What a role is called on screen. */
export function roleName(role: string | undefined): string {
  if (role === "owner") return "Owner";
  if (role === "admin") return "Admin";
  if (role === "guest") return "Guest";
  return "Member";
}

/** Owners and admins manage people. */
export function canManage(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Deletes a workspace: this app instance and everything in it, for everyone
 * (core's `DELETE /apps/{app}`: its owner or an admin of its organization).
 * The organization and its other apps stay. Only on an unbound session (a dev
 * node's origin): the node refuses it to a session opened on Sylence's own
 * page ({@link workspaceDeletion}).
 */
export async function deleteWorkspace(client: Pick<CalimeroClient, "apps">, appId: string): Promise<void> {
  await client.apps.delete({ app: appId });
}

/** Whether `account` may delete `workspace`: its owner, or an owner or admin of its organization. */
export function canDeleteWorkspace(workspace: { owner: string }, account: string, orgRole: string | undefined): boolean {
  return workspace.owner === account || canManage(orgRole);
}

// ── deleting from Sylence's own page ─────────────────────────────────────────

/**
 * How a workspace can be deleted from here.
 *
 * A session opened on Sylence's served page is bound to Sylence, and the node
 * refuses it `DELETE /apps/{app}`. What it can do is ask the node's consent
 * page to delete an organization (`deleteOrg`, its owner only), which takes
 * the organization's apps with it. A workspace made here lives in its own
 * organization ({@link ./orgs}), so where that organization holds this one
 * instance and nothing else, deleting the organization is deleting the
 * workspace. Anything else is done on the cluster's page (Calimero Home).
 *
 * - `direct`: an unbound session (a dev node's origin), `DELETE /apps/{app}`;
 * - `org`: its organization `org` goes with it, through the consent page;
 * - `elsewhere`: not from here: the organization holds other apps or
 *   workspaces (`shared`), the person is not its owner (`notOwner`), or the
 *   workspace has no organization (`noOrg`).
 */
export type WorkspaceDeletion =
  | { how: "direct" }
  | { how: "org"; org: string; orgName: string }
  | { how: "elsewhere"; why: "shared" | "notOwner" | "noOrg"; org: string | null; orgName: string };

/** What {@link workspaceDeletion} reads: who the session is, Sylence's instances, the org's teams. */
export type DeletionClient = MaybeMe & ClientRoutes<{ auth: "me"; apps: "list"; orgs: "get" }>;

/** Top-level teams of `view` that belong to an app other than `pkg` (app teams name their package). */
function otherAppTeams(view: unknown, pkg: string | null): number {
  const teams = ((view as { teams?: Record<string, unknown> } | null)?.teams ?? {}) as Record<
    string,
    { parent?: unknown; metadata?: { app?: { package?: unknown } } | null } | null | undefined
  >;
  let n = 0;
  for (const team of Object.values(teams)) {
    if (!team || team.parent) continue;
    const owner = team.metadata?.app?.package;
    if (typeof owner === "string" && owner && owner !== pkg) n++;
  }
  return n;
}

/**
 * How `workspace` can be deleted from this session ({@link WorkspaceDeletion}).
 *
 * A bound session lists Sylence's instances only, so the organization's other
 * apps are seen through its app teams (an owner sees every team) and its mode:
 * one that keeps its apps apart (`shared`) holds more than Sylence. The node's
 * consent page names every app it deletes before the person approves.
 */
export async function workspaceDeletion(
  client: DeletionClient,
  source: AppSource,
  workspace: Pick<WorkspaceRow, "appId" | "org">,
): Promise<WorkspaceDeletion> {
  const bound = await boundApp(client).catch(() => null);
  if (!bound) return { how: "direct" };
  const org = workspace.org;
  if (!org) return { how: "elsewhere", why: "noOrg", org: null, orgName: "" };
  const mine = (await listOrgs(client)).find((o) => o.orgId === org);
  const orgName = mine?.name || org;
  if (mine?.role !== "owner") return { how: "elsewhere", why: "notOwner", org, orgName };
  const [instances, view] = await Promise.all([listInstances(client, source), client.orgs.get({ org })]);
  const siblings = instances.filter((a) => a.org === org && a.appId !== workspace.appId).length;
  const mode = (view as { mode?: unknown } | null)?.mode;
  const pkg = sourcePackage(source) ?? bound;
  if (siblings > 0 || mode === "shared" || otherAppTeams(view, pkg) > 0) {
    return { how: "elsewhere", why: "shared", org, orgName };
  }
  return { how: "org", org, orgName };
}

/** What the app keeps with the `deleteOrg` intent, to say on return what went. */
interface DeleteData {
  appId: string;
  name: string;
  orgName: string;
}

/**
 * Sends the person to the node's consent page to delete `workspace`'s
 * organization, and with it the workspace ({@link workspaceDeletion}'s `org`).
 * The page unloads; {@link finishWorkspaceDeletion} reads the answer on return.
 */
export function deleteWorkspaceOrg(
  client: Parameters<typeof goToConsent>[0],
  workspace: { appId: string; name: string },
  plan: { org: string; orgName: string },
  options: ConsentOptions = {},
): Promise<void> {
  const data: DeleteData = { appId: workspace.appId, name: workspace.name, orgName: plan.orgName };
  return goToConsent<void>(client, { kind: "deleteOrg", org: plan.org }, { ...options, data });
}

/** Whether this tab is back from the consent page with a workspace deletion to finish. */
export function pendingWorkspaceDeletion(): boolean {
  return appConsentIntent()?.kind === "deleteOrg";
}

/** What came of a workspace deletion approved (or not) on the consent page. */
export interface DeletionReturn {
  approved: boolean;
  /** The workspace asked about, `null` when this tab kept no intent for it. */
  appId: string | null;
  /** What to show. */
  message: string;
}

const finishing = new WeakMap<object, Promise<DeletionReturn | null>>();

/**
 * On load, after the consent page: whether the organization (and with it the
 * workspace) was deleted, read from the node for the request this tab sent.
 * `null` when this tab has no deletion waiting. Asked once per client.
 */
export function finishWorkspaceDeletion(client: Pick<CalimeroClient, "resumeConsent">): Promise<DeletionReturn | null> {
  const known = finishing.get(client);
  if (known) return known;
  const run = (async (): Promise<DeletionReturn | null> => {
    if (!pendingWorkspaceDeletion()) return null;
    let back: Awaited<ReturnType<typeof resumeAppConsent>>;
    try {
      back = await resumeAppConsent(client);
    } catch {
      forgetAppConsentIntent();
      return { approved: false, appId: null, message: "This approval did not come from a request made here. Nothing was deleted." };
    }
    if (!back || back.kind !== "deleteOrg") return null;
    const data = (back.intent?.data ?? {}) as Partial<DeleteData>;
    const name = data.name?.trim() || "The workspace";
    const appId = typeof data.appId === "string" ? data.appId : null;
    if (!back.approved) return { approved: false, appId, message: `Not approved. ${name} was not deleted.` };
    const org = data.orgName ? ` and its organization “${data.orgName}”` : " and its organization";
    return { approved: true, appId, message: `${name === "The workspace" ? name : `“${name}”`}${org} were deleted.` };
  })();
  finishing.set(client, run);
  return run;
}
