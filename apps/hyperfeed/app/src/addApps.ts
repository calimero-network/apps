import type { CalimeroClient } from "@calimero-network/mero-js";
import type { ClientRoutes } from "@calimero-apps/connect";
import { approveInWindow } from "./connected";

/**
 * Adding Hyperfeed apps to the feed's organization, several at once, with one
 * approval on the node's page (`addApps`,
 * https://calimero-network.github.io/core/protocol/consent-page/#moderation-and-settings).
 * Each then finds the organization by itself; Hyperfeed gains nothing in them.
 *
 * The node tells a page about its own app only, so which others the
 * organization has is what was added from this browser, or is connected. Asking
 * for one it has already changes nothing.
 */
const key = (org: string) => `hyperfeed:org-apps:${org}`;

/** The packages added to `org` from this browser. */
export function addedApps(org: string): string[] {
  try {
    const all = JSON.parse(localStorage.getItem(key(org)) ?? "[]") as unknown;
    return Array.isArray(all) ? all.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function remember(org: string, packages: readonly string[]): void {
  try {
    localStorage.setItem(key(org), JSON.stringify([...new Set([...addedApps(org), ...packages])]));
  } catch {
    // Private mode: they show as not added again, and adding them changes nothing.
  }
}

/** Adds `packages` to `org`; `false` when you did not approve it. */
export async function addApps(
  client: ClientRoutes<{ consent: "pageResult" }> & Pick<CalimeroClient, "openConsentPage" | "waitForConsent">,
  org: string,
  packages: readonly string[],
): Promise<boolean> {
  const n = packages.length;
  try {
    const ok = await approveInWindow(
      client,
      { kind: "addApps", subject: { org, packages: [...packages] } },
      `Add ${n} app${n === 1 ? "" : "s"} to your organization`,
    );
    if (!ok) return false;
  } catch (e) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (code !== "ALREADY_ADDED") {
      // A node from before this approval names the kinds it knows.
      if (typeof message === "string" && message.includes("unknown variant")) {
        throw new Error("Your Calimero cluster needs an update before Hyperfeed can add apps.");
      }
      throw e;
    }
  }
  remember(org, packages);
  return true;
}
