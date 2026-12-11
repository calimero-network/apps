/**
 * The workspace's share link at core: one of core's public links of the app
 * instance, the one place this app makes and revokes one.
 *
 * Whoever may change the instance's access (the organization's owners and
 * admins) makes it, and core answers its key and its token once. The contract
 * then records both (`setShareLink`), so members can put the token in the
 * addresses they share. Core keeps only the token's public key, admits the
 * token's holders as anonymous visitors to the instance's `#[app::public]`
 * methods, and refuses more than `ratePerMinute` calls a minute from one
 * visitor (`429`). An organization that does not allow public links answers
 * `409 PUBLIC_LINKS_OFF`; a cluster below 1.0.0-rc.33 `409 FEATURE_NOT_ACTIVE`.
 *
 * Two ways to make (or revoke) it:
 * - an unbound session (a dev node's origin) calls `/apps/{app}/public-links`
 *   itself, with a passkey step;
 * - a session opened on Sylence's own frontend (Cloud) is refused that route
 *   (`403`, "an app's frontend"), so it asks the node's consent page
 *   (`createPublicLink`, `revokePublicLink`, core#5848). It opens in a small
 *   window the click opened ({@link ConsentPopup}), and this page waits for
 *   the node's decision there, as mero-react's create-workspace flow does.
 *   With no window (a blocked pop-up), the page is a full-page redirect: what
 *   was asked is kept in `sessionStorage`, and on return
 *   {@link finishShareConsent} reads the node's decision. Either way the new
 *   link's token comes from the node's sealed `/consent/{id}/result`, never
 *   from a URL.
 */
import {
  confirmationCode,
  passkeyConfirm,
  type CalimeroClient,
  type ConsentStarted,
  type PasskeyProvider,
} from "@calimero-network/mero-js";
import { isFrontendBound, refusedOnFrontend, type MaybeMe } from "@calimero-apps/connect";
import { confirmConsentHandoff } from "@calimero-apps/passkey";
import { CONSENT_RETURN_MESSAGE } from "@calimero-network/mero-react";

import { PRODUCT } from "../session";
import type { MeroSylenceClient } from "../sylenceApi";
import { SHARE_LINK_LABEL, SHARE_LINK_RATE, shareRefusal } from "./share";

/** A link core made: its key and, this once, its token (a credential: keep it out of logs). */
export interface MadeLink {
  link: string;
  token: string;
}

/**
 * Where a step went instead of finishing here: `consent`, the person was sent
 * to the node's consent page (this page is unloading); `stayed`, they chose
 * not to go, and nothing changed.
 */
export type OnConsentPage = "consent" | "stayed";

/** The node's decision on a share-link request (`/consent/{id}/result`). */
export interface ShareConsentDecision {
  kind?: string;
  status?: string;
  outcome?: Record<string, unknown>;
}

/** Decided in the approval window: apply it with {@link applyShareConsent}. */
export interface DecidedInPopup {
  decided: ShareConsentDecision;
}

/**
 * A small window the click opened (blank, before any await, so the browser
 * lets it open): the node's consent page loads in it while this page stays.
 */
export interface ConsentPopup {
  win: Window;
  /** The node answered: the code its page shows, and the page's address (to open it again). */
  onStarted?: (code: string, url: string) => void;
  /** Cancel: stop waiting; nothing changes here. */
  signal?: AbortSignal;
}

/** The approval window's size, as mero-react's consent flow opens it. */
export const CONSENT_POPUP_FEATURES = "popup,width=480,height=720";
/** At or below this width the window would be a new tab: leave for the page instead. */
const NARROW_PX = 640;

/**
 * Opens the blank approval window. Call it in the click handler before any
 * await; `null` when the browser blocked it or the screen is too narrow (the
 * consent page then opens in this tab).
 */
export function openConsentWindow(): Window | null {
  try {
    if (window.innerWidth <= NARROW_PX) return null;
    return window.open("", "mero-consent", CONSENT_POPUP_FEATURES);
  } catch {
    return null;
  }
}

export interface CoreShareLinks {
  /** Whether making and revoking go through the node's consent page (a session bound to Sylence's frontend). */
  viaConsentPage(): Promise<boolean>;
  /**
   * Makes the share link: its key and token, the decision from the approval
   * window (`popup`), or where the person went to approve it.
   */
  create(app: string, popup?: ConsentPopup): Promise<MadeLink | OnConsentPage | DecidedInPopup>;
  /** Revokes a link at core here (a passkey step); one already gone is fine. Never leaves the page. */
  revoke(app: string, link: string): Promise<void>;
  /**
   * Asks the consent page to revoke `link`: in the approval window (`popup`),
   * answering its decision, else by leaving, and on return the workspace stops
   * sharing ({@link finishShareConsent}).
   */
  revokeOnConsentPage(app: string, link: string, popup?: ConsentPopup): Promise<OnConsentPage | DecidedInPopup>;
}

