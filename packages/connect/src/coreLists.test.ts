import { describe, expect, it, vi } from "vitest";
import { CalimeroError } from "@calimero-network/mero-js";

import {
  CURSOR,
  listAliases,
  listApiKeys,
  listAppPublicLinks,
  listApps,
  listOrgInvites,
  listPackages,
  readAll,
  readAppTeams,
  readAppsReport,
  readOrg,
  readPackage,
  refusal,
  refusalError,
  routeGet,
} from "./coreLists";

type Obj = Record<string, unknown>;

/** A transport answering each `GET` from `answers` by `path?query`, recording what it was asked. */
function transport(answers: Record<string, { status?: number; body: unknown }>) {
  const asked: string[] = [];
  const exchange = vi.fn(async (_method: string, path: string, options: { query?: Record<string, string[]> } = {}) => {
    const query = new URLSearchParams();
    for (const [k, vs] of Object.entries(options.query ?? {})) for (const v of vs) query.append(k, v);
    const key = query.size ? `${path}?${query}` : path;
    asked.push(key);
    const answer = answers[key];
    if (!answer) return new Response(JSON.stringify({ status: 404, error: "NOT_FOUND", message: key }), { status: 404 });
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  });
  return { transport: { exchange } as never, asked };
}

/**
 * One list route, its old key and its old page parameter, the generated method
 * it is first read through, and how its reader is called and answers.
 */
interface Case {
  name: string;
  group: string;
  method: string;
  /** The path the route client is asked for a later page, as the transport sees it. */
  path: string;
  legacy: string;
  /** An old-shape answer's list, from the entries (a map for some). */
  legacyOf?: (entries: Obj[]) => unknown;
  /** The query the generated method is given for a page after `next`, on an old node. */
  oldAsk: (next: string) => Obj;
  read: (client: never) => Promise<unknown>;
  entriesOf: (answer: unknown) => unknown[];
  /** Fields of the first page an answer keeps. */
  extra?: Obj;
  entry: (n: number) => Obj;
}

const plain = (answer: unknown) => answer as unknown[];
const entry = (key: string) => (n: number) => ({ [key]: `${key}-${n}` });

const CASES: Case[] = [
  {
    name: "listApps",
    group: "apps",
    method: "list",
    path: "apps",
    legacy: "apps",
    oldAsk: (after) => ({ package: "p", after }),
    read: (c) => listApps(c, { package: "p" }),
    entriesOf: plain,
    entry: entry("appId"),
  },
  {
    name: "listOrgInvites",
    group: "orgs",
    method: "inviteList",
    path: "orgs/org-1/invites",
    legacy: "invites",
    oldAsk: () => ({ org: "org-1" }),
    read: (c) => listOrgInvites(c, "org-1"),
    entriesOf: plain,
    entry: entry("inviteKey"),
  },
  {
    name: "readAppTeams",
    group: "orgs",
    method: "appTeamList",
    path: "orgs/org-1/app-teams",
    legacy: "appTeams",
    oldAsk: () => ({ org: "org-1" }),
    read: (c) => readAppTeams(c, "org-1"),
    entriesOf: (a) => (a as { appTeams: unknown[] }).appTeams,
    extra: { mode: "shared" },
    entry: entry("teamId"),
  },
  {
    name: "listAppPublicLinks",
    group: "apps",
    method: "publicLinkList",
    path: "apps/app-1/public-links",
    legacy: "links",
    oldAsk: () => ({ app: "app-1" }),
    read: (c) => listAppPublicLinks(c, "app-1"),
    entriesOf: plain,
    entry: entry("linkId"),
  },
  {
    name: "readAppsReport (an org)",
    group: "orgs",
    method: "apps",
    path: "orgs/org-1/apps",
    legacy: "apps",
    oldAsk: (after) => ({ org: "org-1", after }),
    read: (c) => readAppsReport(c, "org-1"),
    entriesOf: (a) => (a as { apps: unknown[] }).apps,
    extra: { scope: { kind: "org", org: "org-1" } },
    entry: entry("app"),
  },
  {
    name: "readAppsReport (the account's own)",
    group: "auth",
    method: "accountApps",
    path: "auth/apps",
    legacy: "apps",
    oldAsk: (after) => ({ after }),
    read: (c) => readAppsReport(c, null),
    entriesOf: (a) => (a as { apps: unknown[] }).apps,
    extra: { scope: { kind: "account" } },
    entry: entry("app"),
  },
  {
    name: "listPackages",
    group: "packages",
    method: "list",
    path: "packages",
    legacy: "packages",
    oldAsk: () => ({}),
    read: (c) => listPackages(c),
    entriesOf: plain,
    entry: entry("package"),
  },
  {
    name: "readPackage",
    group: "packages",
    method: "get",
    path: "packages/p",
    legacy: "versions",
    oldAsk: () => ({ package: "p" }),
    read: (c) => readPackage(c, "p"),
    entriesOf: (a) => (a as { versions: unknown[] }).versions,
    extra: { latest: "1.0.0" },
    entry: entry("version"),
  },
  {
    name: "listApiKeys",
    group: "auth",
    method: "apikeyList",
    path: "auth/apikeys",
    legacy: "keys",
    oldAsk: () => ({}),
    read: (c) => listApiKeys(c),
    entriesOf: plain,
    entry: entry("keyId"),
  },
  {
    name: "listAliases",
    group: "auth",
    method: "aliasList",
    path: "auth/aliases",
    legacy: "aliases",
    legacyOf: (entries) => Object.fromEntries(entries.map((e) => [e.alias, e.appId])),
    oldAsk: () => ({}),
    read: (c) => listAliases(c),
    entriesOf: plain,
    entry: (n) => ({ alias: `alias-${n}`, appId: `app-${n}` }),
  },
];

