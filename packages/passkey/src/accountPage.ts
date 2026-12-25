/**
 * Creating an account on the node's own page
 * ([The account page](https://calimero-network.github.io/core/protocol/consent-page/#the-account-page)).
 *
 * A passkey made on an app's served page answers on that page alone: the node
 * refuses it on its consent page (`SITE_PASSKEY`), so an account made there
 * can sign in and then approve nothing, not even its first workspace, and
 * nothing can repair it. So on a cluster a sign-up opens the node's account
 * page. The passkey made there is the account's own: it signs in to every app
 * on the cluster and approves. The app gets back a session.
 *
 * The page opens in a popup; on a touch-first device, or where the popup is
 * blocked, the tab itself goes there and back. Both return to this app with
 * the sealed session in the fragment, which is taken off here, as the module
 * loads, before an app's router can read or drop it.
 */
import {
  accountPageReturn,
  CalimeroError,
  NotFound,
  withoutAccountPageReturn,
  type AccountPageRequest,
  type AccountPageReturn,
  type CalimeroClient,
} from "@calimero-network/mero-js";
import { keepFeed, pageOffer, readFeedOffer, servedPackage, sessionStore, type KeyValueStorage, type Target } from "@calimero-apps/connect";

import { pendingNativeSignIn } from "./native";
import { SignUpCancelled } from "./signUpFlow";

/** Said before a sign-up on the node's page starts. */
export const SIGN_UP_ON_NODE =
  "This opens your Calimero node's own page, where you make your passkey. It works in every app on this cluster.";

/** Said while the node's page is open. */
export const SIGN_UP_ON_NODE_WAITING = "Finish in the Calimero window…";

/** The node's window was closed before it handed a session back: the account may exist already. */
export class AccountPageClosed extends Error {
  constructor() {
    super("The Calimero window was closed before it finished. If you already made your passkey there, sign in with it.");
    this.name = "AccountPageClosed";
  }
}

/** The account is made, and a native app is waiting: it needs a session of its own, from one more sign-in. */
export class SignInToFinish extends Error {
  constructor() {
    super("Your account is ready. Sign in with your new passkey to go back to the app.");
    this.name = "SignInToFinish";
  }
}

export type AccountPageClient = Partial<Pick<CalimeroClient, "openAccountPage" | "finishAccountPage">>;

/** What a redirect has to remember; a popup's opener remembers it by itself. */
export interface AccountPageAsk {
  /** The invite the sign-up carried, and whether the app wants to hear what it joined. */
  invite: string | null;
  join: boolean;
  name: string;
  nameInOrg: boolean;
}

export interface Redirected extends AccountPageAsk {
  requestId: string;
  /** The app's own fragment, put back on return (the node takes none in `returnTo`). */
  hash: string;
}

/** Where a tab that went to the node's page keeps what it asked for. */
export const ACCOUNT_PAGE_ASK_KEY = "calimero-passkey:account-page";
const CHANNEL = "calimero-account-page";
const POPUP = "popup,width=480,height=720";
const POLL_MS = 250;
/** How long after the window closed its answer may still arrive. */
const CLOSED_GRACE_MS = 750;

function returned(href: string): ReturnType<typeof accountPageReturn> {
  try {
    return accountPageReturn(href);
  } catch {
    return null;
  }
}

/** What {@link openAsked} adds to the fragment the session comes back in. */
export const FEED_PARAM = "feed";

function feedIn(href: string): ReturnType<typeof readFeedOffer> {
  try {
    return readFeedOffer(JSON.parse(new URLSearchParams(new URL(href).hash.slice(1)).get(FEED_PARAM) ?? "null"));
  } catch {
    return null;
  }
}

function readAsk(storage: KeyValueStorage | null): Redirected | null {
  try {
    return JSON.parse(storage?.getItem(ACCOUNT_PAGE_ASK_KEY) ?? "null") as Redirected | null;
  } catch {
    return null;
  }
}

/** Remember what this tab asked for, before it leaves with the request. */
export function keepAccountPageAsk(ask: Redirected): void {
  sessionStore()?.setItem(ACCOUNT_PAGE_ASK_KEY, JSON.stringify(ask));
}

/** The return this tab's own redirect came back with, until {@link resumeAccountPage} takes it. */
let landed: { href: string; ask: Redirected } | null = null;

/**
 * Takes the node's answer off the address bar. This tab's own request is kept
 * for {@link resumeAccountPage}; any other is a popup's, handed to the page
 * that opened it. Runs once, as the module loads.
 */
export function captureAccountPageReturn(win: Window | undefined = globalThis.window): void {
  if (!win?.location) return;
  const { href } = win.location;
  const back = returned(href);
  if (!back) return;
  const storage = sessionStore();
  const ask = readAsk(storage);
  if (ask?.requestId === back.requestId) {
    landed = { href, ask };
    // Hyperfeed's, beside the session it opened this app with: only the answer to
    // a request this very tab made is believed, never a link someone sent.
    const feed = feedIn(href);
    if (feed) keepFeed(feed);
    storage?.removeItem(ACCOUNT_PAGE_ASK_KEY);
    win.history.replaceState(win.history.state, "", withoutAccountPageReturn(href) + ask.hash);
    return;
  }
  if (!win.opener) {
    win.history.replaceState(win.history.state, "", withoutAccountPageReturn(href));
    return;
  }
  // The popup. The page that opened it closes it.
  if (typeof BroadcastChannel === "function") {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage(href);
    channel.close();
  }
}
captureAccountPageReturn();

