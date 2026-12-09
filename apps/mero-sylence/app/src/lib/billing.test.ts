import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PACKS,
  bindBillingAuth,
  buildFlag,
  canAffordRun,
  dollars,
  gateCloudAiCalls,
  gateCloudAiRun,
  httpBilling,
  meetingShape,
  mockBilling,
  readBalance,
  readPacks,
  runCredits,
  type BillingClient,
} from "./billing";
import { aiFailureNotice, explainAiFailure } from "./analyzeWith";

afterEach(() => {
  localStorage.clear();
  bindBillingAuth(null);
});

describe("what Cloud AI costs", () => {
  it("is $14 for 10 calls, and a call is one meeting whatever its length", () => {
    expect(PACKS).toEqual([{ id: "calls-10", priceCents: 1_400, credits: 10 }]);
    expect(runCredits({ minutes: 12, people: 2 })).toBe(1);
    expect(runCredits({ minutes: 240, people: 40 })).toBe(1);
    expect(dollars(1_400)).toBe("$14");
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

describe("a build flag", () => {
  it("is off unless set to 1, true, on or yes", () => {
    expect(buildFlag("VITE_SYLENCE_BILLING", {})).toBe(false);
    for (const v of ["", "0", "false", "off"]) expect(buildFlag("VITE_SYLENCE_BILLING", { VITE_SYLENCE_BILLING: v })).toBe(false);
    for (const v of ["1", "true", "ON", " yes "]) expect(buildFlag("VITE_SYLENCE_BILLING", { VITE_SYLENCE_BILLING: v })).toBe(true);
  });

  it("turns Cloud AI on with VITE_SYLENCE_CLOUD_AI, off by default", async () => {
    const ready = async (value: string) => {
      vi.stubEnv("VITE_SYLENCE_CLOUD_AI", value);
      vi.resetModules();
      return (await import("./analyzeWith")).CLOUD_AI_READY;
    };
    try {
      expect(await ready("")).toBe(false);
      expect(await ready("1")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe("the mock (preview) client", () => {
  it("starts on Free with no calls; buying adds 10 at once and a call takes one", async () => {
    const b = mockBilling();
    expect(b.mock).toBe(true);
    expect(await b.balance()).toEqual({ plan: "free", credits: 0, recent: [] });
    expect(await b.checkout(PACKS[0]!)).toBe("#/plan");
    let now = await b.balance();
    expect(now.plan).toBe("cloud");
    expect(now.credits).toBe(10);
    expect(now.recent[0]).toMatchObject({ kind: "purchase", credits: 10, note: "10 calls for $14 (preview, not charged)" });
    b.simulateRun!("abcdef0123", 1);
    now = await b.balance();
    expect(now.credits).toBe(9);
    expect(now.recent[0]).toMatchObject({ kind: "run", credits: -1 });
    // Kept in this browser.
    expect((await mockBilling().balance()).credits).toBe(9);
  });
});

describe("the check before a Cloud AI run", () => {
  const hour = { minutes: 50, people: 3 };

  it("refuses when no calls are left, and takes nothing", async () => {
    const b = mockBilling();
    const check = await gateCloudAiRun(b, hour, "m1");
    expect(check).toMatchObject({ ok: false, cost: 1, balance: 0 });
    expect(!check.ok && check.message).toBe("Out of Cloud AI calls: you have none left. Buy 10 more, or use the free local models.");
    expect((await b.balance()).recent).toEqual([]);
    expect(await canAffordRun(b, hour)).toBe(false);
  });

  it("lets a call start when one is left; the mock takes it as the server would", async () => {
    const b = mockBilling();
    await b.checkout(PACKS[0]!);
    expect(await canAffordRun(b, hour)).toBe(true);
    expect(await gateCloudAiRun(b, hour, "m1")).toEqual({ ok: true, cost: 1, balance: 10 });
    expect((await b.balance()).credits).toBe(9);
  });

  it("analyzing the same call again takes nothing", async () => {
    const b = mockBilling();
    await b.checkout(PACKS[0]!);
    await gateCloudAiRun(b, hour, "m1");
    expect(await gateCloudAiRun(b, hour, "m1")).toEqual({ ok: true, cost: 0, balance: null });
    expect((await b.balance()).credits).toBe(9);
  });

  it("lets the run go when billing is off or the balance can't be read: the server decides", async () => {
    expect(await gateCloudAiRun(null, hour, "m1")).toEqual({ ok: true, cost: 0, balance: null });
    const down: BillingClient = { ...mockBilling(), balance: () => Promise.reject(new Error("offline")) };
    expect(await gateCloudAiRun(down, hour, "m1")).toMatchObject({ ok: true, balance: null });
    expect(await canAffordRun(down, hour)).toBe(true);
  });

  it("reads the server's refusal of an unpaid call the same way", () => {
    const said = explainAiFailure("NoCredits: account has 0 calls");
    expect(said).toMatch(/^Out of Cloud AI calls/);
    expect(aiFailureNotice(said)?.buyCredits).toBe(true);
  });

  it("is shown as a callout with Buy 10 calls", () => {
    expect(aiFailureNotice("Out of Cloud AI calls: you have none left.")).toMatchObject({
      title: "Out of Cloud AI calls",
      buyCredits: true,
    });
  });
});

describe("an interview review with Cloud AI", () => {
  it("uses one call per call reviewed, skips calls that already used one, and refuses up front if short", async () => {
    const b = mockBilling();
    const short = await gateCloudAiCalls(b, ["a", "b"]);
    expect(short).toMatchObject({ ok: false, cost: 2, balance: 0 });
    expect(!short.ok && short.message).toBe("Out of Cloud AI calls: this review needs 2 calls and you have none left. Buy 10 more, or review on this computer for free.");
    await b.checkout(PACKS[0]!);
    // "a" was already analyzed: only "b" and "c" are due.
    await gateCloudAiRun(b, { minutes: 30, people: 2 }, "a");
    expect(await gateCloudAiCalls(b, ["a", "b", "c", "c"])).toEqual({ ok: true, cost: 2, balance: 9 });
    expect((await b.balance()).credits).toBe(7);
    // Reviewing the same calls again is free.
    expect(await gateCloudAiCalls(b, ["a", "b", "c"])).toEqual({ ok: true, cost: 0, balance: null });
    expect(await gateCloudAiCalls(null, ["x"])).toEqual({ ok: true, cost: 0, balance: null });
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
        ? ok({ credits: 7, recent: [{ id: "r1", at: "2026-12-01T10:00:00Z", kind: "run", credits: -1, note: "Weekly" }, { bad: true }] })
        : ok({ packs: [{ id: "p", priceCents: 1400, credits: 10 }] }),
    );
    const b = httpBilling("https://billing.example", fetcher as typeof fetch);
    expect(await b.balance()).toEqual({ plan: "cloud", credits: 7, recent: [{ id: "r1", at: "2026-12-01T10:00:00Z", kind: "run", credits: -1, note: "Weekly" }] });
    expect(await b.packs()).toEqual([{ id: "p", priceCents: 1400, credits: 10 }]);
    const init = fetcher.mock.calls[0]![1 as never] as RequestInit;
    expect(init.headers).toMatchObject({ Authorization: "Bearer tok", "X-Calimero-Node": "https://node.example" });
  });

  it("starts a checkout once per click (idempotency key) and only follows an https link", async () => {
    bindBillingAuth(() => "tok");
    const fetcher = vi.fn(async () => ok({ url: "https://checkout.example/s/1" }));
    const b = httpBilling("https://billing.example", fetcher as typeof fetch);
    expect(await b.checkout(PACKS[0]!)).toBe("https://checkout.example/s/1");
    const [url, init] = fetcher.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://billing.example/checkout");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toMatchObject({ packId: "calls-10" });
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBeTruthy();
    fetcher.mockResolvedValueOnce(ok({ url: "javascript:alert(1)" }));
    await expect(b.checkout(PACKS[0]!)).rejects.toThrow(/no checkout link/);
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
