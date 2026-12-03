import { describe, expect, it, vi } from "vitest";
import { PREVIEW_PLAN, accountPlan, billingFlag } from "./billing";
import { creditsLink } from "./appHost";

const auth = { session: { accountId: "a", sessionToken: "tok", refreshToken: "r", expiresAt: 2e12 }, nodeUrl: "https://node.example" };

describe("plan and Cloud AI credits", () => {
  it("is off unless the build turns it on", () => {
    expect(billingFlag({})).toBe(false);
    expect(billingFlag({ VITE_SYLENCE_BILLING: "1" })).toBe(true);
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

  it("opens the web app's Plan & credits to buy", () => {
    expect(creditsLink({ origin: "https://sylence.example", version: "0.2.0" })).toBe("https://sylence.example/0.2.0/#/credits");
    expect(creditsLink({ origin: "http://localhost:5173", version: null })).toBe("http://localhost:5173/#/credits");
  });
});
