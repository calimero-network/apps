/**
 * Plans and Cloud AI credits.
 *
 * - **Free**: everything runs with models on this laptop (speech, notes, insights). Unlimited.
 * - **Cloud AI**: summaries, key points, action items and people insights written by
 *   Cloud AI (`analyzeWithAi`), paid with prepaid credits. A person buys a pack, each
 *   Cloud AI run spends credits, and when the balance runs out Cloud AI stops until they
 *   top up. No subscription; credits do not expire.
 *
 * Everything here is behind `VITE_SYLENCE_BILLING` (off by default): with it off,
 * {@link billing} answers `null` and Cloud AI behaves exactly as before.
 *
 * The balance and the packs come from Calimero Cloud's app billing API (the contract is
 * in `apps/mero-sylence/PRICING.md`), at `VITE_SYLENCE_BILLING_API`. Until that API
 * exists, a build with the flag and no API URL uses {@link mockBilling}: a local,
 * pretend balance kept in this browser. **MOCK: it takes no money and protects
 * nothing.**
 *
 * The check before a run ({@link gateCloudAiRun}) is for the person only: it saves them
 * a run that would be refused. The node and Calimero Cloud must refuse an unpaid run
 * themselves; a page can always be changed to skip this check.
 */

/** What one credit is worth, in US cents. */
export const CREDIT_CENTS = 1;

/** A credit pack, as the checkout sells it. */
export interface Pack {
  id: string;
  /** Price in US cents. */
  priceCents: number;
  credits: number;
}

/** The packs on sale; the API's list wins where there is one. */
export const PACKS: readonly Pack[] = [
  { id: "pack-10", priceCents: 1_000, credits: 1_000 },
  { id: "pack-25", priceCents: 2_500, credits: 2_600 },
  { id: "pack-50", priceCents: 5_000, credits: 5_400 },
];

/** What a meeting is, for pricing one Cloud AI run of it. */
export interface RunShape {
  /** The transcript's length in minutes. */
  minutes: number;
  /** How many people Cloud AI writes notes for (one request each). */
  people: number;
}

/** People a run's base price covers; each one more adds {@link CREDITS_PER_EXTRA_PERSON}. */
export const PEOPLE_INCLUDED = 6;
export const CREDITS_PER_EXTRA_PERSON = 1;
/** The node asks for at most this many people's notes (`MAX_PEOPLE` in logic/src/lib.rs). */
export const MAX_PEOPLE = 50;

/**
 * What one Cloud AI run costs in credits: by transcript length, plus one credit for each
 * person past six. Up to 30 minutes 5, up to 60 minutes 8, longer 10 (the node sends at
 * most 48 KB of transcript per request, so longer meetings cost no more to run).
 */
export function runCredits({ minutes, people }: RunShape): number {
  const base = minutes <= 30 ? 5 : minutes <= 60 ? 8 : 10;
  const counted = Math.min(Math.max(0, Math.round(people)), MAX_PEOPLE);
  return base + Math.max(0, counted - PEOPLE_INCLUDED) * CREDITS_PER_EXTRA_PERSON;
}

/** The typical run a pack is counted in: a one-hour meeting. */
export const TYPICAL_RUN: RunShape = { minutes: 60, people: 4 };

/** About how many runs of `shape` a pack pays for. */
export const runsPerPack = (pack: Pick<Pack, "credits">, shape: RunShape = TYPICAL_RUN) => Math.floor(pack.credits / runCredits(shape));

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

/** One line of the account's credit history. */
export interface Activity {
  id: string;
  /** ISO time. */
  at: string;
  kind: "purchase" | "run" | "refund";
  /** Signed: a purchase or refund adds, a run takes. */
  credits: number;
  note: string;
}

export type Plan = "free" | "cloud";

export interface Balance {
  plan: Plan;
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
  /** What one Cloud AI run of `shape` costs, in credits. */
  estimate(shape: RunShape): number;
  /** MOCK ONLY: take a run's credits, as the server does when it starts a run. */
  simulateRun?(meetingId: string, credits: number): void;
}

/** Whether this build has billing on (`VITE_SYLENCE_BILLING`). */
export function billingFlag(env: Record<string, unknown> = import.meta.env): boolean {
  return /^(1|true|on|yes)$/i.test(String(env.VITE_SYLENCE_BILLING ?? "").trim());
}

export const BILLING_ENABLED = billingFlag();

/** The billing API's base URL (`VITE_SYLENCE_BILLING_API`), or "" for the mock. */
export const BILLING_API: string = String(import.meta.env.VITE_SYLENCE_BILLING_API ?? "").trim().replace(/\/+$/, "");

/** Where a page sends someone to buy credits: the Profile page's Plan & credits. */
export const CREDITS_HASH = "#/credits";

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

/** The real client, against the contract in PRICING.md. */
export function httpBilling(base: string, fetcher: typeof fetch = (...a) => fetch(...a)): BillingClient {
  const call = async (path: string, init: RequestInit = {}) => {
    const token = authToken();
    if (!token) throw new Error("Sign in to see your credits.");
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
      add("purchase", pack.credits, `${dollars(pack.priceCents)} pack (preview, not charged)`);
      return CREDITS_HASH;
    },
    estimate: runCredits,
    simulateRun: (meetingId, credits) => add("run", -credits, `Cloud AI run · meeting ${meetingId.slice(0, 8)}`),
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

/** `1234` cents as "$12.34", whole dollars as "$10". */
export function dollars(cents: number): string {
  const d = cents / 100;
  return Number.isInteger(d) ? `$${d}` : `$${d.toFixed(2)}`;
}

/** The start of the message a refused run shows; {@link aiFailureNotice} knows it. */
export const OUT_OF_CREDITS = "Out of Cloud AI credits";

export type CreditCheck = { ok: true; cost: number; balance: number | null } | { ok: false; cost: number; balance: number; message: string };

/**
 * Whether a Cloud AI run of `shape` may start: the balance covers its cost. When the
 * balance can't be read, the run goes ahead (the server decides; this check is for the
 * person only). With the mock, an allowed run takes its credits here, as the server would.
 */
export async function gateCloudAiRun(client: BillingClient | null, shape: RunShape, meetingId: string): Promise<CreditCheck> {
  if (!client) return { ok: true, cost: 0, balance: null };
  const cost = client.estimate(shape);
  let credits: number;
  try {
    credits = (await client.balance()).credits;
  } catch {
    return { ok: true, cost, balance: null };
  }
  if (credits < cost) {
    const have = credits === 0 ? "you have none left" : `you have ${credits}`;
    return {
      ok: false,
      cost,
      balance: credits,
      message: `${OUT_OF_CREDITS}: this meeting needs ${cost} credits and ${have}. Top up, or use the free local model.`,
    };
  }
  client.simulateRun?.(meetingId, cost);
  return { ok: true, cost, balance: credits };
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
