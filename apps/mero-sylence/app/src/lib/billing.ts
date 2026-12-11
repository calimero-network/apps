/**
 * Plans and Cloud AI calls.
 *
 * - **Free**: everything runs with models on this computer (speech, notes, insights).
 *   The models download once. Unlimited.
 * - **Cloud AI**: calls transcribed, saved and analyzed by Cloud AI, with nothing to
 *   download, on any laptop or desktop. Bought in packs of {@link CALLS_PER_PACK} calls
 *   for {@link PACK_PRICE_CENTS} cents. A pack is paid once: nothing renews. When the
 *   calls run out, Cloud AI stops until another pack is bought; the free local models
 *   keep working. Running Cloud AI again on a call that already used one is free.
 *
 * Everything here is behind `VITE_SYLENCE_BILLING` (off by default): with it off,
 * {@link billing} answers `null` and Cloud AI behaves exactly as before.
 *
 * The balance and the packs come from Calimero Cloud's app billing API, at
 * `VITE_SYLENCE_BILLING_API`. Until that API exists, a build with the flag and no API
 * URL uses {@link mockBilling}: a local, pretend balance kept in this browser. **MOCK:
 * it takes no money and protects nothing.**
 *
 * The check before a run ({@link gateCloudAiRun}) is for the person only: it saves them
 * a run that would be refused. Calimero Cloud must refuse an unpaid run itself; a page
 * can always be changed to skip this check.
 */

/** Calls in a pack. */
export const CALLS_PER_PACK = 10;
/** A pack's price, in US cents. */
export const PACK_PRICE_CENTS = 1_400;

/** A pack, as the checkout sells it. `credits`: the calls it adds. */
export interface Pack {
  id: string;
  /** Price in US cents. */
  priceCents: number;
  credits: number;
}

/** The pack on sale; the API's list wins where there is one. */
export const PACKS: readonly Pack[] = [{ id: "calls-10", priceCents: PACK_PRICE_CENTS, credits: CALLS_PER_PACK }];

/** What a meeting is, for a Cloud AI run of it. */
export interface RunShape {
  /** The transcript's length in minutes. */
  minutes: number;
  /** How many people spoke. */
  people: number;
}

/** What one Cloud AI run of a call takes: one call, whatever its length. */
export function runCredits(_shape?: RunShape): number {
  return 1;
}

/** A meeting's shape from its transcript: first line to last, and who spoke. */
export function meetingShape<S extends { startMs: number; endMs: number; speaker: string; name?: string }>(
  segments: readonly S[],
  labelOf: (s: S) => string = (s) => s.name?.trim() || s.speaker,
): RunShape {
  if (!segments.length) return { minutes: 0, people: 0 };
  let start = Infinity;
  let end = 0;
  const people = new Set<string>();
  for (const s of segments) {
    start = Math.min(start, s.startMs);
    end = Math.max(end, s.endMs);
    people.add(labelOf(s));
  }
  return { minutes: Math.max(0, end - start) / 60_000, people: people.size };
}

/** One line of the account's history. */
export interface Activity {
  id: string;
  /** ISO time. */
  at: string;
  kind: "purchase" | "run" | "refund";
  /** Signed calls: a purchase or refund adds, a run takes. */
  credits: number;
  note: string;
}

export type Plan = "free" | "cloud";

export interface Balance {
  plan: Plan;
  /** Calls left. */
  credits: number;
  /** Newest first. */
  recent: Activity[];
}

/** The billing API, as the page uses it. */
export interface BillingClient {
  /** `true` for {@link mockBilling}: the page says it is a preview. */
  readonly mock: boolean;
  balance(): Promise<Balance>;
  packs(): Promise<Pack[]>;
  /** A checkout for `pack`; resolves to the URL to send the person to. */
  checkout(pack: Pack): Promise<string>;
  /** What one Cloud AI run of `shape` takes, in calls. */
  estimate(shape: RunShape): number;
  /** Whether meeting `meetingId` already used a call: running Cloud AI on it again is free. */
  covers?(meetingId: string): Promise<boolean>;
  /** MOCK ONLY: take a run's call, as the server does when it starts a run. */
  simulateRun?(meetingId: string, credits: number): void;
}

/** Whether the build turned flag `name` on: 1, true, on or yes. */
export function buildFlag(name: string, env: Record<string, unknown> = import.meta.env): boolean {
  return /^(1|true|on|yes)$/i.test(String(env[name] ?? "").trim());
}

/** Whether this build has billing on (`VITE_SYLENCE_BILLING`). */
export const BILLING_ENABLED = buildFlag("VITE_SYLENCE_BILLING");

/** The billing API's base URL (`VITE_SYLENCE_BILLING_API`), or "" for the mock. */
export const BILLING_API: string = String(import.meta.env.VITE_SYLENCE_BILLING_API ?? "").trim().replace(/\/+$/, "");

/** Where a page sends someone to buy calls: the Profile page's Plan. */
export const CREDITS_HASH = "#/plan";

const planOf = (credits: number): Plan => (credits > 0 ? "cloud" : "free");

