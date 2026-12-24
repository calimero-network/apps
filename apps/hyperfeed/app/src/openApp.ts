/**
 * An app someone opened signed out sends them here (`hyperfeedDoor`,
 * `@calimero-apps/passkey`): `#open=<package>&at=<path>`. The tab keeps it
 * while they sign in, then goes back to that app, at its passkey prompt.
 *
 * Anyone can write such a link, so it opens only an app Hyperfeed knows, on
 * the origin the cluster serves that app from ({@link appPage}).
 */
import { devOrigins, findPage, sessionStore, type Target } from "@calimero-apps/connect";
import { withSignIn } from "@calimero-apps/passkey";
import { appLook } from "./apps";
import { CONNECTABLE } from "./connected";

const KEY = "hyperfeed:open";
/** Past this, whoever signs in here came for Hyperfeed. */
const LASTS_MS = 10 * 60_000;

export interface AskedApp {
  package: string;
  /** The app's name, as people read it. */
  name: string;
  /** Where in the app, under its base. */
  at: string;
}

/** Takes the ask off the address, before the router reads it. Runs as the module loads. */
export function captureOpenAsk(win: Window | undefined = globalThis.window): void {
  if (!win?.location?.hash?.startsWith("#open=")) return;
  const { hash, pathname, search } = win.location;
  const ask = new URLSearchParams(hash.slice(1));
  sessionStore()?.setItem(KEY, JSON.stringify({ package: ask.get("open"), at: ask.get("at") ?? "", when: Date.now() }));
  win.history.replaceState(win.history.state, "", `${pathname}${search}`);
}
captureOpenAsk();

/** The app this tab was sent here to sign in for, or `null`. */
export function askedApp(): AskedApp | null {
  try {
    const kept = JSON.parse(sessionStore()?.getItem(KEY) ?? "null") as { package?: unknown; at?: unknown; when?: unknown } | null;
    const known = CONNECTABLE.find((c) => c.package === kept?.package);
    if (!known || typeof kept?.at !== "string" || typeof kept.when !== "number" || Date.now() - kept.when > LASTS_MS) return null;
    return { package: known.package, name: appLook(known.app).name, at: kept.at };
  } catch {
    return null;
  }
}

export function dropAskedApp(): void {
  sessionStore()?.removeItem(KEY);
}

/** The address of `ask` beside this page, at its passkey prompt; `null` where the cluster has no such app. */
export async function appPage(client: Parameters<typeof findPage>[0], target: Target, ask: AskedApp): Promise<string | null> {
  const page = await findPage(client, target, ask.package, devOrigins(import.meta.env.VITE_CALIMERO_APP_ORIGINS));
  if (!page) return null;
  const at = URL.canParse(ask.at.replace(/^[/\\]+/, ""), page) ? new URL(ask.at.replace(/^[/\\]+/, ""), page) : null;
  return withSignIn(at?.origin === new URL(page).origin ? at.href : page);
}