/** A fake client: `pages` are what its generated method answers, in order; `answers` what its transport does. */
function fakeClient(c: Case, pages: unknown[], answers: Record<string, { status?: number; body: unknown }> = {}) {
  const generated = vi.fn(async (_query?: unknown) => pages.shift());
  const { transport: t, asked } = transport(answers);
  const client = { [c.group]: { [c.method]: generated }, transport: t };
  return { client: client as never, generated, asked };
}

describe.each(CASES)("$name", (c) => {
  const [a, b] = [c.entry(1), c.entry(2)];
  const old = (entries: Obj[]) => (c.legacyOf ? c.legacyOf(entries) : entries);

  it("reads an old-shape answer's two pages by the old parameter, through the generated method", async () => {
    const { client, generated, asked } = fakeClient(c, [
      { ...c.extra, [c.legacy]: old([a]), next: "after-1" },
      { ...c.extra, [c.legacy]: old([b]), next: null },
    ]);
    const answer = await c.read(client);
    expect(c.entriesOf(answer)).toEqual([a, b]);
    expect(generated).toHaveBeenCalledTimes(2);
    expect(generated.mock.calls[1]?.[0]).toMatchObject(c.oldAsk("after-1"));
    expect(asked).toEqual([]);
    if (c.extra) expect(answer).toMatchObject(c.extra);
  });

  it("reads a new-shape answer's two pages, the second by cursor through the route client", async () => {
    const { client, generated, asked } = fakeClient(c, [{ ...c.extra, items: [a], next: "c-1" }], {
      [`${c.path}?${CURSOR}=c-1`]: { body: { ...c.extra, items: [b], next: null } },
      [`${c.path}?package=p&${CURSOR}=c-1`]: { body: { items: [b], next: null } },
    });
    const answer = await c.read(client);
    expect(c.entriesOf(answer)).toEqual([a, b]);
    expect(generated).toHaveBeenCalledTimes(1);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`${CURSOR}=c-1`);
    if (c.extra) expect(answer).toMatchObject(c.extra);
    expect(answer).not.toHaveProperty("items");
  });
});

describe("readAll", () => {
  const route = (first: () => Promise<unknown>) => ({ path: "/apps", legacy: "apps", first });

  it("refuses a node that repeats a cursor instead of looping", async () => {
    const { transport: t } = transport({ "apps?cursor=c-1": { body: { items: [{}], next: "c-1" } } });
    await expect(readAll({ transport: t }, route(async () => ({ items: [{}], next: "c-1" })))).rejects.toThrow(/repeated a page cursor/);
  });

  it("stops at the page cap and says it stopped", async () => {
    let n = 0;
    const first = async () => ({ apps: [n], next: `after-${(n += 1)}` });
    const read = await readAll({}, route(first), { maxPages: 3 });
    expect(read.items).toEqual([0, 1, 2]);
    expect(read.truncated).toBe(true);
  });

  it("cannot ask for a new-shape page without a transport", async () => {
    await expect(readAll({}, route(async () => ({ items: [], next: "c-1" })))).rejects.toThrow(/no transport/);
  });
});

