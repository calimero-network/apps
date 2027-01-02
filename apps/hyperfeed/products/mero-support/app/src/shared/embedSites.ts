// The websites that show the widget from the desk's signed package: the owner's half of core's
// embedding (`PUT /apps/{app}/embed-sites`), and what the widget's frame does with that list.
// https://calimero-network.github.io/core/build/guides/frontends/#pages-other-websites-may-frame
//
// The release marks `widget/*` as pages other websites may frame (`frontend-embed` in
// logic/Cargo.toml). The node then serves them on the desk's own route,
// `/app/{desk}/widget/frame.html`, with `frame-ancestors 'self' <the listed websites>`, while the
// desk's owner or an admin listed websites and the organization allows embedding. Below cluster
// version 1.0.13 the node refuses the list (`409 FEATURE_NOT_ACTIVE`) and frames nothing, and
// the widget's frame comes from a host of its own, as before (src/desk/embed.ts).
//
// Pure logic, unit-tested in embedSites.test.ts.

/** The most websites a desk lists (core's `MAX_EMBED_SITES`; a wildcard counts as one). */
export const MAX_EMBED_SITES = 16;

/** The longest origin the node takes (`calimero_bundle::MAX_CONNECT_ORIGIN_BYTES`). */
const MAX_SITE_BYTES = 8 + 2 + 253;

/** A loopback origin over plain HTTP, which only the devserver takes (its demo website). */
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/;

/**
 * What a person typed, as the node would want it: trimmed, lower case, without a trailing `/`.
 * Everything else (a port, a path, `http://`) is left for {@link embedSiteProblem} to refuse.
 */
export function normalizeSite(typed: string): string {
  return typed.trim().toLowerCase().replace(/\/$/, "");
}

/**
 * Why `site` cannot be one of the desk's websites, or `null` when it can. The node's own rule
 * (`calimero_bundle::is_connect_origin`): `https://` and a DNS name of two labels or more, its
 * leftmost label optionally `*` (every subdomain), lower case, with no port or path, and a
 * top-level label that is not a number; so `*` alone is refused. `loopback` also takes
 * `http://127.0.0.1:PORT` and `http://localhost:PORT`, which only the devserver accepts.
 */
export function embedSiteProblem(site: string, { loopback = false }: { loopback?: boolean } = {}): string | null {
  if (loopback && LOOPBACK.test(site)) return null;
  if (!site.startsWith("https://")) return "starts with https://";
  if (site.length > MAX_SITE_BYTES) return "is too long";
  let host = site.slice("https://".length);
  if (host.startsWith("*.")) host = host.slice(2);
  const labels = host.split(".");
  if (labels.length < 2) return "is a domain name, like https://shop.example.com or https://*.example.com";
  if (/^\d+$/.test(labels[labels.length - 1]!)) return "is a domain name, not an IP address";
  const bad = labels.find((l) => l.length === 0 || l.length > 63 || l.startsWith("-") || l.endsWith("-") || !/^[a-z0-9-]+$/.test(l));
  if (bad !== undefined) return "is a domain name, with no port or path (* only as the whole first label)";
  return null;
}

/** One refusal of a list, as the console shows it next to the field. */
export interface SitesProblem {
  /** The site refused, or `null` for the list as a whole (too many). */
  site: string | null;
  message: string;
}

/**
 * Why the list cannot be the desk's websites, or `null` when the node should take it: at most
 * {@link MAX_EMBED_SITES} (`TOO_MANY_EMBED_SITES`), each one valid and none twice
 * (`BAD_EMBED_SITE`). The node judges it again; its answer is the one that counts.
 */
export function embedSitesProblem(sites: string[], opts: { loopback?: boolean } = {}): SitesProblem | null {
  if (sites.length > MAX_EMBED_SITES) return { site: null, message: `List at most ${MAX_EMBED_SITES} websites (a wildcard counts as one).` };
  const seen = new Set<string>();
  for (const site of sites) {
    const why = embedSiteProblem(site, opts);
    if (why) return { site, message: `${site} ${why}.` };
    if (seen.has(site)) return { site, message: `${site} is listed twice.` };
    seen.add(site);
  }
  return null;
}

/** The lines of the field, as a list the node takes: each normalized, empty lines dropped. */
export function sitesOf(text: string): string[] {
  return text.split(/[\n,]/).map(normalizeSite).filter(Boolean);
}

/**
 * Whether `origin` (a `MessageEvent`'s) is one of `sites`: the same origin, or for
 * `https://*.example.com` an `https://` origin on a subdomain of `example.com` (not
 * `example.com` itself, as `frame-ancestors` reads it).
 */
