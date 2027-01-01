import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  me: vi.fn(),
  openConsentPage: vi.fn(),
  resumeConsent: vi.fn(),
  bytesEgressRead: vi.fn(),
  bytesEgressSet: vi.fn(),
}));

vi.mock("./client", () => ({
  getApi: () => ({
    client: {
      auth: { me: h.me },
      openConsentPage: h.openConsentPage,
      resumeConsent: h.resumeConsent,
      apps: { bytesEgressRead: h.bytesEgressRead, bytesEgressSet: h.bytesEgressSet },
    },
    after: () => {},
    passkey: () => ({}),
  }),
}));
vi.mock("@calimero-apps/passkey", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@calimero-apps/passkey")>()),
  confirmConsentHandoff: vi.fn(async () => true),
}));

import { CONSENT_INTENT_KEY, captureConsentReturn, consentIntent, returnFromConsent } from "./consent";
import { readPublicLinks, setPublicLinks } from "./publicLinks";

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  sessionStorage.clear();
  Object.values(h).forEach((f) => f.mockReset());
  h.openConsentPage.mockImplementation(async (_r: unknown, o?: { confirm?: (s: { code: string }) => unknown }) => {
    await o?.confirm?.({ code: "K7Q2" });
  });
});

describe("public links", () => {
  it("reads the switch of the board", async () => {
    h.bytesEgressRead.mockResolvedValue({ on: true, canChange: true });
    expect(await readPublicLinks("board-1")).toEqual({ on: true, canChange: true });
    expect(h.bytesEgressRead).toHaveBeenCalledWith({ app: "board-1" });
  });

  it("bound: goes to the consent page, keeps the intent, and changes nothing directly", async () => {
    h.me.mockResolvedValue({ app: "com.calimero.mero-design" });
    void setPublicLinks("board-1", true);
    await tick();
    expect(h.openConsentPage.mock.calls[0]![0]).toMatchObject({
      kind: "setBytesEgress",
      subject: { app: "board-1", on: true },
    });
    expect(consentIntent()).toEqual({ kind: "setBytesEgress", app: "board-1", on: true });
    expect(h.bytesEgressSet).not.toHaveBeenCalled();
  });

  it("unbound: sets the switch itself", async () => {
    h.me.mockResolvedValue({});
    h.bytesEgressSet.mockResolvedValue({});
    await setPublicLinks("board-1", false);
    expect(h.bytesEgressSet.mock.calls[0]![0]).toEqual({ app: "board-1", on: false });
    expect(h.openConsentPage).not.toHaveBeenCalled();
  });

  it("on return: reads the node's decision for the kept intent", async () => {
    sessionStorage.setItem(CONSENT_INTENT_KEY, JSON.stringify({ kind: "setBytesEgress", app: "board-1", on: true }));
    const href = "https://node.example/0.1.0/?request_id=r1&result=approved";
    captureConsentReturn(href);
    h.resumeConsent.mockResolvedValue({ requestId: "r1", kind: "setBytesEgress", status: "approved" });
    expect(await returnFromConsent()).toMatchObject({
      intent: { kind: "setBytesEgress", app: "board-1", on: true },
      approved: true,
    });
    expect(consentIntent()).toBeNull();
  });
});
