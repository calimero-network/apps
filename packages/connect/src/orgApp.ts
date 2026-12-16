/**
 * An org app's workspace: the one module every app that keeps its people in
 * an organization calls to create one, add itself to one, invite, list its
 * people, remove someone and leave. `scripts/check-org-app-module.py` fails
 * CI when an org app calls `createOrg`, `scopeApps`/`createAppTeam`,
 * `invite`, `removeMember` or `removeTeamMember` itself.
 *
 * Each app gets its own **app team** in the organization ({@link ./appTeams},
 * core#4890), and the organization's mode decides what its screens mean:
 *
 * - `legacy` (no app team; also a node without app-team routes, and an app
 *   run from a raw bundle under `pnpm dev:local`, which has no package): the
 *   org is the app's, organization access, as before app teams.
 * - `standalone` (open app teams): every app is everyone's in the org. A new
 *   org is made this way, and it stays open however many apps it holds
 *   until an admin keeps the apps apart in Calimero Home. Invites, Remove and
 *   Leave are the organization's, as in legacy.
 * - `shared` (closed app teams, "keep apps apart"): an invite gives this app
 *   only, its member list is its team, and Remove and Leave take someone out
 *   of this app, never out of the organization.
 *
 * A team made from here is open (`shared: false`) unless the org is shared
 * already, where it is closed like the others; `shared` is always passed,
 * because core closes every team on its own once an org holds two.
 *
 * A session bound to the app's frontend ({@link ./consent}) may not create an
 * organization, invite, join, remove a member or leave: each of those sends
 * the person to the node's consent page, and the promise never settles while
 * the page unloads. On return the app calls `resumeAppConsent`. An unbound
 * session (the cluster's own page, a dev node) calls the routes, as before.
 */
import { passkeyConfirm, type CalimeroClient, type OrgMode, type PasskeyProvider } from "@calimero-network/mero-js";

import { NoAppTeamError, appTeamMembers, appTeamOf, appTeams, createAppTeam, inviteToApp } from "./appTeams";
import { goToConsent, isFrontendBound, type ConsentClient, type ConsentOptions, type MaybeMe } from "./consent";
import type { Grant } from "./grants";
import { joinedOrg, type OrgAccessView, type OrgTeamView } from "./invite";
import { markOrgFor } from "./orgs";
import type { AppSource } from "./target";
import type { ClientRoutes } from "./routes";
import { readOrg } from "./coreLists";

/** A passkey provider, or what makes one per prompt (`passkey()` in most apps). */
export type PasskeyLike = PasskeyProvider | (() => PasskeyProvider);

function provider(passkey: PasskeyLike): PasskeyProvider {
  return typeof passkey === "function" ? passkey() : passkey;
}

const ADMIN = new Set(["owner", "admin"]);

/** How a function sends the person to the consent page on a session bound to the app's frontend. */
export interface BoundOptions {
  /** The consent page's options (`returnTo`, the app's `confirm` dialog, its own `data`). */
  consent?: ConsentOptions;
  /** Whether the session is bound (default: asked of `/auth/me` once per client). */
  bound?: boolean;
}

/** A client for a function that may go to the consent page: it says who it is and opens the page. */
type Bindable = MaybeMe & ConsentClient;

// ── reading an org ──────────────────────────────────────────────────────────

/** The package an app runs from; `null` for a raw bundle (`pnpm dev:local`), which has no app team. */
export function sourcePackage(source: AppSource | null | undefined): string | null {
  if (!source || typeof source === "string") return null;
  return source.package || null;
}

/** `getOrg` as this module reads it: the access view, the org's mode, each team's metadata. */
export interface AppOrgView extends OrgAccessView {
  mode?: unknown;
  teams?: Record<string, (OrgTeamView & { metadata?: unknown }) | undefined>;
}

/** The org's mode as `getOrg` gives it; `null` on a node that does not say (no app teams there). */
export function orgModeOf(view: Pick<AppOrgView, "mode">): OrgMode | null {
  const mode = view.mode;
  return mode === "legacy" || mode === "standalone" || mode === "shared" ? mode : null;
}

/** Whether the org has app teams (`standalone` or `shared`): a guest then reaches no organization-access app. */
function moded(mode: OrgMode | null): boolean {
  return mode === "standalone" || mode === "shared";
}

