import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BillingApi } from "./api";
import { billingErrorOf, DEFAULT_UNITS, type BillingError, type UnitNames } from "./errors";
import { entitlementStatus, num } from "./format";
import type { Account, BillingStatus, CatalogProduct, ConfirmResult } from "./types";

/** The query parameter Billing adds to the return URL of a paid checkout. */
export const SESSION_PARAM = "billing_session";
/** The query parameter this hook adds to every return URL, so a cancelled checkout is told apart from a visit. */
export const RETURN_PARAM = "billing_return";

/** How a checkout the person came back from went. */
export type CheckoutReturn =
  | { kind: "confirming" }
  /** Paid and credited now. */
  | { kind: "success"; account: Account }
  /** Not paid yet (a slow payment method) or credited before: the balance updates once the payment service says so. */
  | { kind: "pending" }
  | { kind: "cancelled" }
  | { kind: "error"; error: BillingError };

/**
 * The URL the payment service sends the person back to: this page (at `hash`, when given),
 * marked as a return. Billing adds `billing_session=<id>` to it for a paid checkout.
 */
export function returnUrlFor(href: string, hash?: string): string {
  const url = new URL(href);
  url.searchParams.delete(SESSION_PARAM);
  url.searchParams.set(RETURN_PARAM, "1");
  if (hash !== undefined) url.hash = hash;
  return url.toString();
}

/** What `href` says about a return: the checkout session to confirm, and whether it is a return at all. */
export function readReturn(href: string): { sessionId: string | null; returned: boolean } {
  const url = new URL(href);
  const sessionId = url.searchParams.get(SESSION_PARAM);
  return { sessionId: sessionId || null, returned: Boolean(sessionId) || url.searchParams.has(RETURN_PARAM) };
}

/**
 * Whether `url` may be opened as a checkout or the customer portal: an `https:` page, or
 * `http:` on this computer for development (as Billing checks a return URL).
 */
export function isPaymentPageUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"));
  } catch {
    return false;
  }
}

/** `href` without the return's parameters. */
export function cleanReturn(href: string): string {
  const url = new URL(href);
  url.searchParams.delete(SESSION_PARAM);
  url.searchParams.delete(RETURN_PARAM);
  return url.toString();
}

/**
 * Sessions confirmed by this page, by id: one `confirm` per session however often the hook
 * mounts (React's strict mode mounts twice, a second tab of the hook shares the first's).
 */
const confirmations = new Map<string, Promise<ConfirmResult>>();

/** Tests: forget the sessions confirmed so far. */
export function resetConfirmationsForTests(): void {
  confirmations.clear();
}

export interface UseBillingOptions {
  /** How the app names its units, for messages. */
  units?: UnitNames;
  /** The page's hash route the payment service returns to, e.g. `#/billing`. */
  returnHash?: string;
  /** Opens a checkout or portal URL; the browser's location by default. */
  navigate?: (url: string) => void;
  /** The page's URL; `window.location.href` by default. */
  href?: () => string;
  /** Replaces the page's URL without a reload; `history.replaceState` by default. */
  replaceUrl?: (url: string) => void;
}

export interface Billing {
  /** The first read is under way. */
  loading: boolean;
  /** Why the billing could not be read; the page offers `reload`. */
  loadError: BillingError | null;
  /** Why the last action (buy, manage, refresh) failed. */
  actionError: BillingError | null;
  status: BillingStatus | null;
  account: Account | null;
  /** Whether the developer has set billing up: until then nothing is sold or locked. */
  configured: boolean;
  catalog: CatalogProduct[];
  /** The checkout the person came back from, until dismissed. */
  returned: CheckoutReturn | null;
  /** The action under way: a price id being bought, `portal` or `refresh`. */
  busy: string | null;
  /** Units left on `balance`, held units not included. */
  balance(name: string): number;
  /** Whether the workspace has entitlement `name` in good standing. */
  entitled(name: string): boolean;
  /** Starts a checkout of `priceId` and leaves for it. */
  buy(priceId: string): Promise<void>;
  /** Opens the customer portal (invoices, payment method, cancelling). */
  manage(): Promise<void>;
  /** Asks the payment service about anything not settled yet, then reads again. */
  refresh(): Promise<void>;
  reload(): void;
  dismissReturn(): void;
}

/**
 * A workspace's billing for a page: what it has and what is for sale, buying (a redirect to
 * the payment service), coming back (the session confirmed once, the URL cleaned), the
 * customer portal, and loading and error states. `api` `null`: billing off, nothing read.
 */
