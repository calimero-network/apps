/**
 * Where Calimero Cloud serves Sylence' page: `https://{label}.apps.calimero.network/{version}/`.
 * `label` is the unpadded lowercase base32 of SHA-256("calimero.app-host.v1\0" + package),
 * as core's `app_host::label` and packages/connect `appLabel` (checked against it in tests).
 */
export const PACKAGE = "com.calimero.sylence";
export const APPS_DOMAIN = "apps.calimero.network";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

export function base32(bytes: Uint8Array): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = ((acc << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(acc << (5 - bits)) & 31];
  return out;
}

export async function appLabel(pkg: string, crypto: Crypto = globalThis.crypto): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`calimero.app-host.v1\0${pkg}`));
  return base32(new Uint8Array(digest));
}

export async function appOrigin(pkg: string = PACKAGE, domain: string = APPS_DOMAIN): Promise<string> {
  return `https://${await appLabel(pkg)}.${domain}`;
}

/** One path segment a release may be: letters, digits, `.`, `-`, `+`, starting alphanumeric. */
export function isVersion(value: string): boolean {
  return value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9.+-]*$/.test(value);
}

/** The newest release `origin` serves, from its `/.well-known/calimero.json` (oldest first). */
/** Compares two release versions numerically ("0.0.10" after "0.0.9"); non-numeric parts compare as text. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/);
  const pb = b.split(/[.+-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "0";
    const y = pb[i] ?? "0";
    const nx = Number(x);
    const ny = Number(y);
    const d = Number.isInteger(nx) && Number.isInteger(ny) ? nx - ny : x.localeCompare(y);
    if (d) return d;
  }
  return 0;
}

/**
 * The release a host serves now, from its `/.well-known/calimero.json`: the
 * release its deployment runs (what Cloud serves at `/`), else the newest of
 * the releases it holds. The list is not in any order: a host keeps old
 * releases too, so the last one listed may be an old one.
 */
export function servedVersion(info: { versions?: unknown; deployments?: unknown }): string | null {
  const strings = (xs: unknown[]) => xs.filter((v): v is string => typeof v === "string" && isVersion(v));
  const deployed = Array.isArray(info.deployments)
    ? strings(info.deployments.map((d) => (d && typeof d === "object" ? (d as { version?: unknown }).version : undefined)))
    : [];
  const held = Array.isArray(info.versions) ? strings(info.versions) : [];
  const pool = deployed.length ? deployed : held;
  return pool.length ? [...pool].sort(compareVersions).at(-1)! : null;
}

export async function latestVersion(origin: string, fetcher: typeof fetch = fetch): Promise<string> {
  const url = `${origin.replace(/\/+$/, "")}/.well-known/calimero.json`;
  let res: Response;
  try {
    res = await fetcher(url, { cache: "no-store" });
  } catch {
    throw new Error(`${new URL(url).host} did not answer: Sylence is not served there yet`);
  }
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}: Sylence is not served there yet`);
  const latest = servedVersion((await res.json()) as { versions?: unknown; deployments?: unknown });
  if (!latest) throw new Error("The app host serves no release of Sylence yet");
  return latest;
}

/** A page on this machine (`pnpm dev:local`), served at its root with every workspace listed. */
export function isLocalPage(page: string | null | undefined): boolean {
  const p = page?.trim();
  if (!p) return false;
  try {
    return /^(localhost|127\.0\.0\.1)$/.test(new URL(p).hostname);
  } catch {
    return false;
  }
}

/** Calimero Cloud's public directory: which cluster hosts serve a package. */
export const DIRECTORY = "https://manager.cloud.calimero.network/api/directory/package";

/**
 * The host the Cloud console opens Sylence on: its primary cluster's own
 * `https://{cluster label}.apps.calimero.network`, from the public directory.
 * The page keeps its sign-in per address, so opening the package's address
 * instead would show a second, separate session. `null` when the directory
 * can't be read or lists no such host.
 */
export async function clusterOrigin(pkg: string = PACKAGE, fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetcher(`${DIRECTORY}/${encodeURIComponent(pkg)}`, { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { clusters?: { primary?: unknown; url?: unknown }[] };
    const clusters = Array.isArray(body.clusters) ? body.clusters : [];
    const url = (clusters.find((c) => c?.primary === true) ?? clusters[0])?.url;
    if (typeof url !== "string") return null;
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.endsWith(`.${APPS_DOMAIN}`) ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * Where to sign in:
 *
 * - no override: the page the Cloud console opens for Sylence (its primary
 *   cluster's host, {@link clusterOrigin}), else the package's own host, at
 *   the newest release;
 * - a page on this machine (`http://localhost:5173`): its root, as is;
 * - any other https page: a node that serves Sylence, at its newest release
 *   (from its `/.well-known/calimero.json`). On the shared apps domain the host
 *   must be Sylence's own: another app's page cannot sign anyone in to Sylence.
 */
export async function servedPage(
  override: string | null | undefined,
  fetcher: typeof fetch = fetch,
): Promise<{ origin: string; version: string | null }> {
  const o = override?.trim();
  if (o && isLocalPage(o)) return { origin: o.replace(/\/+$/, ""), version: null };
  if (o) {
    const url = new URL(o);
    const origin = url.origin;
    if (url.hostname.endsWith(`.${APPS_DOMAIN}`)) {
      const own = await appOrigin();
      if (origin !== own && origin !== (await clusterOrigin(PACKAGE, fetcher))) {
        throw new Error(`That address is another app's page. Sylence signs in on its own page, ${own}/; leave the sign-in page empty to use it.`);
      }
    }
    return { origin, version: await latestVersion(origin, fetcher) };
  }
  const cluster = await clusterOrigin(PACKAGE, fetcher);
  if (cluster) {
    try {
      return { origin: cluster, version: await latestVersion(cluster, fetcher) };
    } catch {
      // The cluster's host doesn't answer: the package's own host still does.
    }
  }
  const origin = await appOrigin();
  return { origin, version: await latestVersion(origin, fetcher) };
}

/** A link to a meeting on the page (the page's router reads `#/meetings/{app}/{id}`). */
export function meetingLink(page: { origin: string; version: string | null }, app: string, meeting: string): string {
  const path = page.version ? `/${page.version}/` : "/";
  return `${page.origin}${path}#/w/${encodeURIComponent(app)}/m/${encodeURIComponent(meeting)}`;
}

export function workspaceLink(page: { origin: string; version: string | null }, app?: string): string {
  const path = page.version ? `/${page.version}/` : "/";
  return app ? `${page.origin}${path}#/w/${encodeURIComponent(app)}` : `${page.origin}${path}`;
}

/** The page's Billing (`#/billing`), where the workspace's Cloud AI calls are bought. */
export function creditsLink(page: { origin: string; version: string | null }): string {
  return `${workspaceLink(page)}#/billing`;
}

/**
 * The page's delete dialog for workspace `app` (`#/w/{app}/delete`). Deleting
 * takes the person's passkey on the node's own page, which the extension
 * cannot show, so the web app does it.
 */
export function deleteWorkspaceLink(page: { origin: string; version: string | null }, app: string): string {
  return `${workspaceLink(page, app)}/delete`;
}