/**
 * `pkg`'s app team in a `getOrg` view: the top-level team whose
 * `metadata.app.package` is `pkg`. `null` without a package, without one, or
 * for a closed team the caller does not see.
 */
export function appTeamIdIn(view: AppOrgView, pkg: string | null): string | null {
  if (!pkg) return null;
  for (const [id, team] of Object.entries(view.teams ?? {})) {
    if (!team || team.parent) continue;
    const app = (team.metadata as { app?: { package?: unknown } } | null | undefined)?.app;
    if (app?.package === pkg) return id;
  }
  return null;
}

/**
 * Who has `pkg` in this org, in org order: its app team
 * ({@link appTeamMembers}). In an org with app teams where the caller sees
 * no team of the package's, nobody (the caller included): core shows a closed
 * team only to its members and the org's admins, so the team is closed to
 * them (someone Calimero Home took out of the app), or the app has none there
 * yet; reading every org member there kept that person in an app they had
 * lost (#819). Without app teams (legacy, an older node, no package), every
 * org member, except a guest once the org has app teams. What an app's member
 * list shows.
 */
export function appPeople(view: AppOrgView, pkg: string | null): string[] {
  const mode = orgModeOf(view);
  const team = appTeamIdIn(view, pkg);
  if (team) return appTeamMembers(view, team, mode);
  if (pkg && moded(mode)) return [];
  return Object.entries(view.members ?? {})
    .filter(([, role]) => !(role === "guest" && moded(mode)))
    .map(([account]) => account);
}

/**
 * Whether `pkg` keeps its own people in this org: the org is `shared` (an
 * admin keeps its apps apart) and the app has its team there. An invite then
 * gives this app only, and Remove and Leave are this app's, not the org's.
 */
export function isAppOnly(view: AppOrgView, pkg: string | null): boolean {
  return orgModeOf(view) === "shared" && appTeamIdIn(view, pkg) !== null;
}

/** The line an invite dialog shows when its link gives `appName` only ({@link AppInviteToken.appOnly}). */
export function appOnlyInviteNote(appName: string): string {
  return `Invites to ${appName} only: this organization's other apps are managed in Calimero Home.`;
}

// ── creating a workspace, adding the app to an org ──────────────────────────

/**
 * Gives `source`'s package its app team in `org` (core `ScopeApps`; owner or
 * admin, one passkey): open, unless the org is shared already. `null` under
 * a raw bundle. Throws what the node answers (declined, an older node).
 */
export async function adoptAppTeam(
  client: ClientRoutes<{ orgs: "get" | "appTeamsScope" }>,
  org: string,
  source: AppSource | null | undefined,
  passkey: PasskeyLike,
): Promise<string | null> {
  const pkg = sourcePackage(source);
  if (!pkg) return null;
  const view = (await readOrg(client, org)) as AppOrgView;
  const made = await createAppTeam(client, org, pkg, provider(passkey), { shared: orgModeOf(view) === "shared" });
  return made.teamId;
}

export interface CreateAppOrgOptions extends BoundOptions {
  /** The org's default capabilities for members (a passkey step-up); absent: the node's default. */
  capabilities?: number;
  /** Mark the org as made for this app, so it is listed before it holds an instance (default true). */
  mark?: boolean;
}

/** What {@link createAppOrg} made. */
export interface CreatedAppOrg {
  orgId: string;
  /** The app's open team; `null` when it was not made (declined, an older node, a raw bundle): a legacy org. */
  teamId: string | null;
  /** Why the member defaults were not set (a declined passkey), `null` when they were or none were asked. */
  capabilitiesError: unknown;
}

/**
 * A new workspace for `source`'s app: `createOrg`, marked as made for the
 * app, its member defaults, and the app's own team, open (standalone).
 * Neither later step fails the workspace: declined defaults come back as
 * `capabilitiesError`, and without a team (declined, a node without app-team
 * routes, a raw bundle) the org is a legacy one, as every org was before.
 *
 * On a session bound to the app's frontend this is the consent page's
 * `createOrg`, which makes the app's team in the same step; the promise never
 * settles while the page unloads, and `resumeAppConsent` answers the
 * {@link CreatedAppOrg} on return (member defaults then need their own
 * approval: its `capabilitiesError` is a `ConsentNeededError`).
 */