/**
 * The consent page requests of core#5848. The pinned mero-js (1.0.0-rc.40)
 * does not type these kinds yet; the node takes them.
 */
export type ShareConsentRequest =
  | {
      kind: "createPublicLink";
      subject: { app: string; label?: string; expiresAt?: number; ratePerMinute?: number };
      returnTo: string;
    }
  | { kind: "revokePublicLink"; subject: { app: string; link: string }; returnTo: string };

/** What this tab sent the person to approve, kept until the page sends them back. */
export interface ShareConsentIntent {
  kind: ShareConsentRequest["kind"];
  /** The workspace (app instance). */
  app: string;
  /** The link to revoke (`revokePublicLink`). */
  link?: string;
  /**
   * The page's route (`#/w/…`) when it left: core takes a `returnTo` without a
   * fragment, so the route comes back from here ({@link resumeShareConsentRoute}).
   */
  route?: string;
}

/** Where the intent waits while the person is on the consent page (this tab only). */
export const SHARE_CONSENT_KEY = "sylence:share-link-consent";

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function session(): KV | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

function keep(intent: ShareConsentIntent, storage: KV | undefined): void {
  try {
    storage?.setItem(SHARE_CONSENT_KEY, JSON.stringify(intent));
  } catch {
    /* no session storage: nothing to finish on return */
  }
}

function forget(storage: KV | undefined): void {
  try {
    storage?.removeItem(SHARE_CONSENT_KEY);
  } catch {
    /* nothing kept */
  }
}

