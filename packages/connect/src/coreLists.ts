/**
 * Core's list answers and refusals, in both shapes a node may give.
 *
 * A node now answers every list as `{ items, next }`, pages it with
 * `?cursor=<next>&limit=`, and refuses with `{ status, error, message, details? }`.
 * A node before that named each list by its own key (`apps`, `invites`,
 * `appTeams`, ...), paged the few lists it paged with `?after=<next>`
 * (`GET /orgs/{org}`: `membersAfter` / `teamsAfter`), and its sealed channel
 * refused with `{ error: { code, message } }`. A cluster upgrades one node at a
 * time and an app pins a released mero-js, so every read here takes both: each
 * answer says which shape it is (`items` present or not) and the next page is
 * asked for in that answer's own shape, never by a release number.
 *
 * The first page goes through mero-js's generated method, as before. The
 * pinned generated methods do not send `cursor`, so a page after a new-shape
 * answer goes through mero-js's route client (`createRouteClient`) over the
 * client's own transport, the same sealed channel and session. A page after an
 * old-shape answer goes through the generated method with the old parameter.
 */
import {
  createRouteClient,
  errorFrom,
  type AppInfo,
  type AppTeams,
  type AppsReport,
  type CalimeroError,
  type OrgInvite,
  type Routes,
  type RouteTransport,
} from "@calimero-network/mero-js";

import type { ClientRoutes } from "./routes";

/** The list field of a new-shape answer. */
export const ITEMS = "items";
/** The cursor of the next page in a new-shape answer (`null` on the last). */
export const NEXT = "next";
/** The query parameter a new-shape node pages by. */
export const CURSOR = "cursor";
/** The query parameter most old-shape lists that paged were paged by. */
export const AFTER = "after";
/** Pages one read follows before it stops and says so (`truncated`): a guard against a node that never ends. */
export const MAX_PAGES = 50;

/** A page's query: the route's own parameters and the page's cursor. */
export type PageQuery = Record<string, string | number | boolean | undefined>;

/**
 * Where a later new-shape page is asked: a client's transport, read when one
 * is needed. Every `CalimeroClient` has one; the readers' client types leave it
 * out, so a client typed by the generated methods it calls fits them.
 */
export interface RouteHost {
  readonly transport?: RouteTransport;
}

/** One list route. */
export interface ListRoute {
  /** The route's path as core's API names it (`/orgs/{org}/invites`). */
  path: string;
  /** The path's parameters (`{ org }`). */
  params?: Record<string, string>;
  /** Query parameters sent on every page. */
  query?: PageQuery;
  /** The list's key in an old-shape answer (`invites`). */
  legacy: string;
  /** The old-shape page parameter (default {@link AFTER}). */
  legacyParam?: string;
  /** An old-shape answer kept the list as a map: the two fields each entry is read as (`['alias', 'appId']`). */
  pair?: readonly [string, string];
  /** The generated method for the route, given a page's query. */
  first: (query: PageQuery) => Promise<unknown>;
}

type Obj = Record<string, unknown>;

const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether `page` is in the `{ items, next }` shape. */
export function isPaged(page: unknown): boolean {
  return isObject(page) && ITEMS in page;
}

/** A page's entries: `items`, else the old key `legacy` (a map read as entries by `pair`). */
export function itemsOf<T = unknown>(page: unknown, legacy: string, pair?: readonly [string, string]): T[] {
  if (!isObject(page)) return [];
  const found = isPaged(page) ? page[ITEMS] : page[legacy];
  if (pair && isObject(found)) return Object.entries(found).map(([k, v]) => ({ [pair[0]]: k, [pair[1]]: v }) as T);
  return Array.isArray(found) ? (found as T[]) : [];
}

/**
 * The query asking for the page after `page`, in `page`'s own shape:
 * `{ cursor }`, or `{ [legacyParam]: next }` for an old answer; `null` on the last.
 */
export function nextQuery(page: unknown, legacyParam: string = AFTER): PageQuery | null {
  const next = isObject(page) ? page[NEXT] : null;
  if (next === null || next === undefined || next === "") return null;
  return { [isPaged(page) ? CURSOR : legacyParam]: String(next) };
}

/** A node's refusal, read from either envelope. */
export interface Refusal {
  /** The node's code; `null` when the body is not a refusal. */
  code: string | null;
  message: string;
  details?: unknown;
}