export function siteListed(sites: readonly string[], origin: string): boolean {
  return sites.some((s) => {
    if (!s.startsWith("https://*.")) return s === origin;
    const suffix = s.slice("https://*".length); // ".example.com"
    return origin.startsWith("https://") && origin.endsWith(suffix) && origin.length > "https://".length + suffix.length
      && !origin.slice("https://".length).includes(":");
  });
}

/**
 * Where the frame is: on the desk's own route of the package's host (`/app/{desk}/widget/…`, the
 * page the release marks), with the desk; or anywhere else (the widget's own host, the fallback),
 * `null`.
 */
export function packageFrameDesk(pathname: string): string | null {
  const m = /^\/app\/([^/]+)\/widget\/[^/]+$/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

/** What the frame keeps of the page that frames it. */
export interface ParentPin {
  /**
   * Whether to act on a message: from the frame's own parent window, and from an origin the desk
   * lists. The first such message names the parent's origin, which every later one must match.
   */
  accept(e: Pick<MessageEvent, "source" | "origin">): Promise<boolean>;
  /** The parent's origin to post to, once a message from it was accepted; `null` before. */
  target(): string | null;
}

/**
 * The frame's trust in its parent, on the package's route: the desk's websites come from the node
 * (`/app/{desk}/.well-known/calimero.json`'s `embedSites`, same origin), never from the page that
 * frames it. A frame takes messages from any window, and the browser does not check who sent
 * one, so it answers only its own parent, only on a listed origin, and posts to that origin alone.
 */
export function parentPin(sites: Promise<readonly string[]>, parent: unknown): ParentPin {
  let origin: string | null = null;
  return {
    async accept(e) {
      if (e.source !== parent || !e.origin) return false;
      if (origin !== null) return e.origin === origin;
      const listed = siteListed(await sites.catch(() => []), e.origin);
      if (listed && origin === null) origin = e.origin;
      return listed && e.origin === origin;
    },
    target: () => origin,
  };
}

/**
 * The desk's websites as the node lists them for the frame: `embedSites` of the instance's
 * well-known file, left out while none may frame it.
 */
export async function listedSites(desk: string, fetcher: typeof fetch = (i, o) => fetch(i, o)): Promise<string[]> {
  const r = await fetcher(`/app/${encodeURIComponent(desk)}/.well-known/calimero.json`, { headers: { accept: "application/json" } });
  if (!r.ok) return [];
  const w = (await r.json().catch(() => null)) as { embedSites?: unknown } | null;
  return Array.isArray(w?.embedSites) ? w.embedSites.filter((s): s is string => typeof s === "string") : [];
}

/** The desk's websites as `GET /apps/{app}/embed-sites` answers, and the organization's switch. */
export interface EmbedSites {
  sites: string[];
  allowEmbedding: boolean;
}

/** A refusal as mero-js, the devserver and backend.js's `wrap` raise them. */
interface Refusal {
  status?: number;
  code?: string;
}

/**
 * Whether the cluster cannot keep the desk's websites yet: `409 FEATURE_NOT_ACTIVE` below cluster
 * version 1.0.13, or a node without the route at all (`404`, `405`; core before it).
 */
export function embedSitesUnsupported(e: unknown): boolean {
  const { status, code } = (e ?? {}) as Refusal;
  return code === "FEATURE_NOT_ACTIVE" || status === 404 || status === 405 || status === 501;
}

/** What the console says when the cluster cannot frame the package's widget yet. */
export const EMBED_SITES_UNSUPPORTED =
  "This cluster doesn't serve the widget from the desk's package yet (it needs cluster version 1.0.13): websites load it from the widget's own host, as before.";

/** What the console says while the organization has embedding switched off. */
export const EMBEDDING_OFF =
  "Your organization has switched embedding off: no website shows the widget from the desk's package, whatever is listed here, until an admin turns it back on.";

/**
 * Whether websites load the widget from the desk's signed package: the console knows the
 * package's host (the node serves it, or the devserver stands in), websites are listed and the
 * organization allows embedding. Otherwise the embed code keeps loading the widget from its own
 * host (the fallback).
 */
export function framesFromPackage(onPackageHost: boolean, sites: EmbedSites | null): boolean {
  return onPackageHost && !!sites && sites.allowEmbedding && sites.sites.length > 0;
}

/**
 * The fallback frame's trust, on the widget's own host (below cluster version 1.0.13): the
 * website the loader names in the frame's `host` query, as before. Any website can name itself
 * there; what keeps a visitor's conversations apart is the browser partitioning the frame's
 * storage by the top-level site, not this check.
 */
export function hostPin(host: string | null, parent: unknown): ParentPin {
  return {
    accept: async (e) => e.source === parent && (!host || e.origin === host),
    target: () => host,
  };
}