export async function createAppOrg(
  client: ClientRoutes<{ orgs: "create" | "get" | "metadata" | "capabilities" | "appTeamsScope" }> & Bindable,
  name: string,
  source: AppSource | null | undefined,
  passkey: PasskeyLike,
  options: CreateAppOrgOptions = {},
): Promise<CreatedAppOrg> {
  if (await isFrontendBound(client, options.bound)) {
    return goToConsent(
      client,
      {
        kind: "createOrg",
        name,
        source: source ?? null,
        ...(options.capabilities !== undefined ? { capabilities: options.capabilities } : {}),
      },
      options.consent,
    );
  }
  const orgId = (await client.orgs.create({ name })).orgId;
  return finishAppOrg(client, orgId, source, passkey, options);
}

/** Whether the session was opened on an app's frontend (core binds it to that package); `false` when it cannot say. */
export async function isAppBound(client: object): Promise<boolean> {
  try {
    const me = (await (client as ClientRoutes<{ auth: "me" }>).auth.me()) as { app?: unknown };
    return typeof me.app === "string" && me.app !== "";
  } catch {
    return false;
  }
}

/**
 * What follows an org's creation, for an org made elsewhere (the node's consent
 * page): the mark, the member defaults and the app's team, as {@link createAppOrg}.
 * A package-bound session skips the member defaults (core cannot take them in
 * the consent) and reads the app's team, which the consent page made, rather
 * than making it.
 */
export async function finishAppOrg(
  client: ClientRoutes<{ orgs: "get" | "metadata" | "capabilities" | "appTeamsScope" }>,
  orgId: string,
  source: AppSource | null | undefined,
  passkey: PasskeyLike,
  options: CreateAppOrgOptions = {},
): Promise<CreatedAppOrg> {
  if (source && options.mark !== false) await markOrgFor(client, orgId, source);
  const bound = await isAppBound(client);
  let capabilitiesError: unknown = null;
  if (options.capabilities !== undefined && !bound) {
    try {
      await client.orgs.capabilities(
        { org: orgId, capabilities: options.capabilities },
        { confirm: passkeyConfirm(provider(passkey)) },
      );
    } catch (e) {
      capabilitiesError = e ?? new Error("member defaults not set");
    }
  }
  let teamId: string | null = null;
  try {
    const pkg = sourcePackage(source);
    teamId = bound
      ? pkg
        ? ((await appTeamOf(client as unknown as ClientRoutes<{ orgs: "appTeamList" }>, orgId, pkg))?.team?.teamId ?? null)
        : null
      : await adoptAppTeam(client, orgId, source, passkey);
  } catch (e) {
    console.warn("createAppOrg: the app's team was not made; the org is a legacy one", e);
  }
  return { orgId, teamId, capabilitiesError };
}

/** Thrown by {@link orgWideAccess}: the org's apps have teams, this one has none, and only an owner or admin may add it. */
export class AppTeamAdminError extends Error {
  readonly package: string;
  constructor(pkg: string, appName: string) {
    super(`Only this organization's owners and admins can add ${appName} to it.`);
    this.name = "AppTeamAdminError";
    this.package = pkg;
  }
}

/**
 * The one grant of an org-wide instance ({@link ./grants}): the app's team,
 * or (no app team) the whole org. An instance's grants are `[access]`.
 */
export type OrgWideAccess = Extract<Grant, { kind: "team" | "org" }>;

/**
 * The way in for a new org-wide instance of `source` in `org`, which is
 * also how the app is added to an existing org: its app team where it has
 * one. An org whose apps have teams but none for this one gets it first, in
 * the org's mode (open unless shared), which only an owner or admin may do
 * ({@link AppTeamAdminError} for anyone else, before anything is made). A
 * legacy org, a node that does not say, or a raw bundle keeps organization
 * access: moving a legacy org onto app teams is an admin's choice in
 * Calimero Home, never forced from an app.
 */
