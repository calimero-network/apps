import { describe, expect, it, vi } from "vitest";
import { CloudAiNeedsUpdate, cloudAiIntent, cloudAiRequest, finishCloudAiConsent, INFERENCE_PACKAGE, turnOnCloudAi } from "./cloudAi";

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("turning on Cloud AI", () => {
  it("asks the organization to approve every host Private Inference declares", () => {
    expect(cloudAiRequest("org1", "https://sylence.example/")).toEqual({
      kind: "outbound",
      scope: { org: "org1" },
      subject: { package: INFERENCE_PACKAGE },
      returnTo: "https://sylence.example/",
    });
  });

  it("goes to the consent page and keeps the intent until the person comes back", async () => {
    const storage = memory();
    const openConsentPage = vi.fn(async (_r: unknown, o: { confirm: (s: { code?: string }) => Promise<boolean> }) => {
      await o.confirm({ code: "1234" });
      return { requestId: "r1", url: "https://node.example/consent/r1" };
    });
    const went = await turnOnCloudAi({ openConsentPage } as never, "org1", { storage, confirm: () => true, returnTo: "https://s/" });
    expect(went).toBe("consent");
    expect(openConsentPage.mock.calls[0]![0]).toMatchObject({ kind: "outbound", scope: { org: "org1" } });
    expect(cloudAiIntent(storage)?.org).toBe("org1");
  });

  it("forgets the intent when the person stays", async () => {
    const storage = memory();
    const openConsentPage = vi.fn(async (_r: unknown, o: { confirm: (s: { code?: string }) => Promise<boolean> }) => {
      await o.confirm({});
      return { requestId: "r1", url: "" };
    });
    expect(await turnOnCloudAi({ openConsentPage } as never, "org1", { storage, confirm: () => false, returnTo: "https://s/" })).toBe("stayed");
    expect(cloudAiIntent(storage)).toBeNull();
  });

  it("says the cluster needs an update when the node lets the app ask only about itself", async () => {
    const storage = memory();
    const refused = Object.assign(new Error("an app's frontend may ask only about its own package"), { status: 403 });
    const openConsentPage = vi.fn(async () => {
      throw refused;
    });
    await expect(turnOnCloudAi({ openConsentPage } as never, "org1", { storage, returnTo: "https://s/" })).rejects.toBeInstanceOf(CloudAiNeedsUpdate);
    expect(cloudAiIntent(storage)).toBeNull();
  });
});

describe("coming back from the consent page", () => {
  const waiting = () => {
    const storage = memory();
    storage.setItem("sylence:cloud-ai-consent", JSON.stringify({ org: "org1" }));
    return storage;
  };

  it("approved: Cloud AI is on", async () => {
    const r = await finishCloudAiConsent({ resumeConsent: async () => ({ kind: "outbound", status: "approved" }) } as never, waiting());
    expect(r).toEqual({ approved: true, message: expect.stringMatching(/Cloud AI is on/) });
  });

  it("declined: it stays off", async () => {
    const r = await finishCloudAiConsent({ resumeConsent: async () => ({ kind: "outbound", status: "declined" }) } as never, waiting());
    expect(r?.approved).toBe(false);
    expect(r?.message).toMatch(/stays off/);
  });

  it("nothing asked here: nothing to finish", async () => {
    expect(await finishCloudAiConsent({ resumeConsent: vi.fn() } as never, memory())).toBeNull();
  });
});