/** Whether an account on `target` is made on the node's page: everywhere but on `merod local`, whose dev page is the cluster's own origin. */
export function signsUpOnNode(target: Target): boolean {
  return target.kind === "cloud";
}

/** `404` with no `NOT_FOUND` of its own: a node older than the page. */
function hasNoAccountPage(error: unknown): boolean {
  return error instanceof CalimeroError && error.status === 404 && !(error instanceof NotFound);
}

/** The popup's answer, `null` once it is closed without one. */
function popupAnswer(popup: Window, requestId: string, signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;
    let closedFor = 0;
    const end = (settle: () => void) => {
      clearInterval(timer);
      channel?.close();
      signal?.removeEventListener("abort", aborted);
      settle();
    };
    const look = (href: string) => {
      if (returned(href)?.requestId === requestId) end(() => resolve(href));
    };
    const aborted = () => end(() => reject(new SignUpCancelled()));
    const timer = setInterval(() => {
      if (popup.closed) {
        closedFor += POLL_MS;
        if (closedFor > CLOSED_GRACE_MS) end(() => resolve(null));
        return;
      }
      try {
        look(popup.location.href);
      } catch {
        // On the node's origin: not back yet.
      }
    }, POLL_MS);
    if (channel) channel.onmessage = (e: MessageEvent<unknown>) => typeof e.data === "string" && look(e.data);
    if (signal?.aborted) aborted();
    else signal?.addEventListener("abort", aborted);
  });
}

/** Never settles while the tab leaves; Back to this page (kept alive by the browser) is a quiet cancel. */
function leaving(win: Window): Promise<never> {
  return new Promise((_, reject) => {
    const back = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      win.removeEventListener("pageshow", back);
      reject(new SignUpCancelled());
    };
    win.addEventListener("pageshow", back);
  });
}

function sessionOf(back: AccountPageReturn | null): { accountId: string } {
  if (back?.status !== "signedIn") throw new SignUpCancelled();
  return { accountId: back.session.accountId };
}

/**
 * Create an account on the node's page and use the session it hands back.
 * Call it from the click: the popup opens before anything is awaited. `null`
 * against a node too old to have the page.
 */
export async function signUpOnNode(
  client: AccountPageClient,
  options: AccountPageAsk & {
    package: string;
    opens?: readonly string[];
    signal?: AbortSignal;
  },
  win: Window = window,
): Promise<{ accountId: string } | null> {
  if (!client.openAccountPage || !client.finishAccountPage) {
    throw new Error("this client cannot open the node's account page");
  }
  const { invite, join, name, nameInOrg, signal } = options;
  const pkg = servedPackage() ?? options.package;
  // The system sign-in sheet of a native app has one tab, as a phone does.
  const redirect = pendingNativeSignIn() !== null || (win.matchMedia?.("(pointer: coarse)").matches ?? false);
  const popup = redirect ? null : win.open("about:blank", "calimero-account", POPUP);
  try {
    const { origin, pathname, search, hash } = win.location;
    const deployment = pageOffer(pkg)?.id;
    let url = "";
    let requestId: string;
    try {
      const ask: AccountPageRequest = {
        package: pkg,
        returnTo: `${origin}${pathname}${search}`,
        mode: "signUp",
        ...(name ? { name } : {}),
        ...(invite ? { invite } : {}),
        ...(deployment ? { deployment } : {}),
      };
      const openPage = client.openAccountPage.bind(client);
      const send = (request: AccountPageRequest) => openPage(request, { navigate: (to) => void (url = to) });
      const { opens = [] } = options;
      // A node that takes no `opens` makes the account without: each app then asks for the passkey itself.
      const made = opens.length
        ? await send({ ...ask, opens } as AccountPageRequest).catch((e: unknown) => {
            if (e instanceof CalimeroError && ["BAD_REQUEST", "FEATURE_NOT_ACTIVE"].includes(e.code)) return send(ask);
            throw e;
          })
        : await send(ask);
      requestId = made.requestId;
    } catch (e) {
      if (hasNoAccountPage(e)) return null;
      throw e;
    }
    if (signal?.aborted) throw new SignUpCancelled();
    if (!popup) {
      const ask: Redirected = {
        requestId,
        hash,
        invite,
        join,
        name,
        nameInOrg,
      };
      keepAccountPageAsk(ask);
      win.location.assign(url);
      return await leaving(win);
    }
    popup.location.href = url;
    const href = await popupAnswer(popup, requestId, signal);
    if (href === null) throw new AccountPageClosed();
    return sessionOf(await client.finishAccountPage({ href }));
  } finally {
    if (popup && !popup.closed) popup.close();
  }
}

type Resumed = { ask: AccountPageAsk; back: AccountPageReturn | null };
let resuming: Promise<Resumed> | null = null;

/**
 * On load: finishes the sign-up this tab went to the node's page for, putting
 * its session on `client`. `null` when the tab comes from no such page, or the
 * person cancelled there. A second caller while the first still runs (React's
 * double effect) gets the same answer.
 */
export async function resumeAccountPage(
  client: AccountPageClient & Partial<Pick<CalimeroClient, "useSession">>,
): Promise<{ accountId: string; ask: AccountPageAsk } | null> {
  if (landed && client.finishAccountPage) {
    const { href, ask } = landed;
    landed = null;
    resuming = client.finishAccountPage({ href }).then((back) => ({ ask, back }));
    const settled = () => void (resuming = null);
    resuming.then(settled, settled);
  }
  const joined = resuming;
  if (!joined) return null;
  const { ask, back } = await joined;
  if (back?.status !== "signedIn") return null;
  client.useSession?.(back.session);
  return { accountId: back.session.accountId, ask };
}
