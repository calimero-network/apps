/**
 * Plans and Cloud AI calls.
 *
 * - **Free**: everything runs with models on this computer (speech, notes, insights).
 *   The models download once. Unlimited.
 * - **Cloud AI**: calls transcribed, saved and analyzed by Cloud AI, with nothing to
 *   download. One call per meeting (whatever its length), per review and per comparison;
 *   re-running on the same content is free, a changed transcript or brief costs again.
 *   Calls belong to the workspace, not to one person: everyone in it uses them.
 *
 * The calls are kept by the workspace's Billing member (Calimero's Billing, created with
 * each workspace) and sold through the developer's own payment account. The page reaches
 * it through Sylence's own methods (`billingStatus`, `billingCheckout`, ...): a session
 * opened on Sylence's frontend reaches Sylence only. Sylence's backend holds the
 * work's call before it sends anything to Cloud AI and refuses a workspace out of calls
 * (`CloudAi` `no_credits`), whatever this page does; the checks here only spare the person
 * a run that would be refused. Until the developer has set billing up (`configured`),
 * nothing is charged and nothing is locked.
 *
 * Everything here is behind `VITE_SYLENCE_BILLING` (off by default): with it off,
 * {@link billing} answers `null` and Cloud AI behaves exactly as before.
 * `VITE_SYLENCE_BILLING_MOCK` swaps in {@link mockBilling}, for tests and for trying the
 * pages with no node. **MOCK: it takes no money and protects nothing.**
 */
import type { Account, BillingApi, BillingStatus, CatalogProduct, UnitNames } from "@calimero-apps/billing";
import type { MeroSylenceClient } from "../sylenceApi";

/** Calls in the pack the landing page advertises. */
export const CALLS_PER_PACK = 10;
/** That pack's price, in US cents, for the landing page; the catalog decides what is sold. */
export const PACK_PRICE_CENTS = 1_400;

/** The balance Cloud AI calls are kept on (Sylence's `billing::CALLS`). */
export const CALLS = "calls";

/** How the billing components name Sylence's units. */
export const CALL_UNITS: UnitNames = { one: "Cloud AI call", other: "Cloud AI calls" };

/** The billing page. */
export const BILLING_HASH = "#/billing";
/** What one Cloud AI run of a call takes: one call, whatever its length. */
export const CALLS_PER_RUN = 1;

/** The workspace's Cloud AI calls, as the gates read them. */
export interface Balance {
  /** Whether the developer has set billing up: until then nothing is charged or locked. */
  configured: boolean;
  /** Calls left. */
  credits: number;
}

/** Billing, as the page uses it. */
export interface BillingClient {
  /** `true` for {@link mockBilling}: the pages say it is a preview. */
  readonly mock: boolean;
  /** The billing page's calls. */
  readonly api: BillingApi;
  balance(): Promise<Balance>;
  /** Whether meeting `meetingId`'s transcript already used its call (or holds it): re-running Cloud AI on the same content is free. */
  covers(meetingId: string): Promise<boolean>;
  /** Whether a review of meeting `meetingId` for collection `folderId` against its current brief already used its call: reviewing again with the same brief is free. */
  coversReview(folderId: string, meetingId: string): Promise<boolean>;
  /** MOCK ONLY: take the call of the work `key` names (a meeting id, a review or a comparison), as Sylence's backend does when it starts. */
  simulateRun?(key: string): void;
}

/** Whether the build turned flag `name` on: 1, true, on or yes. */
export function buildFlag(name: string, env: Record<string, unknown> = import.meta.env): boolean {
  return /^(1|true|on|yes)$/i.test(String(env[name] ?? "").trim());
}

/** Whether this build has billing on (`VITE_SYLENCE_BILLING`). */
export const BILLING_ENABLED = buildFlag("VITE_SYLENCE_BILLING");

/** MOCK: whether this build uses the in-browser billing (`VITE_SYLENCE_BILLING_MOCK`), for tests and pages without a node. */
export const BILLING_MOCK = buildFlag("VITE_SYLENCE_BILLING_MOCK");