export function useBilling(api: BillingApi | null, options: UseBillingOptions = {}): Billing {
  const units = options.units ?? DEFAULT_UNITS;
  const opts = useRef(options);
  opts.current = options;
  const href = useCallback(() => opts.current.href?.() ?? window.location.href, []);

  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [catalog, setCatalog] = useState<CatalogProduct[]>([]);
  const [loading, setLoading] = useState(api !== null);
  const [loadError, setLoadError] = useState<BillingError | null>(null);
  const [actionError, setActionError] = useState<BillingError | null>(null);
  const [returned, setReturned] = useState<CheckoutReturn | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  // Read once, as the page opened: the URL is cleaned right after, and strict mode runs
  // the effect below twice.
  const [arrival] = useState(() => ({ href: href(), ...readReturn(href()) }));

  const unitsRef = useRef(units);
  unitsRef.current = units;

  useEffect(() => {
    if (!api) return;
    let live = true;
    setLoading(true);
    setLoadError(null);
    void (async () => {
      try {
        const s = await api.status();
        const c = s.account?.configured ? await api.catalog() : [];
        if (!live) return;
        setStatus(s);
        setCatalog(c);
      } catch (e) {
        if (live) setLoadError(billingErrorOf(e, unitsRef.current));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [api, round]);

  // Back from the payment service: confirm the session once, then clean the URL.
  useEffect(() => {
    if (!api) return;
    const { sessionId, returned: isReturn } = arrival;
    if (!isReturn) return;
    const replace = opts.current.replaceUrl ?? ((url: string) => window.history.replaceState(window.history.state, "", url));
    replace(cleanReturn(href()));
    if (!sessionId) {
      setReturned({ kind: "cancelled" });
      return;
    }
    let live = true;
    setReturned({ kind: "confirming" });
    let pending = confirmations.get(sessionId);
    if (!pending) {
      pending = api.confirm(sessionId);
      confirmations.set(sessionId, pending);
    }
    pending.then(
      (r) => {
        if (!live) return;
        setReturned(r.applied ? { kind: "success", account: r.account } : { kind: "pending" });
        setStatus((s) => (s ? { ...s, account: r.account } : s));
        // A read that started before the confirm answered would show the old balance.
        setRound((n) => n + 1);
      },
      (e: unknown) => {
        confirmations.delete(sessionId);
        if (live) setReturned({ kind: "error", error: billingErrorOf(e, unitsRef.current) });
      },
    );
    return () => {
      live = false;
    };
  }, [api, href, arrival]);

  const leaveFor = useCallback(
    async (key: string, open: () => Promise<{ url: string }>) => {
      setBusy(key);
      setActionError(null);
      try {
        const { url } = await open();
        if (!isPaymentPageUrl(url)) throw new Error("not a payment page");
        (opts.current.navigate ?? ((u: string) => window.location.assign(u)))(url);
      } catch (e) {
        setActionError(billingErrorOf(e, unitsRef.current));
        setBusy(null);
      }
    },
    [],
  );

  const buy = useCallback(
    async (priceId: string) => {
      if (!api) return;
      await leaveFor(priceId, () => api.checkout(priceId, returnUrlFor(href(), opts.current.returnHash)));
    },
    [api, href, leaveFor],
  );

  const manage = useCallback(async () => {
    if (!api) return;
    await leaveFor("portal", () => api.portal(cleanReturn(returnUrlFor(href(), opts.current.returnHash))));
  }, [api, href, leaveFor]);

  const refresh = useCallback(async () => {
    if (!api) return;
    setBusy("refresh");
    setActionError(null);
    try {
      await api.refresh();
      setReturned((r) => (r?.kind === "pending" ? null : r));
      setRound((n) => n + 1);
    } catch (e) {
      setActionError(billingErrorOf(e, unitsRef.current));
    } finally {
      setBusy(null);
    }
  }, [api]);

  const account = status?.account ?? null;
  return useMemo(
    () => ({
      loading,
      loadError,
      actionError,
      status,
      account,
      configured: account?.configured === true,
      catalog,
      returned,
      busy,
      balance: (name: string) => num(account?.balances?.[name]),
      entitled: (name: string) => (account?.entitlements ?? []).some((e) => e.name === name && entitlementStatus(e).tone !== "off"),
      buy,
      manage,
      refresh,
      reload: () => setRound((n) => n + 1),
      dismissReturn: () => setReturned(null),
    }),
    [loading, loadError, actionError, status, account, catalog, returned, busy, buy, manage, refresh],
  );
}
