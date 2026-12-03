import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PACKS,
  bindBillingAuth,
  billingFlag,
  canAffordRun,
  dollars,
  gateCloudAiRun,
  httpBilling,
  meetingShape,
  mockBilling,
  readBalance,
  readPacks,
  runCredits,
  runsPerPack,
  type BillingClient,
} from "./billing";
import { aiFailureNotice, explainAiFailure } from "./analyzeWith";

afterEach(() => {
  localStorage.clear();
  bindBillingAuth(null);
});

describe("what a Cloud AI run costs", () => {
  it("prices by transcript length, plus one credit per person past six", () => {
    expect(runCredits({ minutes: 12, people: 2 })).toBe(5);
    expect(runCredits({ minutes: 30, people: 6 })).toBe(5);
    expect(runCredits({ minutes: 30.5, people: 3 })).toBe(8);
    expect(runCredits({ minutes: 60, people: 4 })).toBe(8);
    expect(runCredits({ minutes: 61, people: 4 })).toBe(10);
    expect(runCredits({ minutes: 240, people: 4 })).toBe(10);
    expect(runCredits({ minutes: 45, people: 9 })).toBe(11);
    // The node writes notes for at most 50 people.
    expect(runCredits({ minutes: 45, people: 500 })).toBe(8 + 44);
  });

  it("says how many one-hour meetings a pack pays for", () => {
    expect(PACKS.map((p) => runsPerPack(p))).toEqual([125, 325, 675]);
    expect(dollars(1_000)).toBe("$10");
    expect(dollars(1_250)).toBe("$12.50");
  });

  it("reads a meeting's length and people from its transcript", () => {
    const segs = [
      { startMs: 1_000, endMs: 5_000, speaker: "you", name: "" },
      { startMs: 6_000, endMs: 30 * 60_000 + 1_000, speaker: "others", name: "Eve" },
      { startMs: 7_000, endMs: 9_000, speaker: "others", name: "Eve " },
    ];
    expect(meetingShape(segs)).toEqual({ minutes: 30, people: 2 });
    expect(meetingShape([])).toEqual({ minutes: 0, people: 0 });
    expect(meetingShape(segs, () => "one").people).toBe(1);
  });
});

describe("the flag", () => {
  it("is off unless set", () => {
    expect(billingFlag({})).toBe(false);
    expect(billingFlag({ VITE_SYLENCE_BILLING: "" })).toBe(false);
    expect(billingFlag({ VITE_SYLENCE_BILLING: "0" })).toBe(false);
    expect(billingFlag({ VITE_SYLENCE_BILLING: "1" })).toBe(true);
    expect(billingFlag({ VITE_SYLENCE_BILLING: "true" })).toBe(true);
  });
});

describe("the mock (preview) client", () => {
  it("starts on Free with no credits; a purchase adds credits at once and a run takes them", async () => {
    const b = mockBilling();
    expect(b.mock).toBe(true);
    expect(await b.balance()).toEqual({ plan: "free", credits: 0, recent: [] });
    expect(await b.checkout(PACKS[0]!)).toBe("#/credits");
    let now = await b.balance();
    expect(now.plan).toBe("cloud");
    expect(now.credits).toBe(1_000);
    expect(now.recent[0]).toMatchObject({ kind: "purchase", credits: 1_000 });
    b.simulateRun!("abcdef0123", 8);
    now = await b.balance();
    expect(now.credits).toBe(992);
    expect(now.recent[0]).toMatchObject({ kind: "run", credits: -8 });
    // Kept in this browser.
    expect((await mockBilling().balance()).credits).toBe(992);
  });
});

