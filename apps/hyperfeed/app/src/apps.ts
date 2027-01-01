import { CATALOG, catalogApp } from "./catalog";
import { nodeBasename } from "./served";

/**
 * How an app key looks on screen.
 *
 * The contract stores a short app key per row (`chat`, `sign`, …), the same key
 * your per-app policy is filed under. Keys for the fleet's own apps get a fixed
 * name, monogram and colour; anything else is named after its key and given a
 * colour from the key, so the same app always looks the same.
 */
export interface AppLook {
  key: string;
  name: string;
  letters: string;
  color: string;
  /** The app's own icon, when Hyperfeed ships a copy of it (public/app-icons). */
  icon?: string;
}

/** Apps named after their key, whose own icon ships in public/app-icons all the same. */
const ICON_ONLY = ["standup", "pixart", "models"];

function iconFor(key: string): string | undefined {
  const app = catalogApp(key);
  const file = app ? app.icon !== false && app.key : ICON_ONLY.includes(key) && key;
  return file ? `${nodeBasename()}app-icons/${file}.png` : undefined;
}

/** The apps the controls list even before anything has happened in them (the demo's keys). */
export const DEFAULT_APPS = CATALOG.filter((a) => a.control).map((a) => a.key);

/** Where apps are published: what Install on a core app installs from. */
export const REGISTRY = "https://apps.calimero.network";

/**
 * The apps Controls offers on your node, by marketplace package: one you have
 * installed is set app by app; one you have not shows Install.
 */
export const CORE_PACKAGES = CATALOG.flatMap((a) => a.package ?? []);

/** Dark enough for white text (4.5:1) and told apart by lightness as well as hue. */
const PALETTE = ["#2f4be0", "#067647", "#6e2c91", "#b54708", "#0e6a82", "#9e2a5c", "#344054", "#4b4fb8"];

export function appLook(key: string): AppLook {
  const known = catalogApp(key);
  if (known) return { key, name: known.name, letters: known.letters, color: known.color, icon: iconFor(key) };
  const name = key
    .split(/[-.]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return {
    key,
    name: name || key,
    letters: (name.replace(/\s/g, "").slice(0, 2) || "??").replace(/^./, (c) => c.toUpperCase()),
    color: PALETTE[hash % PALETTE.length] ?? "#344054",
    icon: iconFor(key),
  };
}

/**
 * The app key for an installed package: `com.calimero.mero-chat` → `chat`,
 * `com.example.notes` → `notes`. Keys must be lowercase letters, digits, `-` or
 * `.` and at most 40 bytes — the contract refuses anything else.
 */
export function appKeyForPackage(pkg: string | undefined, applicationId: string): string {
  const last = (pkg ?? "").split(".").pop() ?? "";
  const key = last
    .toLowerCase()
    .replace(/^mero-/, "")
    .replace(/[^a-z0-9.-]/g, "-")
    .slice(0, 40);
  return key || `app-${applicationId.slice(0, 8).toLowerCase()}`;
}

/** Hyperfeed's own apps, each with the key its rows, icon and policy are filed under. */
export const HYPERFEED_APPS: readonly { app: string; package: string }[] = CORE_PACKAGES.map((pkg) => ({
  app: appKeyForPackage(pkg, ""),
  package: pkg,
}));