export async function orgWideAccess(
  client: Pick<CalimeroClient, "session"> & ClientRoutes<{ orgs: "get" | "appTeamsScope" }>,
  org: string,
  source: AppSource | null | undefined,
  passkey: PasskeyLike,
  appName: string,
): Promise<OrgWideAccess> {
  const pkg = sourcePackage(source);
  if (!pkg) return { kind: "org" };
  const view = (await readOrg(client, org)) as AppOrgView;
  const team = appTeamIdIn(view, pkg);
  if (team) return { kind: "team", team };
  if (!moded(orgModeOf(view))) return { kind: "org" };
  const account = client.session?.accountId ?? "";
  if (!ADMIN.has(view.members?.[account] ?? "")) throw new AppTeamAdminError(pkg, appName);
  const made = await createAppTeam(client, org, pkg, provider(passkey), { shared: orgModeOf(view) === "shared" });
  return { kind: "team", team: made.teamId };
}

/**
 * `createApp`'s options for a new org-wide instance ({@link orgWideAccess}):
 * `{ org, grants: [team] }` on the app's team, and `{ org }` alone where that
 * is organization access, exactly what an app sent before app teams (core
 * grants an instance the organization when it is given no `grants`), so a
 * legacy org is unchanged. Spread into `client.apps.create` or
 * {@link createApp}.
 */
export async function orgInstanceOptions(
  client: Pick<CalimeroClient, "session"> & ClientRoutes<{ orgs: "get" | "appTeamsScope" }>,
  org: string,
  source: AppSource | null | undefined,
  passkey: PasskeyLike,
  appName: string,
): Promise<{ org: string; grants?: Grant[] }> {
  const access = await orgWideAccess(client, org, source, passkey, appName);
  return access.kind === "team" ? { org, grants: [access] } : { org };
}

// ── invites ─────────────────────────────────────────────────────────────────

/** What {@link appInvite} made. */
export interface AppInviteToken {
  token: string;
  /** The link gives this app only: it names the app team of a `shared` org. */
  appOnly: boolean;
}

/**
 * An invite into `org` as a member for `source`'s app, naming its app team
 * (`inviteToApp`), so in a shared org it gives this app and no other. The
 * org-wide invite where the org has no app teams (legacy, an older node) or
 * under a raw bundle; in an org with app teams but none for this app it is
 * refused (`NoAppTeamError`) rather than widened to the whole org. `teams` adds more (a private vault's or folder's team).
 *
 * On a session bound to the app's frontend it is the consent page's
 * `createInvite`; `resumeAppConsent` answers the token on return.
 */
export async function appInvite(
  client: ClientRoutes<{ orgs: "appTeamList" | "inviteCreate" }> & Bindable,
  org: string,
  source: AppSource | null | undefined,
  passkey: PasskeyLike,
  options: { teams?: string[]; ttlSecs?: number; uses?: number } & BoundOptions = {},
): Promise<AppInviteToken> {
  const pkg = sourcePackage(source);
  const extra: { ttlSecs?: number; uses?: number } = {};
  if (options.ttlSecs !== undefined) extra.ttlSecs = options.ttlSecs;
  if (options.uses !== undefined) extra.uses = options.uses;
  const bound = await isFrontendBound(client, options.bound);
  if (!pkg && bound) {
    return goToConsent(
      client,
      { kind: "createInvite", org, role: "member", teams: options.teams ?? [], ...extra, appTeams: [], mode: null, appOnly: false },
      options.consent,
    );
  }
  if (!pkg) {
    const { token } = await client.orgs.inviteCreate(
      { org, role: "member", teams: options.teams ?? [], ...extra },
      { confirm: passkeyConfirm(provider(passkey)) },
    );
    return { token, appOnly: false };
  }
  const made = await inviteToApp(client, org, pkg, {
    passkey: provider(passkey),
    ...(options.teams?.length ? { teams: options.teams } : {}),
    ...extra,
    bound,
    ...(options.consent ? { consent: options.consent } : {}),
  });
  return { token: made.token, appOnly: made.mode === "shared" && made.teams.length > 0 };
}

/** What {@link acceptAppInvite} joined. */
export interface AcceptedInvite {
  /** The org joined, when the node named it. */
  org: string | null;
  /** The node's answer to the redemption. */
  redeemed: unknown;
}

/**
 * The signed-in account joins the org `token` invites to (`redeemInvite`).
 * On a session bound to the app's frontend it is the consent page's
 * `acceptInvite`; `resumeAppConsent` answers the org joined on return. `org`
 * (what the link named) is kept with the intent for the app's own use.
 */