/** A balance from what the workspace has. */
export function balanceOf(status: Pick<BillingStatus, "linked" | "account">): Balance {
  const account = status.account;
  const configured = status.linked && account?.configured === true;
  const credits = Math.max(0, Math.floor(Number(account?.balances?.[CALLS] ?? 0)) || 0);
  return { configured, credits };
}

/** Sylence's pass-through methods as the billing components' {@link BillingApi}. */
export function sylenceBillingApi(client: () => MeroSylenceClient | null): BillingApi {
  const c = () => {
    const bound = client();
    if (!bound) throw new Error("Open a workspace to see its billing.");
    return bound;
  };
  return {
    status: async () => {
      const s = await c().billingStatus();
      return { linked: s.linked, account: s.account, canBuy: s.canBuy, canManage: s.canManage, owner: s.owner };
    },
    catalog: async () => (await c().billingCatalog()) as CatalogProduct[],
    checkout: (priceId, returnUrl) => c().billingCheckout({ priceId, returnUrl }),
    confirm: (sessionId) => c().billingConfirm({ sessionId }),
    portal: (returnUrl) => c().billingPortal({ returnUrl }),
    refresh: async () => {
      const r = await c().billingRefresh();
      return { checked: r.checked, applied: r.applied, error: r.error ?? null };
    },
  };
}

/** The workspace's billing through Sylence: `client` is the open workspace's. */
export function sylenceBilling(client: () => MeroSylenceClient | null): BillingClient {
  const api = sylenceBillingApi(client);
  return {
    mock: false,
    api,
    balance: async () => balanceOf(await api.status()),
    covers: async (meetingId) => {
      const bound = client();
      if (!bound) return false;
      const call = await bound.cloudAiCall({ meetingId });
      return call === "held" || call === "charged";
    },
    coversReview: async (folderId, meetingId) => {
      const bound = client();
      if (!bound) return false;
      const call = await bound.cloudAiReviewCall({ folderId, meetingId });
      return call === "held" || call === "charged";
    },
  };
}

// ── MOCK ────────────────────────────────────────────────────────────────────

const MOCK_KEY = "mero-sylence:billing-mock";

/** MOCK: what the in-browser billing keeps. */
export interface MockLedger {
  configured: boolean;
  calls: number;
  hasCustomer: boolean;
  entitlements: Account["entitlements"];
  /** The work whose call was used: meeting ids, `review:<folder>:<meeting>` and comparisons. */
  charged: string[];
  /** Checkouts started, by session id, with the calls each adds. */
  open: Record<string, number>;
  owner: boolean;
  canBuy: boolean;
  canManage: boolean;
}

/** MOCK: the catalog the preview sells, priced as the landing page says. */
export const MOCK_CATALOG: CatalogProduct[] = [
  {
    priceId: "price_mock_10",
    productName: `${CALLS_PER_PACK} Cloud AI calls`,
    description: "For a few meetings a month.",
    unitAmount: String(PACK_PRICE_CENTS),
    currency: "usd",
    interval: null,
    balance: CALLS,
    units: CALLS_PER_PACK,
    entitlement: null,
    period: null,
  },
  {
    priceId: "price_mock_50",
    productName: "50 Cloud AI calls",
    description: "For a team that meets every day.",
    unitAmount: "5900",
    currency: "usd",
    interval: null,
    balance: CALLS,
    units: 50,
    entitlement: null,
    period: null,
  },
  {
    priceId: "price_mock_team",
    productName: "Team",
    description: "100 calls every month for the whole workspace.",
    unitAmount: "9900",
    currency: "usd",
    interval: "month",
    balance: CALLS,
    units: 100,
    entitlement: "team",
    period: "reset",
  },
];

const MOCK_START: MockLedger = {
  configured: true,
  calls: 0,
  hasCustomer: false,
  entitlements: [],
  charged: [],
  open: {},
  owner: true,
  canBuy: true,
  canManage: true,
};

/**
 * MOCK: billing kept in this browser's storage, for tests and for trying the pages with
 * no node. A checkout returns to the page as Stripe would (with `billing_session`), and
 * confirming it adds the calls without payment; a run takes its call. `checkoutUrl` turns a
 * return URL into the checkout page to open (the return URL itself by default).
 */
