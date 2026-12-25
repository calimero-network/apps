/**
 * What an app shows someone signed out, in place of a landing page: nothing
 * of its own. Every app is part of Hyperfeed, so the tab goes to Hyperfeed's
 * page on the same cluster, which signs them in and sends them back here at
 * the passkey prompt ({@link withSignIn}).
 *
 * The small page is for where the tab stays: opened to sign in here, or
 * served from an address with no Hyperfeed beside it (a bare local node).
 */
import { useEffect, useId, useRef, useState } from "react";
import { appOrigins, devOrigins, FEED_PACKAGE, sessionStore, type Target } from "@calimero-apps/connect";

import { signInAsked } from "./askSignIn";
import { pendingNativeSignIn } from "./native";
import type { AccountPageClient } from "./accountPage";
import { askToBeOpened } from "./openApps";
import type { Session } from "./session";

const LEFT = "calimero-passkey:signed-out";
/** The release a cluster serves a page under: the way back opens whichever is newest. */
const RELEASE = /^\/\d+\.\d+\.\d+[^/]*(?=\/)/;

type Env = { VITE_CALIMERO_APP_ORIGINS?: unknown } | undefined;
const dev = (env: object | undefined) => devOrigins((env as Env)?.VITE_CALIMERO_APP_ORIGINS);

/** Someone signed out here on purpose: Hyperfeed opens as itself, and does not send them back to sign in. */
export function noteSignedOut(): void {
  try {
    sessionStore()?.setItem(LEFT, "1");
  } catch {
    // No storage: they are sent back to the prompt, and can close it.
  }
}

function takeSignedOut(): boolean {
  const left = sessionStore()?.getItem(LEFT) === "1";
  sessionStore()?.removeItem(LEFT);
  return left;
}

/** Hyperfeed's page beside this one, asked to open `pkg` at `at` once signed in; `null` where this page has none beside it. */
export function hyperfeedDoor(
  target: Target,
  pkg: string,
  at: string | null,
  env?: object,
  href = window.location.href,
  request?: string | null,
): string | null {
  const origin = appOrigins(FEED_PACKAGE, href, target, dev(env))[0];
  if (!origin) return null;
  return at === null
    ? `${origin}/`
    : `${origin}/#${new URLSearchParams({ open: pkg, at: at.replace(RELEASE, ""), ...(request ? { request } : {}) })}`;
}

/** `at` on this page's own release: where Hyperfeed sends a session back to. */
function pageAt(at: string): URL {
  const { pathname, origin } = window.location;
  return new URL(`${RELEASE.exec(pathname)?.[0] ?? ""}${at.replace(RELEASE, "")}`, origin);
}

export interface HyperfeedDoorProps {
  /** The app's name, as people read it. */
  name: string;
  /** The app's package id. */
  package: string;
  /** Where the session is; nothing shows while it connects, nor signed in. */
  status: Session["status"];
  /** The cluster, once connected; `null` where there is none. */
  target: Target | null;
  /** The signed-out client: with it, Hyperfeed opens the app with no second prompt ({@link askToBeOpened}). */
  client?: AccountPageClient | null;
  /** The person is signing in here: the tab stays. */
  signingIn?: boolean;
  onSignIn: () => void;
  /** Where to come back to; this address by default. */
  at?: string;
  /** `import.meta.env`: a development page finds Hyperfeed in `VITE_CALIMERO_APP_ORIGINS`. */
  env?: object;
  /** Leaves the page (tests). */
  go?: (url: string) => void;
}

const leave = (url: string) => window.location.replace(url);

export function HyperfeedDoor({
  name,
  package: pkg,
  status,
  target,
  client = null,
  signingIn = false,
  onSignIn,
  at,
  env,
  go = leave,
}: HyperfeedDoorProps) {
  const titleId = useId();
  // Sent here to sign in, by Hyperfeed or a phone app: this page is where they do it.
  const [stay, setStay] = useState(() => signingIn || signInAsked() || pendingNativeSignIn() !== null);
  if (signingIn && !stay) setStay(true);
  const back = at ?? `${window.location.pathname}${window.location.search}`;
  const url = (own = false, request?: string | null) => target && hyperfeedDoor(target, pkg, own ? null : back, env, undefined, request);
  const going = !stay && status === "signed-out" && Boolean(url());
  const gone = useRef(false);
  useEffect(() => {
    if (!going || gone.current) return;
    gone.current = true;
    void open(takeSignedOut());
  });
  /** To Hyperfeed: with a request of this app's own to be opened, unless they signed out here. */
  async function open(own: boolean): Promise<void> {
    const request = own || !client || target?.kind !== "cloud" ? null : await askToBeOpened(client, pkg, pageAt(back));
    go(url(own, request)!);
  }
  if (going || status === "connecting" || status === "signed-in") return null;
  const door = url();
  return (
    <main className="cp-consent cp-consent--page" data-testid="hyperfeed-door" aria-labelledby={titleId}>
      <div className="cp-consent__card">
        <h1 id={titleId} className="cp-consent__title">
          {name}
        </h1>
        <p className="cp-consent__text">
          {door ? `${name} is part of Hyperfeed. Sign in there, and it opens from there.` : `Sign in with your passkey to open ${name}.`}
        </p>
        <div className="cp-consent__actions">
          <button type="button" className={door ? "cp-consent__secondary" : "cp-consent__primary"} onClick={onSignIn}>
            Sign in
          </button>
          {door && (
            <button type="button" className="cp-consent__primary" onClick={() => void open(false)}>
              Continue with Hyperfeed
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