export async function acceptAppInvite(
  client: ClientRoutes<{ orgs: "inviteRedeem" }> & Bindable,
  token: string,
  options: BoundOptions & { org?: string | null } = {},
): Promise<AcceptedInvite> {
  if (await isFrontendBound(client, options.bound)) {
    return goToConsent(client, { kind: "acceptInvite", token, org: options.org ?? null }, options.consent);
  }
  const redeemed = await client.orgs.inviteRedeem({ token });
  return { org: joinedOrg(redeemed), redeemed };
}

/**
 * The app team(s) an invite to `source`'s app names, for the shared invite
 * dialog's `teams`: `[]` (an org-wide invite) in a legacy org, on an older
 * node or under a raw bundle; refused ({@link NoAppTeamError}) where the org
 * has app teams but none for this app. `appOnly` as in {@link AppInviteToken}.
 */
export async function appInviteTeams(
  client: ClientRoutes<{ orgs: "appTeamList" }>,
  org: string,
  source: AppSource | null | undefined,
): Promise<{ teams: string[]; appOnly: boolean }> {
  const pkg = sourcePackage(source);
  const answer = pkg ? await appTeams(client, org) : null;
  if (!pkg || !answer || answer.appTeams.length === 0) return { teams: [], appOnly: false };
  const team = answer.appTeams.find((t) => t.package === pkg);
  if (!team) throw new NoAppTeamError(pkg);
  return { teams: [team.teamId], appOnly: answer.mode === "shared" };
}

// ── removing and leaving ────────────────────────────────────────────────────

export interface RemoveFromAppOptions extends BoundOptions {
  /**
   * The app's private lists in the org (a private vault's or folder's team)
   * to take the person off too, in a shared org. Each is tried on its own:
   * one the remover may not change is left as it is.
   */
  privateTeams?: (view: AppOrgView) => string[];
}

/**
 * Takes `account` out of `source`'s app in `org`. In a shared org where the
 * app has its team, that is this app only: off its team, and off the private
 * lists `options.privateTeams` names that the remover may change; the
 * organization and its other apps are Calimero Home's. Anywhere else
 * (standalone and legacy: the org is everyone's apps) it is out of the
 * organization, as before. Answers which it was.
 *
 * Out of the organization, on a session bound to the app's frontend, is the
 * consent page's `removeMember` (`leaveOrg` for the signed-in account). The
 * app-only path (its team, rows below it) is the app's own, done here.
 */
export async function removeFromApp(
  client: ClientRoutes<{ orgs: "get" | "teamRemoveMember" | "removeMember" }> & Bindable,
  org: string,
  source: AppSource | null | undefined,
  account: string,
  passkey: PasskeyLike,
  options: RemoveFromAppOptions = {},
): Promise<"app" | "org"> {
  const pkg = sourcePackage(source);
  const view = pkg ? ((await readOrg(client, org)) as AppOrgView) : null;
  const team = view && isAppOnly(view, pkg) ? appTeamIdIn(view, pkg) : null;
  if (!view || !team) {
    if (await isFrontendBound(client, options.bound)) {
      const self = client.session?.accountId;
      return goToConsent(
        client,
        account === self ? { kind: "leaveOrg", org } : { kind: "removeMember", org, account },
        options.consent,
      );
    }
    await client.orgs.removeMember({ org, account }, { confirm: passkeyConfirm(provider(passkey)) });
    return "org";
  }
  if (account in (view.teams?.[team]?.members ?? {})) {
    await client.orgs.teamRemoveMember({ org, team, account }, { confirm: passkeyConfirm(provider(passkey)) });
  }
  for (const sub of options.privateTeams?.(view) ?? []) {
    if (sub === team || !(account in (view.teams?.[sub]?.members ?? {}))) continue;
    await client.orgs
      .teamRemoveMember({ org, team: sub, account }, { confirm: passkeyConfirm(provider(passkey)) })
      .catch((e: unknown) => {
        console.warn(`removeFromApp: ${sub} still lists ${account}`, e);
      });
  }
  return "app";
}

/**
 * Takes `account` off one of the app's private lists in `org` (a private
 * folder's or vault's team), approved with `passkey`. An app team is refused:
 * taking someone out of an app is {@link removeFromApp}, which knows the
 * org's mode.
 */