/**
 * `{ code, message, details }` of a refusal in either envelope:
 * `{ status, error: '<code>', message, details? }` or `{ error: { code, message, details? } }`.
 */
export function refusal(body: unknown): Refusal {
  if (!isObject(body)) return { code: null, message: typeof body === "string" ? body : "" };
  const inner = isObject(body.error) ? body.error : null;
  const from = inner ?? body;
  const code = inner ? inner.code : body.error;
  return {
    code: typeof code === "string" && code ? code : null,
    message: typeof from.message === "string" ? from.message : "",
    ...(from.details === undefined ? {} : { details: from.details }),
  };
}

/** A refused answer as mero-js's typed error, its envelope read in either shape. */
export function refusalError(status: number, body: unknown, retryAfter: string | null = null): CalimeroError {
  const { code, message, details } = refusal(body);
  return errorFrom(status, { ...(code ? { error: code } : {}), message, ...(details === undefined ? {} : { details }) }, retryAfter);
}

/**
 * `GET path` (its `{param}`s from `params`) with `query`, through mero-js's
 * route client over `host`'s transport: a page the pinned generated method
 * would not ask for (`cursor`).
 */
export async function routeGet(host: unknown, path: string, params: Record<string, string> | undefined, query: PageQuery): Promise<unknown> {
  const transport = (host as RouteHost | null)?.transport;
  if (!transport) throw new Error(`no transport to ask the node for the next page of ${path}`);
  // The path is a route of core's API, named at run time; the route client takes any of them.
  const get = createRouteClient(transport).GET as unknown as (
    path: string,
    init: { params: { path: Record<string, string>; query: PageQuery } },
  ) => Promise<{ data?: unknown; error?: unknown; response: Response }>;
  const { data, error, response } = await get(path, { params: { path: params ?? {}, query } });
  if (!response.ok) throw refusalError(response.status, error, response.headers.get("retry-after"));
  return data ?? {};
}

/**
 * One page of `route`: `ask` is the previous page's {@link nextQuery}, `null`
 * for the first. Answers its entries, the query for the page after it (`null`
 * on the last) and the page as the node gave it.
 */
export async function readPage<T = unknown>(
  host: unknown,
  route: ListRoute,
  ask: PageQuery | null = null,
): Promise<{ items: T[]; next: PageQuery | null; page: unknown }> {
  const query = { ...(route.query ?? {}), ...(ask ?? {}) };
  const page = (ask && CURSOR in ask ? await routeGet(host, route.path, route.params, query) : await route.first(query)) ?? {};
  return { items: itemsOf<T>(page, route.legacy, route.pair), next: nextQuery(page, route.legacyParam), page };
}

/** The one cursor value of a page query, to tell a repeat. */
const tokenOf = (ask: PageQuery) => JSON.stringify(Object.entries(ask).sort(([a], [b]) => a.localeCompare(b)));

/**
 * Every entry of `route`, page by page, each page asked in the previous
 * answer's shape: `last` is the last page as the node gave it (for its other
 * fields), `truncated` that pages remained past `maxPages`. A node that
 * repeats a cursor is an error, not a loop.
 */
export async function readAll<T = unknown>(
  host: unknown,
  route: ListRoute,
  { maxPages = MAX_PAGES }: { maxPages?: number } = {},
): Promise<{ items: T[]; last: unknown; truncated: boolean }> {
  const items: T[] = [];
  const seen = new Set<string>();
  let ask: PageQuery | null = null;
  for (let pages = 1; ; pages += 1) {
    const { items: some, next, page }: { items: T[]; next: PageQuery | null; page: unknown } = await readPage<T>(host, route, ask);
    items.push(...some);
    if (!next || pages >= maxPages) return { items, last: page, truncated: Boolean(next) };
    const token = tokenOf(next);
    if (seen.has(token)) throw new Error(`the node repeated a page cursor of ${route.path}`);
    seen.add(token);
    ask = next;
  }
}

/**
 * Every page of `route` as an old-shape answer: the last page's other fields,
 * every entry under `route.legacy`, and `truncated: true` when pages remained.
 */