export function mockBilling(
  storage: Pick<Storage, "getItem" | "setItem"> | null = safeLocalStorage(),
  { start = {}, checkoutUrl = (back: string) => back }: { start?: Partial<MockLedger>; checkoutUrl?: (back: string) => string } = {},
): BillingClient {
  let memory: MockLedger = { ...MOCK_START, ...start };
  const load = (): MockLedger => {
    try {
      const raw = storage?.getItem(MOCK_KEY);
      return raw ? { ...MOCK_START, ...(JSON.parse(raw) as Partial<MockLedger>) } : memory;
    } catch {
      return memory;
    }
  };
  const save = (l: MockLedger) => {
    memory = l;
    try {
      storage?.setItem(MOCK_KEY, JSON.stringify(l));
    } catch {
      /* kept in memory */
    }
  };
  const account = (l: MockLedger): Account => ({
    balances: { [CALLS]: l.calls },
    entitlements: l.entitlements,
    hasCustomer: l.hasCustomer,
    openSessions: Object.keys(l.open).length,
    configured: l.configured,
  });
  const status = (l: MockLedger): BillingStatus => ({
    linked: true,
    account: account(l),
    canBuy: l.canBuy,
    canManage: l.canManage,
    owner: l.owner,
  });
  let sessions = 0;
  const api: BillingApi = {
    status: async () => status(load()),
    catalog: async () => (load().configured ? MOCK_CATALOG : []),
    checkout: async (priceId, returnUrl) => {
      const product = MOCK_CATALOG.find((p) => p.priceId === priceId);
      if (!product) throw Object.assign(new Error("UnknownPrice"), { appCode: "Billing", fields: { code: "UnknownPrice" } });
      const l = load();
      const sessionId = `cs_mock_${Date.now().toString(36)}_${++sessions}`;
      save({ ...l, open: { ...l.open, [sessionId]: product.units ?? 0 } });
      const back = new URL(returnUrl);
      back.searchParams.set("billing_session", sessionId);
      return { url: checkoutUrl(back.toString()), sessionId };
    },
    confirm: async (sessionId) => {
      const l = load();
      const units = l.open[sessionId];
      if (units === undefined) return { applied: false, account: account(l) };
      const open = { ...l.open };
      delete open[sessionId];
      const next = { ...l, open, calls: l.calls + units, hasCustomer: true };
      save(next);
      return { applied: true, account: account(next) };
    },
    portal: async (returnUrl) => {
      if (!load().canManage) throw Object.assign(new Error("Forbidden"), { appCode: "Forbidden" });
      if (!load().hasCustomer) throw Object.assign(new Error("NoCustomer"), { appCode: "Billing", fields: { code: "NoCustomer" } });
      return { url: returnUrl };
    },
    refresh: async () => ({ checked: "none", applied: false, error: null }),
  };
  return {
    mock: true,
    api,
    balance: async () => balanceOf(status(load())),
    covers: async (meetingId) => load().charged.includes(meetingId),
    coversReview: async (folderId, meetingId) => load().charged.includes(reviewKey(folderId, meetingId)),
    simulateRun: (key) => {
      const l = load();
      if (!l.configured || l.charged.includes(key)) return;
      save({ ...l, calls: Math.max(0, l.calls - 1), charged: [key, ...l.charged].slice(0, 500) });
    },
  };
}

/** MOCK: the key the mock notes a review's call under. */
const reviewKey = (folderId: string, meetingId: string) => `review:${folderId}:${meetingId}`;

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// ── this build's client ─────────────────────────────────────────────────────

/** The open workspace's client, which the billing calls go through. */
let workspaceClient: MeroSylenceClient | null = null;

/** The workspace view binds its client here while it is open (`null` when it closes). */
export function bindBillingWorkspace(client: MeroSylenceClient | null): void {
  workspaceClient = client;
}

let shared: BillingClient | null | undefined;

/** This build's billing client: `null` with billing off, else the workspace's (or the mock). */
export function billing(): BillingClient | null {
  if (shared === undefined) {
    shared = BILLING_ENABLED ? (BILLING_MOCK ? mockBilling() : sylenceBilling(() => workspaceClient)) : null;
  }
  return shared;
}

