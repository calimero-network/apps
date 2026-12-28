/**
 * Signing out of an app, and what its page then does ({@link HyperfeedDoor}).
 * The browser forgets the session at once; the node is told next, and the page
 * is not left before it answered, so a sign-out that did not reach it is said.
 */
import { sessionStore } from "@calimero-apps/connect";
import { LoginRequired, type CalimeroClient } from "@calimero-network/mero-js";

const LEFT = "calimero-passkey:signed-out";
const FAILED = "failed";
/** Past this the person is told, rather than kept waiting on a node that hangs. */
const LOGOUT_WAIT_MS = 10_000;

export const SIGN_OUT_FAILED =
  "You are signed out in this browser, but the cluster did not confirm it, so your session may stay open there. Check your connection and try again.";

type LeavingClient = Pick<CalimeroClient, "session" | "signOut"> & Partial<Pick<CalimeroClient, "useSession">>;

interface Leaving {
  /** Whether the node ended the session. */
  ended: Promise<boolean>;
  /** Asks the node again, with the session this browser forgot. */
  again: () => Promise<boolean>;
}
let leaving: Leaving | null = null;

function mark(value: string | null): void {
  try {
    if (value === null) sessionStore()?.removeItem(LEFT);
    else sessionStore()?.setItem(LEFT, value);
  } catch {
    // No storage: they are sent back to the prompt, and can close it.
  }
}

/** Someone signed out here on purpose: Hyperfeed opens as itself, and does not send them back to sign in. */
export function noteSignedOut(): void {
  mark("1");
}

/** What the last sign-out here came to, once: `null` where nobody signed out. */
export function takeSignedOut(): { ended: Promise<boolean> } | null {
  const left = sessionStore()?.getItem(LEFT) ?? null;
  mark(null);
  if (left === null) return null;
  // Read after a reload, this page asked no node itself.
  return leaving ?? { ended: Promise.resolve(left !== FAILED) };
}

/** Asks the node again to end the session a sign-out left open; `null` where there is none to ask with. */
export function signOutAgain(): Promise<boolean> | null {
  return leaving?.again() ?? null;
}

/**
 * Signs out: `forget` drops what this browser stored, then the node ends the
 * session. `done` is when mero-js let go of it, whatever the node said; `ended`
 * is whether the node did end it, `false` also when it does not answer in time.
 */
export function leave(client: LeavingClient, forget: () => void): { done: Promise<void>; ended: Promise<boolean> } {
  const { session } = client;
  forget();
  noteSignedOut();
  const told = client.signOut().then(
    () => true,
    // `401`: the node ended it already.
    (e: unknown) => e instanceof LoginRequired,
  );
  const ended = Promise.race([told, new Promise<false>((late) => setTimeout(() => late(false), LOGOUT_WAIT_MS))]);
  const mine: Leaving = {
    ended,
    again: () => {
      if (session) client.useSession?.(session);
      return leave(client, forget).ended;
    },
  };
  leaving = mine;
  void ended.then((ok) => {
    // Kept for a page that reloads; not once the door read it.
    if (!ok && leaving === mine && sessionStore()?.getItem(LEFT) === "1") mark(FAILED);
  });
  return { done: told.then(() => undefined), ended };
}
