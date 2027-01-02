import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConsentNotStarted, forgetBoundApp } from "@calimero-apps/connect";

const h = vi.hoisted(() => {
  const client = { auth: { me: vi.fn() }, openConsentPage: vi.fn(), resumeConsent: vi.fn() };
  return { client, after: vi.fn(), confirmConsentHandoff: vi.fn() };
});

vi.mock("./platform", () => ({
  run: (fn: (c: unknown) => Promise<unknown>) => fn(h.client).finally(h.after),
}));
vi.mock("@calimero-apps/passkey", () => ({ confirmConsentHandoff: h.confirmConsentHandoff }));
vi.mock("../utils/servedByNode", () => ({ nodeBasename: () => "/1.0.0/" }));

import { askOrgConsent, consentAction, consentIntent } from "./consent";

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  forgetBoundApp(h.client);
  h.client.openConsentPage.mockImplementation(
    async (_req: unknown, opts: { confirm: (s: { code: string }) => Promise<boolean> }) => {
      await opts.confirm({ code: "ABC-DEF" });
      return { requestId: "r1" };
    },
  );
});

describe("askOrgConsent", () => {
  it("unbound: answers false and leaves the change to the caller", async () => {
    h.client.auth.me.mockResolvedValue({ accountId: "acct-me" });
    await expect(askOrgConsent({ kind: "deleteOrg", org: "o" })).resolves.toBe(false);
    expect(h.client.openConsentPage).not.toHaveBeenCalled();
  });

  it("bound: sends the person to the consent page from Chat's root, keeping the intent and the session", async () => {
    h.client.auth.me.mockResolvedValue({ accountId: "acct-me", app: "chat" });
    h.confirmConsentHandoff.mockResolvedValue(true);
    void askOrgConsent({ kind: "leaveOrg", org: "o" });
    // What `run` does once a request settles; the page is unloading, so it may not wait for the change.
    await vi.waitFor(() => expect(h.after).toHaveBeenCalled());
    expect(h.client.openConsentPage.mock.calls[0]?.[0]).toEqual({
      kind: "leaveOrg",
      subject: { org: "o" },
      returnTo: `${window.location.origin}/1.0.0/`,
    });
    expect(h.confirmConsentHandoff).toHaveBeenCalledWith({
      code: "ABC-DEF",
      appName: "Hyperfeed Chat",
      action: "Leave this workspace's organization",
    });
    expect(consentIntent()).toEqual({ kind: "leaveOrg", org: "o" });
  });

  it("bound, and the person stays: nothing was changed, and says so", async () => {
    h.client.auth.me.mockResolvedValue({ accountId: "acct-me", app: "chat" });
    h.confirmConsentHandoff.mockResolvedValue(false);
    await expect(askOrgConsent({ kind: "renameOrg", org: "o", name: "Acme" })).rejects.toBeInstanceOf(ConsentNotStarted);
    expect(consentIntent()).toBeNull();
  });
});

it("says whether links open for people outside, either way", () => {
  expect(consentAction({ kind: "setBytesEgress", app: "a", on: true })).toMatch(/^Let people outside/);
  expect(consentAction({ kind: "setBytesEgress", app: "a", on: false })).toMatch(/^Stop people outside/);
});