/** The share-link approval this tab is waiting for, if any. */
export function shareConsentIntent(storage: Pick<Storage, "getItem"> | undefined = session()): ShareConsentIntent | null {
  try {
    const raw = storage?.getItem(SHARE_CONSENT_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<ShareConsentIntent> | null;
    if (!v || (v.kind !== "createPublicLink" && v.kind !== "revokePublicLink") || typeof v.app !== "string") return null;
    return {
      kind: v.kind,
      app: v.app,
      ...(typeof v.link === "string" ? { link: v.link } : {}),
      ...(typeof v.route === "string" && v.route.startsWith("#/") ? { route: v.route } : {}),
    };
  } catch {
    return null;
  }
}

/** The node does not know the consent kind (a node before core#5848): it refuses the request's body. */
export class ConsentKindMissing extends Error {
  readonly kind: ShareConsentRequest["kind"];
  constructor(kind: ShareConsentRequest["kind"]) {
    super(kind === "createPublicLink" ? "This node can't turn on public sharing yet." : "This node can't turn off public sharing from here yet.");
    this.name = "ConsentKindMissing";
    this.kind = kind;
  }
}

/** Whether `e` is the node refusing a consent request whose `kind` it does not know. */
export function unknownConsentKind(e: unknown, kind: string): boolean {
  const err = e as { status?: unknown; code?: unknown; message?: unknown } | null;
  if (!err || typeof err !== "object") return false;
  const bad = err.status === 400 || err.status === 422 || err.code === "BAD_REQUEST";
  const message = typeof err.message === "string" ? err.message : "";
  return bad && (/unknown variant/i.test(message) || message.includes(kind));
}

/** Shows the code the node's page shows too, before leaving for it; `false` to stay. */
export type ConsentConfirm = (started: ConsentStarted, action: string) => boolean | Promise<boolean>;

export interface CoreShareLinkOptions {
  /** Runs after each request (keeps the stored session current). */
  after?: () => void;
  /** Default: the shared handoff dialog with the node's code. */
  confirm?: ConsentConfirm;
  /** Where the consent page sends the person back (default: this page, without its `#` route, which core refuses). */
  returnTo?: () => string;
  /** Where the intent is kept (default `sessionStorage`). */
  storage?: KV;
}

function here(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

/** This page's `#/…` route, if it has one. */
function currentRoute(): string | undefined {
  try {
    const hash = globalThis.location?.hash ?? "";
    return hash.startsWith("#/") ? hash : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Back from the consent page in this tab (it came back to {@link here}, with no
 * route): puts the route it left from back, so the person lands on the same
 * meeting. Run before the app reads its route.
 */
export function resumeShareConsentRoute(
  storage: Pick<Storage, "getItem"> | undefined = session(),
  location: Pick<Location, "hash"> = window.location,
): void {
  const route = shareConsentIntent(storage)?.route;
  if (route && !location.hash.startsWith("#/")) location.hash = route;
}

const handoff: ConsentConfirm = (started, action) => confirmConsentHandoff({ code: started.code ?? "", appName: PRODUCT, action });

/** A client that makes public links, may say it is bound, and opens the consent page. */
export type ShareLinkClient = Pick<CalimeroClient, "apps" | "openConsentPage" | "waitForConsent" | "consent"> & MaybeMe;

const CLOSED_POLL_MS = 400;
const WAIT_POLL_MS = 1500;

/** Core's public links through the signed-in client. */
export function coreShareLinks(
  client: ShareLinkClient,
  passkey: () => PasskeyProvider,
  afterOrOptions: (() => void) | CoreShareLinkOptions = {},
): CoreShareLinks {
  const o: CoreShareLinkOptions = typeof afterOrOptions === "function" ? { after: afterOrOptions } : afterOrOptions;
  const after = o.after ?? (() => {});
  const confirm = o.confirm ?? handoff;
  const returnTo = o.returnTo ?? here;

  const bound = () => isFrontendBound(client).catch(() => false);

  /** The consent page in the approval window: waits for the node's decision while this page stays put. */
  async function inPopup(popup: ConsentPopup, request: ShareConsentRequest): Promise<"stayed" | DecidedInPopup> {
    const { win, signal } = popup;
    let cause: "closed" | "returned" | "cancelled" | null = null;
    const ctrl = new AbortController();
    const end = (why: NonNullable<typeof cause>) => {
      cause ??= why;
      ctrl.abort();
    };
    let cancelled = () => {};
    const onCancel = new Promise<"stayed">((resolve) => (cancelled = () => resolve("stayed")));
    const onAbort = () => {
      end("cancelled");
      cancelled();
    };
    if (signal?.aborted) onAbort();
    signal?.addEventListener("abort", onAbort);
    const timer = setInterval(() => win.closed && end("closed"), CLOSED_POLL_MS);
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: unknown } | null;
      if (e.origin === window.location.origin && e.source === win && data?.type === CONSENT_RETURN_MESSAGE) end("returned");
    };
    window.addEventListener("message", onMessage);
    const decide = async (): Promise<DecidedInPopup | "stayed"> => {
      const started = await client.openConsentPage(request as never, {
        navigate: (url) => {
          if (!win.closed) win.location.href = url;
        },
        confirm: async (s) => {
          popup.onStarted?.(s.code ?? (await confirmationCode(s.requestId)), s.url);
          return !signal?.aborted;
        },
      });
      if (signal?.aborted) return "stayed";
      let result = (await client.waitForConsent(started.requestId, {
        intervalMs: WAIT_POLL_MS,
        signal: ctrl.signal,
        ...(typeof started.expiresAt === "number" ? { expiresAt: started.expiresAt } : {}),
      })) as ShareConsentDecision;
      if (signal?.aborted) return "stayed";
      // Closed or back: the decision may have landed after the last poll.
      if (result.status === "pending" && cause) {
        result = (await client.consent.pageResult({ request: started.requestId })) as ShareConsentDecision;
      }
      return { decided: result };
    };
    try {
      return await Promise.race([decide(), onCancel]);
    } finally {
      clearInterval(timer);
      window.removeEventListener("message", onMessage);
      signal?.removeEventListener("abort", onAbort);
      if (!win.closed) win.close();
    }
  }

  async function onConsentPage(
    intent: ShareConsentIntent,
    request: ShareConsentRequest,
    action: string,
    popup?: ConsentPopup,
  ): Promise<OnConsentPage | DecidedInPopup> {
    if (popup && !popup.win.closed) {
      try {
        return await inPopup(popup, request);
      } catch (e) {
        if (unknownConsentKind(e, request.kind)) throw new ConsentKindMissing(request.kind);
        throw e;
      } finally {
        after();
      }
    }
    const storage = o.storage ?? session();
    const route = currentRoute();
    keep(route ? { ...intent, route } : intent, storage);
    let went = false;
    try {
      await client.openConsentPage(request, {
        confirm: async (started) => (went = await confirm(started, action)),
      });
    } catch (e) {
      forget(storage);
      if (unknownConsentKind(e, request.kind)) throw new ConsentKindMissing(request.kind);
      throw e;
    } finally {
      after();
    }
    if (!went) {
      forget(storage);
      return "stayed";
    }
    return "consent";
  }

  const createOnPage = (app: string, popup?: ConsentPopup) =>
    onConsentPage(
      { kind: "createPublicLink", app },
      { kind: "createPublicLink", subject: { app, label: SHARE_LINK_LABEL, ratePerMinute: SHARE_LINK_RATE }, returnTo: returnTo() },
      "Turn on public sharing for this workspace",
      popup,
    );
  const revokeOnPage = (app: string, link: string, popup?: ConsentPopup) =>
    onConsentPage(
      { kind: "revokePublicLink", app, link },
      { kind: "revokePublicLink", subject: { app, link }, returnTo: returnTo() },
      "Turn off public sharing for this workspace",
      popup,
    );

  return {
    viaConsentPage: bound,
    async create(app, popup) {
      if (await bound()) return createOnPage(app, popup);
      let made: { link?: string; token?: string } | undefined;
      try {
        made = await client.apps.publicLinkCreate(
          { app, label: SHARE_LINK_LABEL, ratePerMinute: SHARE_LINK_RATE },
          { confirm: passkeyConfirm(passkey()) },
        );
      } catch (e) {
        if (refusedOnFrontend(e)) return createOnPage(app, popup);
        throw e;
      } finally {
        after();
      }
      if (!made?.link || !made?.token) throw new Error("the node made no public link");
      return { link: made.link, token: made.token };
    },
    async revoke(app, link) {
      try {
        await client.apps.publicLinkRevoke({ app, link }, { confirm: passkeyConfirm(passkey()) }).catch((e: { status?: number }) => {
          if (e?.status !== 404) throw e;
        });
      } finally {
        after();
      }
    },
    revokeOnConsentPage: revokeOnPage,
  };
}

// ── coming back from the consent page ───────────────────────────────────────

/** What came of a share-link approval. */
export interface ShareConsentReturn {
  kind: ShareConsentIntent["kind"];
  /** The workspace now shares (`createPublicLink`) or no longer does (`revokePublicLink`). */
  done: boolean;
  message: string;
}

/** The contract methods a return finishes with. */
export type ShareLinkContract = Pick<MeroSylenceClient, "setShareLink" | "clearShareLink">;

/**
 * Applies the node's decision on a share-link request: an approved
 * `createPublicLink` records the new link and its token in the workspace
 * (`setShareLink`), as the passkey path does; an approved `revokePublicLink`
 * clears the workspace's link (`clearShareLink`). Anything else (declined,
 * still pending because the window was closed, expired) changes nothing.
 */
export async function applyShareConsent(
  kind: ShareConsentIntent["kind"],
  result: ShareConsentDecision,
  act: <T>(fn: (c: ShareLinkContract) => Promise<T>) => Promise<T>,
): Promise<ShareConsentReturn> {
  const on = kind === "createPublicLink";
  if (result.status !== "approved") {
    return { kind, done: false, message: on ? "Not approved. Public sharing stays off." : "Not approved. Public sharing stays on." };
  }
  if (on) {
    const link = typeof result.outcome?.link === "string" ? result.outcome.link : "";
    const token = typeof result.outcome?.token === "string" ? result.outcome.token : "";
    if (!link || !token) return { kind, done: false, message: "The node approved it but sent no link back. Nothing was shared; try again." };
    try {
      await act((c) => c.setShareLink({ link, token, expiresAt: "0" }));
    } catch (e) {
      return { kind, done: false, message: `The public link was made, but this workspace could not record it. ${shareRefusal(e)}` };
    }
    return { kind, done: true, message: "Public sharing is on. Select lines in a meeting and press Share to make a link." };
  }
  try {
    await act((c) => c.clearShareLink());
  } catch (e) {
    return { kind, done: false, message: `The link was revoked, but this workspace could not record it. ${shareRefusal(e)}` };
  }
  return { kind, done: true, message: "Public sharing is off. Every shared excerpt in this workspace stopped opening." };
}

const finishing = new WeakMap<object, Map<string, Promise<ShareConsentReturn | null>>>();

/**
 * On load, after the consent page: the node's decision on the share-link
 * request this tab sent for workspace `app`, read from the node
 * (`resumeConsent`), never from the URL, applied with
 * {@link applyShareConsent}. `null` when this tab waits for no such approval for `app`. Asked once per
 * client and workspace.
 */
export function finishShareConsent(
  client: Pick<CalimeroClient, "resumeConsent">,
  app: string,
  act: <T>(fn: (c: ShareLinkContract) => Promise<T>) => Promise<T>,
  storage: KV | undefined = session(),
): Promise<ShareConsentReturn | null> {
  const byApp = finishing.get(client) ?? new Map<string, Promise<ShareConsentReturn | null>>();
  finishing.set(client, byApp);
  const known = byApp.get(app);
  if (known) return known;
  const run = (async (): Promise<ShareConsentReturn | null> => {
    const intent = shareConsentIntent(storage);
    if (!intent || intent.app !== app) return null;
    const kind = intent.kind;
    let result: ShareConsentDecision | null;
    try {
      result = (await client.resumeConsent()) as typeof result;
    } catch {
      forget(storage);
      return { kind, done: false, message: "This approval did not come from a request made here. Nothing changed." };
    }
    forget(storage);
    if (!result) return null;
    if (result.kind !== kind) return null;
    return applyShareConsent(kind, result, act);
  })();
  byApp.set(app, run);
  return run;
}