describe("the check before a Cloud AI run", () => {
  const hour = { minutes: 50, people: 3 };

  it("refuses when the balance doesn't cover the run, and takes nothing", async () => {
    const b = mockBilling();
    const check = await gateCloudAiRun(b, hour, "m1");
    expect(check).toMatchObject({ ok: false, cost: 8, balance: 0 });
    expect(!check.ok && check.message).toMatch(/^Out of Cloud AI credits: this meeting needs 8 credits and you have none left/);
    expect((await b.balance()).recent).toEqual([]);
    expect(await canAffordRun(b, hour)).toBe(false);
  });

  it("lets a covered run start; the mock takes its credits as the server would", async () => {
    const b = mockBilling();
    await b.checkout(PACKS[0]!);
    expect(await canAffordRun(b, hour)).toBe(true);
    expect(await gateCloudAiRun(b, hour, "m1")).toEqual({ ok: true, cost: 8, balance: 1_000 });
    expect((await b.balance()).credits).toBe(992);
  });

  it("lets the run go when billing is off or the balance can't be read: the server decides", async () => {
    expect(await gateCloudAiRun(null, hour, "m1")).toEqual({ ok: true, cost: 0, balance: null });
    const down: BillingClient = { ...mockBilling(), balance: () => Promise.reject(new Error("offline")) };
    expect(await gateCloudAiRun(down, hour, "m1")).toMatchObject({ ok: true, balance: null });
    expect(await canAffordRun(down, hour)).toBe(true);
  });

  it("reads the server's refusal of an unpaid run the same way", () => {
    const said = explainAiFailure("NoCredits: account has 2 credits, the run needs 8");
    expect(said).toMatch(/^Out of Cloud AI credits/);
    expect(aiFailureNotice(said)?.buyCredits).toBe(true);
  });

  it("is shown as a callout with Buy credits", () => {
    expect(aiFailureNotice("Out of Cloud AI credits: this meeting needs 8 credits and you have 3.")).toMatchObject({
      title: "Out of Cloud AI credits",
      buyCredits: true,
    });
  });
});

describe("the API client", () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

  it("needs a signed-in session", async () => {
    const fetcher = vi.fn();
    await expect(httpBilling("https://billing.example", fetcher).balance()).rejects.toThrow(/Sign in/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reads the balance and packs with the session's token", async () => {
    bindBillingAuth(() => "tok", () => "https://node.example");
    const fetcher = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith("/balance")
        ? ok({ credits: 42, recent: [{ id: "r1", at: "2026-12-01T10:00:00Z", kind: "run", credits: -8, note: "Weekly" }, { bad: true }] })
        : ok({ packs: [{ id: "p", priceCents: 1500, credits: 1500 }] }),
    );
    const b = httpBilling("https://billing.example", fetcher as typeof fetch);
    expect(await b.balance()).toEqual({ plan: "cloud", credits: 42, recent: [{ id: "r1", at: "2026-12-01T10:00:00Z", kind: "run", credits: -8, note: "Weekly" }] });
    expect(await b.packs()).toEqual([{ id: "p", priceCents: 1500, credits: 1500 }]);
    const init = fetcher.mock.calls[0]![1 as never] as RequestInit;
    expect(init.headers).toMatchObject({ Authorization: "Bearer tok", "X-Calimero-Node": "https://node.example" });
  });

  it("starts a checkout once per click (idempotency key) and only follows an https link", async () => {
    bindBillingAuth(() => "tok");
    const fetcher = vi.fn(async () => ok({ url: "https://checkout.example/s/1" }));
    const b = httpBilling("https://billing.example", fetcher as typeof fetch);
    expect(await b.checkout(PACKS[1]!)).toBe("https://checkout.example/s/1");
    const [url, init] = fetcher.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://billing.example/checkout");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toMatchObject({ packId: "pack-25" });
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBeTruthy();
    fetcher.mockResolvedValueOnce(ok({ url: "javascript:alert(1)" }));
    await expect(b.checkout(PACKS[1]!)).rejects.toThrow(/no checkout link/);
  });

  it("puts the service's reason in the error", async () => {
    bindBillingAuth(() => "tok");
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ detail: "Billing is not configured" }), { status: 503 }));
    await expect(httpBilling("https://billing.example", fetcher as typeof fetch).balance()).rejects.toThrow("Billing is not configured");
  });

  it("checks what it reads", () => {
    expect(readBalance({ credits: -5 })).toEqual({ plan: "free", credits: 0, recent: [] });
    expect(readBalance(null).credits).toBe(0);
    expect(readPacks([{ id: "x", priceCents: 0, credits: 1 }])).toEqual([...PACKS]);
  });
});
