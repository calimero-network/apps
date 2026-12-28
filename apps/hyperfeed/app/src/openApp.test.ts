import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalimeroClient } from "@calimero-network/mero-js";
import type { Target } from "@calimero-apps/connect";
import { appPage, askedApp, captureOpenAsk, dropAskedApp } from "./openApp";

const CRM = "com.calimero.mero-crm";
const TARGET = { kind: "local" } as unknown as Target;
const client = { packages: { get: vi.fn(async () => null) } } as unknown as CalimeroClient;
const arrive = (open: string, at: string) => {
  window.history.replaceState(null, "", `/1.0.0/?x=1#${new URLSearchParams({ open, at })}`);
  captureOpenAsk();
};

describe("an app that sent someone here to sign in", () => {
  afterEach(() => {
    dropAskedApp();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("is remembered through the sign-in, off the address, for ten minutes", () => {
    vi.useFakeTimers();
    arrive(CRM, "/app/deals/42");
    expect(window.location.href).toMatch(/\/1\.0\.0\/\?x=1$/);
    expect(askedApp()).toEqual({ package: CRM, key: "crm", name: "CRM", at: "/app/deals/42", request: null });
    vi.advanceTimersByTime(10 * 60_000 + 1);
    expect(askedApp()).toBeNull();
  });

  it("is one of Hyperfeed's own", () => {
    arrive("com.evil.app", "/");
    expect(askedApp()).toBeNull();
  });

  it("may be one that sends the feed nothing, which is then told of no feed", async () => {
    const pkg = "com.calimero.mero-support";
    vi.stubEnv("VITE_CALIMERO_APP_ORIGINS", JSON.stringify({ [pkg]: "http://localhost:5185" }));
    window.history.replaceState(null, "", `/#${new URLSearchParams({ open: pkg, at: "/app", request: "1.a" })}`);
    captureOpenAsk();
    const ask = askedApp()!;
    expect(ask).toMatchObject({ key: "support", name: "Support" });
    const get = vi.fn();
    const signedIn = {
      ...client,
      apps: { get },
      session: { refreshToken: "r", accountId: "me" },
      transport: { holder: { prove: async () => ({}) }, refresh: async () => ({ refreshToken: "r" }), json: async () => ({ redirect: "http://localhost:5185/app#state=1.a&box=b" }) },
    } as unknown as CalimeroClient;
    expect(await appPage(signedIn, TARGET, ask, "feed-1")).toBe("http://localhost:5185/app#state=1.a&box=b");
    expect(get).not.toHaveBeenCalled();
  });

  it("opens at the page asked for, at its passkey prompt", async () => {
    vi.stubEnv("VITE_CALIMERO_APP_ORIGINS", JSON.stringify({ [CRM]: "http://localhost:5180" }));
    const to = (at: string) => appPage(client, TARGET, { package: CRM, key: "crm", name: "CRM", at, request: null });
    expect(await to("/app/deals/42?tab=notes")).toBe("http://localhost:5180/app/deals/42?tab=notes#sign-in");
    expect(await to("/#/form/7")).toBe("http://localhost:5180/#sign-in=%2Fform%2F7");
  });

  it("never opens another site, whatever the link says", async () => {
    vi.stubEnv("VITE_CALIMERO_APP_ORIGINS", JSON.stringify({ [CRM]: "http://localhost:5180" }));
    for (const at of ["//evil.example/", "https://evil.example/", "/\\evil.example/", "javascript:alert(1)", "\t//evil.example"]) {
      const url = await appPage(client, TARGET, { package: CRM, key: "crm", name: "CRM", at, request: null });
      expect(new URL(url!).origin).toBe("http://localhost:5180");
    }
  });

  it("opens signed in when this session may open it, and at its prompt when not", async () => {
    vi.stubEnv("VITE_CALIMERO_APP_ORIGINS", JSON.stringify({ [CRM]: "http://localhost:5180" }));
    window.history.replaceState(null, "", `/#${new URLSearchParams({ open: CRM, at: "/deals", request: "1.a" })}`);
    captureOpenAsk();
    const ask = askedApp()!;
    const json = vi.fn(async () => ({ redirect: "http://localhost:5180/deals#state=1.a&box=b" }));
    const signedIn = {
      ...client,
      session: { refreshToken: "r" },
      transport: { holder: { prove: async () => ({}) }, refresh: async () => ({ refreshToken: "r" }), json },
    } as unknown as CalimeroClient;
    expect(await appPage(signedIn, TARGET, ask)).toBe("http://localhost:5180/deals#state=1.a&box=b");
    json.mockRejectedValue(new Error("403"));
    expect(await appPage(signedIn, TARGET, ask)).toBe("http://localhost:5180/deals#sign-in");
  });

  it("is nothing where the cluster has no such app", async () => {
    expect(await appPage(client, TARGET, { package: CRM, key: "crm", name: "CRM", at: "/", request: null })).toBeNull();
  });
});
