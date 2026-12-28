/**
 * Hyperfeed's own addresses: each of its apps at `{name}.hyperfeed.me`, a
 * custom domain its package registers on the cluster
 * (https://calimero-network.github.io/core/protocol/packages/#custom-domains).
 * `hyperfeed.me` itself is the site (`apps/hyperfeed/landing`).
 */

/** The domain Hyperfeed's site and apps share. */
export const HYPERFEED_DOMAIN = "hyperfeed.me";

/** Each app's name under {@link HYPERFEED_DOMAIN}, by package. */
export const HYPERFEED_NAMES: Readonly<Record<string, string>> = {
  "com.calimero.hyperfeed": "app",
  "com.calimero.chat": "chat",
  "com.calimero.mero-crm": "crm",
  "com.calimero.mero-calendar": "calendar",
  "com.calimero.mero-drive-docs": "docs",
  "com.calimero.mero-sheets": "sheets",
  "com.calimero.mero-issue-tracker": "issues",
  "com.calimero.mero-design": "design",
  "com.calimero.mero-sign": "sign",
  "com.calimero.mero-forms": "forms",
  "com.calimero.mero-pass": "pass",
  "com.calimero.mero-support": "support",
};

/** `https://{name}.hyperfeed.me`, or `null` for a package that is none of Hyperfeed's. */
export function hyperfeedOrigin(pkg: string): string | null {
  const name = Object.prototype.hasOwnProperty.call(HYPERFEED_NAMES, pkg) ? HYPERFEED_NAMES[pkg] : undefined;
  return name ? `https://${name}.${HYPERFEED_DOMAIN}` : null;
}

/** Whether the page at `url` is one of Hyperfeed's apps on its own address. */
export function onHyperfeed(url: URL): boolean {
  return Object.keys(HYPERFEED_NAMES).some((pkg) => hyperfeedOrigin(pkg) === url.origin);
}