/** Tests and previews: use `client` as this build's billing client (`undefined` goes back to the default). */
export function setBillingForTests(client: BillingClient | null | undefined): void {
  shared = client;
}

/** `1234` cents as "$12.34", whole dollars as "$10". */
export function dollars(cents: number): string {
  const d = cents / 100;
  return Number.isInteger(d) ? `$${d}` : `$${d.toFixed(2)}`;
}

/** The start of the message a refused run shows. */
export const OUT_OF_CREDITS = "Out of Cloud AI calls";

/** The failure code of a run refused for want of calls (Sylence's `CloudAi` `no_credits`); {@link aiFailureNotice} knows it. */
export const OUT_OF_CREDITS_CODE = "no_credits";

export type CreditCheck = { ok: true; cost: number; balance: number | null } | { ok: false; cost: number; balance: number; message: string; code: typeof OUT_OF_CREDITS_CODE };

/**
 * Whether a Cloud AI run of a call may start: billing is not set up, the call already used
 * its call, or there is one left. When the balance can't be read, the run goes ahead
 * (Sylence's backend decides; this check is for the person only). With the mock, an
 * allowed run takes its call here, as the backend would.
 */
export async function gateCloudAiRun(client: BillingClient | null, meetingId: string): Promise<CreditCheck> {
  if (!client) return { ok: true, cost: 0, balance: null };
  let balance: Balance;
  try {
    balance = await client.balance();
  } catch {
    return { ok: true, cost: CALLS_PER_RUN, balance: null };
  }
  if (!balance.configured) return { ok: true, cost: 0, balance: null };
  if (await client.covers(meetingId).catch(() => false)) return { ok: true, cost: 0, balance: balance.credits };
  const cost = CALLS_PER_RUN;
  if (balance.credits < cost) {
    return {
      ok: false,
      cost,
      balance: balance.credits,
      code: OUT_OF_CREDITS_CODE,
      message: `${OUT_OF_CREDITS}: this workspace has none left. Buy more on the Billing page, or use the free local models.`,
    };
  }
  client.simulateRun?.(meetingId);
  return { ok: true, cost, balance: balance.credits };
}

/**
 * Whether Cloud AI may review the calls `meetingIds` of collection `folderId` and then
 * compare the candidates: each review not already paid for with the current brief takes
 * one call, and the comparison one more; they must all be covered before anything starts.
 * With the mock, an allowed run takes its calls here.
 */
export async function gateCloudAiCalls(client: BillingClient | null, folderId: string, meetingIds: readonly string[]): Promise<CreditCheck> {
  if (!client) return { ok: true, cost: 0, balance: null };
  let balance: Balance;
  try {
    balance = await client.balance();
  } catch {
    return { ok: true, cost: 0, balance: null };
  }
  if (!balance.configured) return { ok: true, cost: 0, balance: null };
  const ids = [...new Set(meetingIds)];
  const covered = await Promise.all(ids.map((id) => client.coversReview(folderId, id).catch(() => false)));
  const due = ids.filter((_, i) => !covered[i]);
  // The comparison after the reviews always uses a call of its own.
  const cost = (due.length + 1) * CALLS_PER_RUN;
  const left = balance.credits;
  if (left < cost) {
    const need = cost === 1 ? "1 call" : `${cost} calls`;
    const have = left === 0 ? "this workspace has none left" : `it has ${left}`;
    return {
      ok: false,
      cost,
      balance: left,
      code: OUT_OF_CREDITS_CODE,
      message: `${OUT_OF_CREDITS}: this review needs ${need} and ${have}. Buy more on the Billing page, or review on this computer for free.`,
    };
  }
  for (const id of due) client.simulateRun?.(reviewKey(folderId, id));
  client.simulateRun?.(`rank:${folderId}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`);
  return { ok: true, cost, balance: left };
}

/** Whether the balance covers a run of `shape`, without starting one; `true` with billing off, not set up, or no balance to read. */
export async function canAffordRun(client: BillingClient | null): Promise<boolean> {
  if (!client) return true;
  try {
    const b = await client.balance();
    return !b.configured || b.credits >= CALLS_PER_RUN;
  } catch {
    return true;
  }
}