export async function removeFromPrivateTeam(
  client: ClientRoutes<{ orgs: "get" | "teamRemoveMember" }>,
  org: string,
  team: string,
  account: string,
  passkey: PasskeyLike,
): Promise<void> {
  const view = (await readOrg(client, org)) as AppOrgView;
  const meta = view.teams?.[team]?.metadata as { app?: { package?: unknown } } | null | undefined;
  if (!view.teams?.[team]?.parent && meta?.app?.package) {
    throw new Error("an app's team is left through removeFromApp, which knows the organization's mode");
  }
  await client.orgs.teamRemoveMember({ org, team, account }, { confirm: passkeyConfirm(provider(passkey)) });
}

/**
 * Takes `account` off `source`'s app team in `org`, whatever the org's mode,
 * and leaves them in the organization (core drops their rows on the teams
 * below it too). For an app that keeps its people on its team in a
 * standalone org as well, where {@link removeFromApp} takes them out of the
 * organization. A team call, which a session bound to the app's frontend may
 * make (a passkey step-up). Throws when the app has no team in `org`.
 */
export async function removeFromAppTeam(
  client: ClientRoutes<{ orgs: "get" | "teamRemoveMember" }>,
  org: string,
  source: AppSource | null | undefined,
  account: string,
  passkey: PasskeyLike,
): Promise<void> {
  const view = (await readOrg(client, org)) as AppOrgView;
  const team = appTeamIdIn(view, sourcePackage(source));
  if (!team) throw new Error("this app has no team in the organization");
  // Also without a row of their own: in an open team someone is in through the
  // org, and the node keeps them out once taken off.
  await client.orgs.teamRemoveMember({ org, team, account }, { confirm: passkeyConfirm(provider(passkey)) });
}

/** What {@link leaveApp} did. */
export interface LeftApp {
  /** `app`: off this app's team only (a shared org); `org`: out of the organization. */
  left: "app" | "org";
  /** After leaving the app, the account is in no app team of the org: offer {@link leaveOrg}. */
  lastApp: boolean;
}

/**
 * The signed-in account leaves `source`'s app in `org`. In a shared org
 * (apps kept apart) where the app has its team, that is this app's team only
 * (and the private lists `options.privateTeams` names); when it was their
 * last app there, `lastApp` says so, for the app to offer {@link leaveOrg}.
 * In standalone and legacy orgs it is leaving the organization, as before.
 */
export async function leaveApp(
  client: Pick<CalimeroClient, "session"> &
    ClientRoutes<{ orgs: "get" | "appTeamList" | "teamRemoveMember" | "removeMember" }> &
    Bindable,
  org: string,
  source: AppSource | null | undefined,
  passkey: PasskeyLike,
  options: RemoveFromAppOptions & { self?: string } = {},
): Promise<LeftApp> {
  const self = options.self ?? client.session?.accountId;
  if (!self) throw new Error("Sign in to leave.");
  const left = await removeFromApp(client, org, source, self, passkey, {
    ...(options.privateTeams ? { privateTeams: options.privateTeams } : {}),
    ...(options.consent ? { consent: options.consent } : {}),
    ...(options.bound !== undefined ? { bound: options.bound } : {}),
  });
  if (left === "org") return { left, lastApp: false };
  const after = await appTeams(client, org).catch(() => null);
  return { left, lastApp: !!after && !after.appTeams.some((t) => t.member) };
}

/**
 * The signed-in account leaves `org` altogether (every app in it). On a
 * session bound to the app's frontend it is the consent page's `leaveOrg`.
 */
export async function leaveOrg(
  client: Pick<CalimeroClient, "session"> & ClientRoutes<{ orgs: "removeMember" }> & Bindable,
  org: string,
  passkey: PasskeyLike,
  self: string | undefined = client.session?.accountId,
  options: BoundOptions = {},
): Promise<void> {
  if (!self) throw new Error("Sign in to leave.");
  if (await isFrontendBound(client, options.bound)) {
    return goToConsent(client, { kind: "leaveOrg", org }, options.consent);
  }
  await client.orgs.removeMember({ org, account: self }, { confirm: passkeyConfirm(provider(passkey)) });
}
