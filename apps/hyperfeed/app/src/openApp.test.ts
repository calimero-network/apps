import { afterEach, describe, expect, it, vi } from "vitest";
import type { Target } from "@calimero-apps/connect";
import { appPage, askedApp, captureOpenAsk, dropAskedApp } from "./openApp";

const CRM = "com.calimero.mero-crm";
const TARGET = { kind: "local" } as unknown as Target;
const client = { packages: { get: vi.fn(async () => null) } } as unknown as Parameters<typeof appPage>[0];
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
    expect(askedApp()).toEqual({ package: CRM, name: "CRM", at: "/app/deals/42" });
    vi.advanceTimersByTime(10 * 60_000 + 1);
    expect(askedApp()).toBeNull();
  });

  it("is one of Hyperfeed's own", () => {
    arrive("com.evil.app", "/");
    expect(askedApp()).toBeNull();
  });

  it("opens at the page asked for, at its passkey prompt", async () => {
    vi.stubEnv("VITE_CALIMERO_APP_ORIGINS", JSON.stringify({ [CRM]: "http://localhost:5180" }));
    const to = (at: string) => appPage(client, TARGET, { package: CRM, name: "CRM", at });
    expect(await to("/app/deals/42?tab=notes")).toBe("http://localhost:5180/app/deals/42?tab=notes#sign-in");
    expect(await to("/#/form/7")).toBe("http://localhost:5180/#sign-in=%2Fform%2F7");
  });

  it("never opens another site, whatever the link says", async () => {
    vi.stubEnv("VITE_CALIMERO_APP_ORIGINS", JSON.stringify({ [CRM]: "http://localhost:5180" }));
    for (const at of ["//evil.example/", "https://evil.example/", "/\\evil.example/", "javascript:alert(1)", "\t//evil.example"]) {
      const url = await appPage(client, TARGET, { package: CRM, name: "CRM", at });
      expect(new URL(url!).origin).toBe("http://localhost:5180");
    }
  });

  it("is nothing where the cluster has no such app", async () => {
    expect(await appPage(client, TARGET, { package: CRM, name: "CRM", at: "/" })).toBeNull();
  });
});