/** A balance as the API sent it, checked. */
export function readBalance(raw: unknown): Balance {
  const o = (raw ?? {}) as { credits?: unknown; recent?: unknown };
  const credits = Number.isFinite(Number(o.credits)) ? Math.max(0, Math.floor(Number(o.credits))) : 0;
  const recent = Array.isArray(o.recent)
    ? o.recent.flatMap((r): Activity[] => {
        const a = (r ?? {}) as Partial<Activity>;
        if (typeof a.id !== "string" || typeof a.at !== "string" || !Number.isFinite(a.credits)) return [];
        const kind = a.kind === "purchase" || a.kind === "refund" ? a.kind : "run";
        return [{ id: a.id, at: a.at, kind, credits: Math.trunc(a.credits!), note: typeof a.note === "string" ? a.note : "" }];
      })
    : [];
  return { plan: planOf(credits), credits, recent };
}

/** Packs as the API sent them, checked; {@link PACKS} when it sent none. */
export function readPacks(raw: unknown): Pack[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { packs?: unknown })?.packs) ? (raw as { packs: unknown[] }).packs : [];
  const packs = list.flatMap((p): Pack[] => {
    const x = (p ?? {}) as Partial<Pack>;
    return typeof x.id === "string" && Number.isInteger(x.priceCents) && x.priceCents! > 0 && Number.isInteger(x.credits) && x.credits! > 0
      ? [{ id: x.id, priceCents: x.priceCents!, credits: x.credits! }]
      : [];
  });
  return packs.length ? packs : [...PACKS];
}

/** The signed-in session's token, for the billing API; set by the session (sessionContext.tsx). */
let authToken: () => string | null = () => null;
let authNode: () => string | null = () => null;

export function bindBillingAuth(token: (() => string | null) | null, node?: (() => string | null) | null): void {
  authToken = token ?? (() => null);
  authNode = node ?? (() => null);
}

