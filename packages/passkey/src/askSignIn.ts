/**
 * Opening an app straight at its passkey prompt: Hyperfeed opens an app at
 * `…#sign-in`, and signed out it shows its sign-in with the prompt already
 * asked for, in place of its landing page. The mark carries nothing: the
 * person still approves with their passkey, on the app's own page.
 */
const MARK = "#sign-in";
/** A page is still opening for this long: past it, signing out must not ask again. */
const LASTS_MS = 30_000;

let askedAt: number | null = null;

/** `url`, opened at the passkey prompt for someone signed out. An address with a fragment of its own is left alone. */
export function withSignIn(url: string): string {
  return url.includes("#") ? url : `${url}${MARK}`;
}

/** Takes the mark off the address before the app's router reads it. Runs as the module loads. */
export function captureSignInAsk(win: Window | undefined = globalThis.window): void {
  if (win?.location?.hash !== MARK) return;
  askedAt = Date.now();
  const { pathname, search } = win.location;
  win.history.replaceState(win.history.state, "", `${pathname}${search}`);
}
captureSignInAsk();

/** Whether this page was just opened to sign in, and has not asked for the passkey yet. */
export function signInAsked(): boolean {
  return askedAt !== null && Date.now() - askedAt < LASTS_MS;
}

/** {@link signInAsked}, once. */
export function takeSignInAsk(): boolean {
  const asked = signInAsked();
  askedAt = null;
  return asked;
}