export async function readList<T extends object>(host: unknown, route: ListRoute): Promise<T> {
  const { items, last, truncated } = await readAll(host, route);
  const rest = Object.fromEntries(Object.entries(isObject(last) ? last : {}).filter(([k]) => k !== ITEMS && k !== NEXT));
  return { ...rest, [route.legacy]: items, ...(truncated ? { truncated } : {}) } as T;
}

// ── the reads the apps make ─────────────────────────────────────────────────

/** `GET /apps`: every instance the account reaches (`query`: `package`, `bundle`). */
export async function listApps(
  client: ClientRoutes<{ apps: "list" }>,
  query: { package?: string; bundle?: string } = {},
): Promise<AppInfo[]> {
  const q = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== ""));
  const route: ListRoute = { path: "/apps", query: q, legacy: "apps", first: (ask) => client.apps.list(ask as typeof query) };
  return (await readAll<AppInfo>(client, route)).items;
}

/** `GET /orgs/{org}/invites`: the organization's open invites. */
export async function listOrgInvites(client: ClientRoutes<{ orgs: "inviteList" }>, org: string): Promise<OrgInvite[]> {
  const route: ListRoute = { path: "/orgs/{org}/invites", params: { org }, legacy: "invites", first: () => client.orgs.inviteList({ org }) };
  return (await readAll<OrgInvite>(client, route)).items;
}

/** `GET /orgs/{org}/app-teams`: the org's mode and every app team, as `{ mode, appTeams }`. */
export function readAppTeams(client: ClientRoutes<{ orgs: "appTeamList" }>, org: string): Promise<AppTeams> {
  return readList<AppTeams>(client, {
    path: "/orgs/{org}/app-teams",
    params: { org },
    legacy: "appTeams",
    first: () => client.orgs.appTeamList({ org }),
  });
}

/** One public link of an instance as `GET /apps/{app}/public-links` lists it. */
export type PublicLinkEntry = Awaited<ReturnType<Routes["apps"]["publicLinkList"]>>["links"][number];

/** `GET /apps/{app}/public-links`: the instance's public links. */
export async function listAppPublicLinks(
  client: ClientRoutes<{ apps: "publicLinkList" }>,
  app: string,
): Promise<PublicLinkEntry[]> {
  const route: ListRoute = { path: "/apps/{app}/public-links", params: { app }, legacy: "links", first: () => client.apps.publicLinkList({ app }) };
  return (await readAll<PublicLinkEntry>(client, route)).items;
}

/** The client {@link readAppsReport} reads through. */
export type AppsReportClient = ClientRoutes<{ auth: "accountApps"; orgs: "apps" }>;

/**
 * Every page of a scope's apps report (`GET /orgs/{org}/apps`, or with `org`
 * `null` the account's own, `GET /auth/apps`), every app under `apps`.
 */
export async function readAppsReport(client: AppsReportClient, org: string | null): Promise<AppsReport> {
  const route: ListRoute =
    org === null
      ? { path: "/auth/apps", legacy: "apps", first: (ask) => client.auth.accountApps(ask) }
      : { path: "/orgs/{org}/apps", params: { org }, legacy: "apps", first: (ask) => client.orgs.apps({ org, ...ask }) };
  return { ...(await readList<AppsReport>(client, route)), next: null };
}

/** `GET /packages`: the packages installed on the cluster. */
export type PackageEntry = Awaited<ReturnType<Routes["packages"]["list"]>>["packages"][number];

/** `GET /packages`: every package installed on the cluster. */
export async function listPackages(client: ClientRoutes<{ packages: "list" }>): Promise<PackageEntry[]> {
  return (await readAll<PackageEntry>(client, { path: "/packages", legacy: "packages", first: () => client.packages.list() })).items;
}

/** `GET /packages/{package}`: the package and every release of it, under `versions`. */
export function readPackage(
  client: ClientRoutes<{ packages: "get" }>,
  pkg: string,
): Promise<Awaited<ReturnType<Routes["packages"]["get"]>>> {
  return readList(client, { path: "/packages/{package}", params: { package: pkg }, legacy: "versions", first: () => client.packages.get({ package: pkg }) });
}

/** One API key of the account. */
export type ApiKeyEntry = Awaited<ReturnType<Routes["auth"]["apikeyList"]>>["keys"][number];

