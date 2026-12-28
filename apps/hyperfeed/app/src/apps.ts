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

const KNOWN: Record<string, Omit<AppLook, "key">> = {
  chat: { name: "Chat", letters: "Ch", color: "#2f4be0" },
  sheets: { name: "Sheets", letters: "Sh", color: "#067647" },
  calendar: { name: "Calendar", letters: "Ca", color: "#6e2c91" },
  issues: { name: "Issues", letters: "Is", color: "#b54708" },
  "issue-tracker": { name: "Issues", letters: "Is", color: "#b54708" },
  crm: { name: "CRM", letters: "Cr", color: "#0e6a82" },
  sign: { name: "Sign", letters: "Si", color: "#8a4b08" },
  docs: { name: "Docs", letters: "Do", color: "#344054" },
  "drive-docs": { name: "Docs", letters: "Do", color: "#344054" },
  forms: { name: "Forms", letters: "Fm", color: "#4b4fb8" },
  support: { name: "Support", letters: "Su", color: "#1f6f8b" },
  updates: { name: "Updates", letters: "Up", color: "#9e2a5c" },
  vote: { name: "Vote", letters: "Vo", color: "#4b4fb8" },
  pass: { name: "Pass", letters: "Pa", color: "#101318" },
  forum: { name: "Forum", letters: "Fo", color: "#5b3a29" },
  design: { name: "Design", letters: "De", color: "#a3245b" },
  stream: { name: "Stream", letters: "St", color: "#155e75" },
  chess: { name: "Chess", letters: "Cs", color: "#3f3f46" },
  // Not an app: your node itself (its apps, spaces, members and files), as your agent manages it through mero-mcp.
  node: { name: "Node management", letters: "No", color: "#18202e" },
  // Not an app: the tools on a computer mero-bot runs on (shell, files, git), filed under its name.
  "mero-bot": { name: "Mero Bot", letters: "</>", color: "#475467" },
};

/**
 * App keys whose own icon ships in public/app-icons, copied from each app's
 * folder in this repo. Installed packages can file under their longer key
 * (`drive-docs`, `issue-tracker`), so those point at the same icon.
 */
const ICONS: Record<string, string> = {
  chat: "chat",
  calendar: "calendar",
  sheets: "sheets",
  issues: "issues",
  "issue-tracker": "issues",
  crm: "crm",
  sign: "sign",
  docs: "docs",
  "drive-docs": "docs",
  updates: "updates",
  vote: "vote",
  pass: "pass",
  forum: "forum",
  design: "design",
  forms: "forms",
  stream: "stream",
  chess: "chess",
  standup: "standup",
  pixart: "pixart",
  models: "models",
  support: "support",
};

const iconFor = (key: string): string | undefined => (ICONS[key] ? `${nodeBasename()}app-icons/${ICONS[key]}.png` : undefined);

/** The apps the controls list even before anything has happened in them (the demo's keys). */
export const DEFAULT_APPS = ["chat", "calendar", "sheets", "issues", "docs", "crm", "sign", "pass"];

/** Where apps are published: what Install on a core app installs from. */
export const REGISTRY = "https://apps.calimero.network";

/**
 * The apps Controls offers on your node, by marketplace package: one you have
 * installed is set app by app; one you have not shows Install.
 */
export const CORE_PACKAGES = [
  "com.calimero.chat",
  "com.calimero.mero-calendar",
  "com.calimero.mero-sheets",
  "com.calimero.mero-issue-tracker",
  "com.calimero.mero-drive-docs",
  "com.calimero.mero-crm",
  "com.calimero.mero-sign",
  "com.calimero.mero-pass",
  "com.calimero.mero-forms",
  "com.calimero.mero-design",
  "com.calimero.mero-support",
];

/** Dark enough for white text (4.5:1) and told apart by lightness as well as hue. */
const PALETTE = ["#2f4be0", "#067647", "#6e2c91", "#b54708", "#0e6a82", "#9e2a5c", "#344054", "#4b4fb8"];

export function appLook(key: string): AppLook {
  const known = KNOWN[key];
  if (known) return { key, ...known, icon: iconFor(key) };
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

/** Where an app opens on its page, for one whose front page is not the way in: Support's is what a website's visitors read about it. */
export const OPENS_AT: Readonly<Record<string, string>> = { support: "app" };
