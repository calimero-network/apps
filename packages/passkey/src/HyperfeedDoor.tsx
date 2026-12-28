/**
 * What an app shows someone signed out, in place of a landing page: nothing
 * of its own. Every app is part of Hyperfeed, so the tab goes to Hyperfeed's
 * page on the same cluster, which signs them in and sends them back here at
 * the passkey prompt ({@link withSignIn}).
 *
 * The small page is for where the tab stays: opened to sign in here, on a
 * cluster with no Hyperfeed, back from one that did not sign them in, or after
 * a sign-out the node did not confirm.
 */
import { useEffect, useId, useRef, useState } from "react";
import { appOrigins, devOrigins, FEED_PACKAGE, type Target } from "@calimero-apps/connect";

import { signInAsked } from "./askSignIn";
import { pendingNativeSignIn } from "./native";
import type { AccountPageClient } from "./accountPage";
import { SIGN_OUT_FAILED, signOutAgain, takeSignedOut } from "./leaving";
import { askNode, askToBeOpened } from "./openApps";
import type { Session } from "./session";

/** The release a cluster serves a page under: the way back opens whichever is newest. */
const RELEASE = /^\/\d+\.\d+\.\d+[^/]*(?=\/)/;

type Env = { VITE_CALIMERO_APP_ORIGINS?: unknown } | undefined;
const dev = (env: object | undefined) => devOrigins((env as Env)?.VITE_CALIMERO_APP_ORIGINS);

/** Hyperfeed was asked from here a moment ago and did not send them back signed in: one too old to, say. */
const SENT = "calimero-passkey:sent-to-hyperfeed";
/** As long as Hyperfeed keeps what it was asked to open. */
const SENT_LASTS_MS = 10 * 60_000;

function sentBefore(): boolean {
  try {
    return Date.now() - Number(localStorage.getItem(SENT) ?? 0) < SENT_LASTS_MS;
  } catch {
    return false;
  }
}

function noteSent(now: number | null): void {
  try {
    if (now === null) localStorage.removeItem(SENT);
    else localStorage.setItem(SENT, String(now));
  } catch {
    // No storage: they are sent there each time.
  }
}

/**
 * Whether the cluster has Hyperfeed, on `origin`. Someone signed out may not
 * read what is installed, but the node takes a sign-in request only for a
 * package it has, on a page it serves that package on. Nothing opens it: it
 * lapses.
 */
async function servesHyperfeed(client: AccountPageClient | null, target: Target, origin: string): Promise<boolean> {
  // A development page finds Hyperfeed by the address it was given.
  if (target.kind !== "cloud") return true;
  return (await askNode(client, { package: FEED_PACKAGE, returnTo: `${origin}/`, mode: "signIn" })) !== null;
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
  // `null` until the cluster was asked; `false` hides the way there.
  const [served, setServed] = useState<boolean | null>(null);
  const [leftOpen, setLeftOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const url = (own = false, request?: string | null) => target && hyperfeedDoor(target, pkg, own ? null : back, env, undefined, request);
  const going = !stay && status === "signed-out" && Boolean(url());
  const gone = useRef(false);
  useEffect(() => {
    if (status === "signed-in") noteSent(null);
  }, [status]);
  useEffect(() => {
    if (!going || gone.current) return;
    gone.current = true;
    void arrive();
  });

  async function arrive(): Promise<void> {
    const left = takeSignedOut();
    if (left && !(await left.ended)) {
      setLeftOpen(true);
      return setStay(true);
    }
    if (!left && sentBefore()) return setStay(true);
    await open(left !== null);
  }
  /** To Hyperfeed, where the cluster has it: with a request of this app's own to be opened, unless they signed out here. */
  async function open(own: boolean): Promise<void> {
    if (!(await servesHyperfeed(client, target!, new URL(url(true)!).origin))) {
      setServed(false);
      return setStay(true);
    }
    const request = own || !client || target?.kind !== "cloud" ? null : await askToBeOpened(client, pkg, pageAt(back));
    if (!own) noteSent(Date.now());
    go(url(own, request)!);
  }
  async function retry(): Promise<void> {
    setBusy(true);
    const ended = await signOutAgain();
    takeSignedOut();
    setBusy(false);
    if (ended) setLeftOpen(false);
  }
  if (going || status === "connecting" || status === "signed-in") return null;
  const door = served !== false && url();
  return (
    <main className={`cp-consent cp-consent--page${signingIn ? " cp-consent--behind" : ""}`} data-testid="hyperfeed-door" aria-labelledby={titleId}>
      <div className="cp-consent__card">
        <h1 id={titleId} className="cp-consent__title">
          {name}
        </h1>
        <p className="cp-consent__text">
          {door ? `${name} is part of Hyperfeed. Sign in there, and it opens from there.` : `Sign in with your passkey to open ${name}.`}
        </p>
        {leftOpen && (
          <p className="cp-consent__text" role="alert">
            {SIGN_OUT_FAILED}{" "}
            <button type="button" className="cp-consent__secondary" disabled={busy} onClick={() => void retry()}>
              {busy ? "Signing out…" : "Sign out again"}
            </button>
          </p>
        )}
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
