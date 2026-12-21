import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PasskeyProvider } from "@calimero-network/mero-js";

vi.mock("@calimero-apps/passkey", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@calimero-apps/passkey")>()),
  confirmConsentHandoff: vi.fn(async () => true),
}));

import { ORG_INTENT_KEY, orgIntent, returnFromOrgConsent, returnMessage } from "./orgConsent";
import { readPublicLinks, setPublicLinks } from "./publicLinks";

const passkey = () => ({}) as PasskeyProvider;
const tick = () => new Promise((r) => setTimeout(r, 0));

function fakeClient(app?: string) {
  const openConsentPage = vi.fn(async (_r: unknown, o?: { confirm?: (s: { code: string }) => unknown }) => {
    await o?.confirm?.({ code: "K7Q2" });
  });
  const bytesEgressRead = vi.fn();
  const bytesEgressSet = vi.fn().mockResolvedValue({});
  const resumeConsent = vi.fn();
  const client = {
    auth: { me: async () => ({ app }) },
    apps: { bytesEgressRead, bytesEgressSet },
    openConsentPage,
    resumeConsent,
  };
  return { client: client as never, openConsentPage, bytesEgressRead, bytesEgressSet, resumeConsent };
}

beforeEach(() => sessionStorage.clear());

describe("public links", () => {
  it("reads the switch of the document", async () => {
    const f = fakeClient();
    f.bytesEgressRead.mockResolvedValue({ on: false, canChange: true });
    expect(await readPublicLinks(f.client, "doc-1")).toEqual({ on: false, canChange: true });
    expect(f.bytesEgressRead).toHaveBeenCalledWith({ app: "doc-1" });
  });

  it("bound: goes to the consent page, keeps the intent, and changes nothing directly", async () => {
    const f = fakeClient("com.calimero.mero-pixart");
    void setPublicLinks(f.client, "doc-1", true, passkey);
    await tick();
    expect(f.openConsentPage.mock.calls[0]![0]).toMatchObject({
      kind: "setBytesEgress",
      subject: { app: "doc-1", on: true },
    });
    expect(orgIntent()).toEqual({ kind: "setBytesEgress", app: "doc-1", on: true });
    expect(f.bytesEgressSet).not.toHaveBeenCalled();
  });

  it("unbound: sets the switch itself", async () => {
    const f = fakeClient();
    await setPublicLinks(f.client, "doc-1", false, passkey);
    expect(f.bytesEgressSet.mock.calls[0]![0]).toEqual({ app: "doc-1", on: false });
    expect(f.openConsentPage).not.toHaveBeenCalled();
  });

  it("on return: reads the node's decision and says what changed", async () => {
    const f = fakeClient();
    sessionStorage.setItem(ORG_INTENT_KEY, JSON.stringify({ kind: "setBytesEgress", app: "doc-1", on: true }));
    f.resumeConsent.mockResolvedValue({ requestId: "r1", kind: "setBytesEgress", status: "approved" });
    const back = await returnFromOrgConsent(f.client, "https://node.example/?request_id=r1&result=approved");
    expect(back).toEqual({ kind: "bytesEgress", on: true });
    expect(returnMessage(back!)).toEqual(["Public links are on for this document.", "success"]);
    expect(orgIntent()).toBeNull();
  });

  it("on return: a declined request changes nothing", async () => {
    const f = fakeClient();
    sessionStorage.setItem(ORG_INTENT_KEY, JSON.stringify({ kind: "setBytesEgress", app: "doc-1", on: true }));
    f.resumeConsent.mockResolvedValue({ requestId: "r1", kind: "setBytesEgress", status: "declined" });
    expect(await returnFromOrgConsent(f.client, "https://node.example/?request_id=r1&result=declined")).toEqual({
      kind: "declined",
    });
  });
});