describe("readOrg", () => {
  const base = { orgId: "org-1", name: "Org", teams: { t1: { name: "T1" } }, metadata: { x: 1 } };

  it("merges an old-shape view's pages of people and teams, by membersAfter and teamsAfter", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        ...base,
        members: { a: "owner" },
        capabilities: { a: 1 },
        memberMetadata: { a: { name: "A" } },
        allApps: ["a"],
        nextMembersAfter: "a",
        nextTeamsAfter: "t1",
      })
      .mockResolvedValueOnce({
        ...base,
        teams: { t2: { name: "T2" } },
        members: { b: "member" },
        capabilities: { b: 2 },
        memberMetadata: { b: { name: "B" } },
        allApps: ["b"],
        nextMembersAfter: null,
        nextTeamsAfter: null,
      });
    const view = (await readOrg({ orgs: { get } } as never, "org-1")) as Obj;
    expect(get.mock.calls[1]?.[0]).toEqual({ org: "org-1", membersAfter: "a", teamsAfter: "t1" });
    expect(view.members).toEqual({ a: "owner", b: "member" });
    expect(view.capabilities).toEqual({ a: 1, b: 2 });
    expect(view.memberMetadata).toEqual({ a: { name: "A" }, b: { name: "B" } });
    expect(view.allApps).toEqual(["a", "b"]);
    expect(view.teams).toEqual({ t1: { name: "T1" }, t2: { name: "T2" } });
    expect(view).not.toHaveProperty("nextMembersAfter");
  });

  it("merges a new-shape view's pages of people by cursor, the caller's own row on each kept once", async () => {
    const get = vi.fn().mockResolvedValueOnce({ ...base, members: { me: "admin", a: "member" }, allApps: ["me", "a"], next: "c-1" });
    const { transport: t, asked } = transport({
      "orgs/org-1?cursor=c-1": { body: { ...base, members: { me: "admin", b: "member" }, allApps: ["me", "b"], next: null } },
    });
    const view = (await readOrg({ orgs: { get }, transport: t } as never, "org-1")) as Obj;
    expect(get).toHaveBeenCalledTimes(1);
    expect(asked).toEqual(["orgs/org-1?cursor=c-1"]);
    expect(view.members).toEqual({ me: "admin", a: "member", b: "member" });
    expect(view.allApps).toEqual(["me", "a", "b"]);
    expect(view.teams).toEqual(base.teams);
    expect(view).not.toHaveProperty("next");
  });

  it("is the one view when it is the only page, in either shape", async () => {
    const old = { ...base, members: { a: "owner" } };
    expect(await readOrg({ orgs: { get: async () => old } } as never, "org-1")).toEqual(old);
    expect(await readOrg({ orgs: { get: async () => ({ ...old, next: null }) } } as never, "org-1")).toEqual(old);
  });
});

describe("refusals", () => {
  const OLD = { error: { code: "busy", message: "try again", details: { n: 1 } } };
  const NEW = { status: 409, error: "busy", message: "try again", details: { n: 1 } };

  it("reads both envelopes as the same refusal", () => {
    expect(refusal(OLD)).toEqual({ code: "busy", message: "try again", details: { n: 1 } });
    expect(refusal(NEW)).toEqual(refusal(OLD));
    expect(refusal("down").code).toBeNull();
    expect(refusal({ message: "no code" }).code).toBeNull();
  });

  it("maps both envelopes to the same typed error", () => {
    const [a, b] = [refusalError(409, OLD), refusalError(409, NEW)];
    expect(a).toBeInstanceOf(CalimeroError);
    expect([a.status, a.code, a.message]).toEqual([b.status, b.code, b.message]);
    expect(a.code).toBe("busy");
  });

  it("throws a refused later page as the same typed error, whichever envelope the node used", async () => {
    const codes: string[] = [];
    for (const body of [OLD, NEW]) {
      const { transport: t } = transport({ "apps?cursor=c-1": { status: 409, body } });
      const error = await routeGet({ transport: t }, "/apps", undefined, { cursor: "c-1" }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CalimeroError);
      codes.push(`${(error as CalimeroError).status} ${(error as CalimeroError).code}`);
    }
    expect(codes).toEqual(["409 busy", "409 busy"]);
  });
});