/** `GET /auth/apikeys`: the account's API keys. */
export async function listApiKeys(client: ClientRoutes<{ auth: "apikeyList" }>): Promise<ApiKeyEntry[]> {
  return (await readAll<ApiKeyEntry>(client, { path: "/auth/apikeys", legacy: "keys", first: () => client.auth.apikeyList() })).items;
}

/** One alias of the account and the instance it names. */
export interface AliasEntry {
  alias: string;
  appId: string;
}

/** `GET /auth/aliases`: the account's aliases (an old answer's `{ alias: appId }` map read as entries). */
export async function listAliases(client: ClientRoutes<{ auth: "aliasList" }>): Promise<AliasEntry[]> {
  const route: ListRoute = { path: "/auth/aliases", legacy: "aliases", pair: ["alias", "appId"], first: () => client.auth.aliasList() };
  return (await readAll<AliasEntry>(client, route)).items;
}

// ── the organization view ───────────────────────────────────────────────────

/** `GET /orgs/{org}`, as the generated method answers it. */
export type OrgRecord = Awaited<ReturnType<Routes["orgs"]["get"]>>;

/** The fields of `GET /orgs/{org}` paged by account, kept by account across pages. */
const ORG_PAGED_MAPS = ["members", "capabilities", "memberMetadata"] as const;
/** The lists of `GET /orgs/{org}` paged by account, joined across pages. */
const ORG_PAGED_LISTS = ["allApps"] as const;
/** Teams: whole on every new-shape page; an old-shape node paged them by id (`teamsAfter`). */
const ORG_TEAMS = "teams";
/** An old-shape node's cursors of the org view's next pages, and the parameters they are sent as. */
const ORG_LEGACY_CURSORS = [
  ["nextMembersAfter", "membersAfter"],
  ["nextTeamsAfter", "teamsAfter"],
] as const;

/**
 * The query for the page of `GET /orgs/{org}` after `page`, in its own shape:
 * `{ cursor }` from `next`, or an old node's `membersAfter` / `teamsAfter`
 * from `nextMembersAfter` / `nextTeamsAfter`; `null` on the last.
 */
export function orgNextQuery(page: unknown): PageQuery | null {
  if (!isObject(page)) return null;
  if (NEXT in page) return page[NEXT] ? { [CURSOR]: String(page[NEXT]) } : null;
  const ask: PageQuery = {};
  for (const [from, param] of ORG_LEGACY_CURSORS) if (page[from]) ask[param] = String(page[from]);
  return Object.keys(ask).length ? ask : null;
}

/** `page`'s people and teams added to `into`. */
function mergeOrgPage(into: Obj, page: Obj): void {
  for (const field of [...ORG_PAGED_MAPS, ORG_TEAMS]) {
    if (isObject(page[field])) into[field] = { ...(isObject(into[field]) ? into[field] : {}), ...page[field] };
  }
  for (const field of ORG_PAGED_LISTS) {
    if (!Array.isArray(page[field])) continue;
    const had = Array.isArray(into[field]) ? (into[field] as unknown[]) : [];
    into[field] = [...had, ...(page[field] as unknown[]).filter((a) => !had.includes(a))];
  }
}

/**
 * `GET /orgs/{org}` with every page of its people (and of its teams, on an
 * old node) merged into one view, the paging fields left out; `truncated:
 * true` when pages remained past {@link MAX_PAGES}.
 */
export async function readOrg(client: ClientRoutes<{ orgs: "get" }>, org: string): Promise<OrgRecord> {
  const first = (await client.orgs.get({ org })) as unknown;
  if (!isObject(first)) return first as OrgRecord;
  const view: Obj = { ...first };
  const seen = new Set<string>();
  let page: unknown = first;
  let pages = 1;
  for (let ask = orgNextQuery(page); ask; ask = orgNextQuery(page)) {
    if (pages >= MAX_PAGES) {
      view.truncated = true;
      break;
    }
    const token = tokenOf(ask);
    if (seen.has(token)) throw new Error("the node repeated a page cursor of /orgs/{org}");
    seen.add(token);
    page = CURSOR in ask ? await routeGet(client, "/orgs/{org}", { org }, ask) : await client.orgs.get({ org, ...ask });
    pages += 1;
    if (isObject(page)) mergeOrgPage(view, page);
  }
  delete view[NEXT];
  for (const [from] of ORG_LEGACY_CURSORS) delete view[from];
  return view as OrgRecord;
}
