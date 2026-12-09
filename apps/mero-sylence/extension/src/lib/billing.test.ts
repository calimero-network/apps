import { describe, expect, it, vi } from "vitest";
import { PREVIEW_PLAN, accountPlan, buildFlag } from "./billing";
import { creditsLink } from "./appHost";

const auth = { session: { accountId: "a", sessionToken: "tok", refreshToken: "r", expiresAt: 2e12 }, nodeUrl: "https://node.example" };

describe("plan and Cloud AI credits", () => {
  it("is off unless the build turns it on", () => {
    expect(buildFlag("VITE_SYLENCE_BILLING", {})).toBe(false);
    for (const v of ["", "0", "false", "off"]) expect(buildFlag("VITE_SYLENCE_BILLING", { VITE_SYLENCE_BILLING: v })).toBe(false);
    for (const v of ["1", "true", "ON", " yes "]) expect(buildFlag("VITE_SYLENCE_BILLING", { VITE_SYLENCE_BILLING: v })).toBe(true);
  });

  it("turns Cloud AI on with VITE_SYLENCE_CLOUD_AI, off by default", async () => {
    const ready = async (value: string) => {
      vi.stubEnv("VITE_SYLENCE_CLOUD_AI", value);
      vi.resetModules();
      return (await import("./messages")).CLOUD_AI_READY;
    };
    try {
      expect(await ready("")).toBe(false);
      expect(await ready("1")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("without a billing API says the preview answer: Free, no credits", async () => {
    expect(await accountPlan(auth, { api: "" })).toEqual(PREVIEW_PLAN);
  });

  it("asks the billing API with the session", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ credits: 250 }), { status: 200 }));
    expect(await accountPlan(auth, { api: "https://billing.example", fetcher: fetcher as typeof fetch })).toEqual({ plan: "cloud", credits: 250, mock: false });
    const [url, init] = fetcher.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://billing.example/balance");
    expect(init.headers).toMatchObject({ Authorization: "Bearer tok", "X-Calimero-Node": "https://node.example" });
    fetcher.mockResolvedValueOnce(new Response("", { status: 500 }));
    await expect(accountPlan(auth, { api: "https://billing.example", fetcher: fetcher as typeof fetch })).rejects.toThrow(/500/);
  });

  it("opens the web app's Plan to buy calls", () => {
    expect(creditsLink({ origin: "https://sylence.example", version: "0.2.0" })).toBe("https://sylence.example/0.2.0/#/plan");
    expect(creditsLink({ origin: "http://localhost:5173", version: null })).toBe("http://localhost:5173/#/plan");
  });
});