/** A random key for one checkout, so a retried request buys once. */
function idempotencyKey(): string {
  const c = globalThis.crypto;
  return c?.randomUUID ? c.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** The real client, against the billing API. */
export function httpBilling(base: string, fetcher: typeof fetch = (...a) => fetch(...a)): BillingClient {
  const call = async (path: string, init: RequestInit = {}) => {
    const token = authToken();
    if (!token) throw new Error("Sign in to see your Cloud AI calls.");
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    const node = authNode();
    if (node) headers["X-Calimero-Node"] = node;
    if (init.body) headers["Content-Type"] = "application/json";
    const res = await fetcher(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
    if (!res.ok) {
      let detail = "";
      try {
        detail = String(((await res.json()) as { detail?: unknown }).detail ?? "");
      } catch {
        /* no JSON body */
      }
      throw new Error(detail || `The billing service answered ${res.status}.`);
    }
    return res.json() as Promise<unknown>;
  };
  return {
    mock: false,
    balance: async () => readBalance(await call("/balance")),
    packs: async () => readPacks(await call("/packs")),
    checkout: async (pack) => {
      const returnUrl = `${window.location.origin}${window.location.pathname}${CREDITS_HASH}`;
      const out = (await call("/checkout", {
        method: "POST",
        body: JSON.stringify({ packId: pack.id, returnUrl }),
        headers: { "Idempotency-Key": idempotencyKey() },
      })) as { url?: unknown };
      if (typeof out.url !== "string" || !/^https:\/\//.test(out.url)) throw new Error("The billing service sent no checkout link.");
      return out.url;
    },
    estimate: runCredits,
  };
}

const MOCK_KEY = "mero-sylence:billing-mock";

/**
 * MOCK: a pretend balance in this browser's storage, for building and trying the flow
 * before the billing API exists. A "purchase" adds the credits at once, without payment;
 * a run takes its credits. Starts on Free with no credits.
 */
export function mockBilling(storage: Pick<Storage, "getItem" | "setItem"> | null = safeLocalStorage()): BillingClient {
  let memory: Balance = { plan: "free", credits: 0, recent: [] };
  const load = (): Balance => {
    try {
      const raw = storage?.getItem(MOCK_KEY);
      return raw ? readBalance(JSON.parse(raw)) : memory;
    } catch {
      return memory;
    }
  };
  const save = (b: Balance) => {
    memory = b;
    try {
      storage?.setItem(MOCK_KEY, JSON.stringify(b));
    } catch {
      /* kept in memory */
    }
  };
  const usedKey = `${MOCK_KEY}:calls`;
  const used = (): string[] => {
    try {
      const raw = storage?.getItem(usedKey);
      const v = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  const add = (kind: Activity["kind"], credits: number, note: string) => {
    const b = load();
    const total = Math.max(0, b.credits + credits);
    const line: Activity = { id: idempotencyKey(), at: new Date().toISOString(), kind, credits, note };
    save({ plan: planOf(total), credits: total, recent: [line, ...b.recent].slice(0, 20) });
  };
  return {
    mock: true,
    balance: async () => load(),
    packs: async () => [...PACKS],
    checkout: async (pack) => {
      add("purchase", pack.credits, `${pack.credits} calls for ${dollars(pack.priceCents)} (preview, not charged)`);
      return CREDITS_HASH;
    },
    estimate: runCredits,
    covers: async (meetingId) => used().includes(meetingId),
    simulateRun: (meetingId, credits) => {
      add("run", -credits, `Cloud AI · call ${meetingId.slice(0, 8)}`);
      try {
        storage?.setItem(usedKey, JSON.stringify([meetingId, ...used()].slice(0, 500)));
      } catch {
        /* not kept */
      }
    },
  };
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

let shared: BillingClient | null | undefined;

/** This build's billing client: `null` with billing off, else the API's, else the mock. */
export function billing(): BillingClient | null {
  if (shared === undefined) shared = BILLING_ENABLED ? (BILLING_API ? httpBilling(BILLING_API) : mockBilling()) : null;
  return shared;
}

/** Tests: use `client` as this build's billing client (`undefined` goes back to the default). */
export function setBillingForTests(client: BillingClient | null | undefined): void {
  shared = client;
}

/**
 * Whether this account has Sylence's premium features (exporting a whole workspace).
 * With billing off (not configured or disabled) everyone has them. With billing on, that
 * means a paid Cloud plan, and a balance that can't be read is not premium. This is the
 * one place that says so.
 *
 * A product gate, not a security boundary: the person can already read everything an
 * export holds.
 */
export async function isPremium(client: BillingClient | null = billing()): Promise<boolean> {
  if (!client) return true;
  try {
    return (await client.balance()).plan === "cloud";
  } catch {
    return false;
  }
}

/** `1234` cents as "$12.34", whole dollars as "$10". */
export function dollars(cents: number): string {
  const d = cents / 100;
  return Number.isInteger(d) ? `$${d}` : `$${d.toFixed(2)}`;
}

/** The start of the message a refused run shows. */
export const OUT_OF_CREDITS = "Out of Cloud AI calls";

/** The failure code of a run refused for want of calls; {@link aiFailureNotice} knows it. */
export const OUT_OF_CREDITS_CODE = "out_of_requests";

export type CreditCheck = { ok: true; cost: number; balance: number | null } | { ok: false; cost: number; balance: number; message: string; code: typeof OUT_OF_CREDITS_CODE };

/**
 * Whether a Cloud AI run of a call may start: the call already used one, or there is one
 * left. When the balance can't be read, the run goes ahead (the server decides; this check
 * is for the person only). With the mock, an allowed run takes its call here, as the
 * server would.
 */
export async function gateCloudAiRun(client: BillingClient | null, shape: RunShape, meetingId: string): Promise<CreditCheck> {
  if (!client) return { ok: true, cost: 0, balance: null };
  if (await client.covers?.(meetingId).catch(() => false)) return { ok: true, cost: 0, balance: null };
  const cost = client.estimate(shape);
  let credits: number;
  try {
    credits = (await client.balance()).credits;
  } catch {
    return { ok: true, cost, balance: null };
  }
  if (credits < cost) {
    return {
      ok: false,
      cost,
      balance: credits,
      code: OUT_OF_CREDITS_CODE,
      message: `${OUT_OF_CREDITS}: you have none left. Buy ${CALLS_PER_PACK} more, or use the free local models.`,
    };
  }
  client.simulateRun?.(meetingId, cost);
  return { ok: true, cost, balance: credits };
}

/**
 * Whether Cloud AI may work on the calls `meetingIds` together (an interview review of a
 * collection): each call that hasn't used one yet takes one, and they must all be covered
 * before anything starts. With the mock, an allowed review takes its calls here.
 */
export async function gateCloudAiCalls(client: BillingClient | null, meetingIds: readonly string[]): Promise<CreditCheck> {
  if (!client) return { ok: true, cost: 0, balance: null };
  const ids = [...new Set(meetingIds)];
  const covered = await Promise.all(ids.map((id) => client.covers?.(id).catch(() => false) ?? Promise.resolve(false)));
  const due = ids.filter((_, i) => !covered[i]);
  if (!due.length) return { ok: true, cost: 0, balance: null };
  const cost = due.length * client.estimate({ minutes: 0, people: 0 });
  let left: number;
  try {
    left = (await client.balance()).credits;
  } catch {
    return { ok: true, cost, balance: null };
  }
  if (left < cost) {
    const need = cost === 1 ? "1 call" : `${cost} calls`;
    const have = left === 0 ? "you have none left" : `you have ${left}`;
    return {
      ok: false,
      cost,
      balance: left,
      code: OUT_OF_CREDITS_CODE,
      message: `${OUT_OF_CREDITS}: this review needs ${need} and ${have}. Interview reviews use Cloud AI: buy ${CALLS_PER_PACK} more to run this one.`,
    };
  }
  for (const id of due) client.simulateRun?.(id, client.estimate({ minutes: 0, people: 0 }));
  return { ok: true, cost, balance: left };
}

/** Whether the balance covers a run of `shape`, without starting one; `true` with billing off or no balance to read. */
export async function canAffordRun(client: BillingClient | null, shape: RunShape): Promise<boolean> {
  if (!client) return true;
  try {
    return (await client.balance()).credits >= client.estimate(shape);
  } catch {
    return true;
  }
}
