import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  me: vi.fn(),
  openConsentPage: vi.fn(),
  bytesEgressRead: vi.fn(),
  bytesEgressSet: vi.fn(),
  confirmConsentHandoff: vi.fn(),
}));

const client = {
  auth: { me: h.me },
  openConsentPage: h.openConsentPage,
  apps: { bytesEgressRead: h.bytesEgressRead, bytesEgressSet: h.bytesEgressSet },
};
vi.mock("./platform", () => ({ run: (fn: (c: unknown) => Promise<unknown>) => fn(client) }));
vi.mock("./calimero", () => ({ getClient: () => client, after: () => {}, passkey: () => ({}) }));
vi.mock("@calimero-apps/passkey", () => ({ confirmConsentHandoff: h.confirmConsentHandoff }));
vi.mock("../utils/servedByNode", () => ({ nodeBasename: () => "/1.0.0/" }));

import { consentIntent } from "./consent";
import { readPublicLinks, setPublicLinks } from "./publicLinks";

const tick = () => new Promise((r) => setTimeout(r, 0));
let n = 0;
const app = () => `channel-${++n}`;

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  h.confirmConsentHandoff.mockResolvedValue(true);
  h.openConsentPage.mockImplementation(async (_r: unknown, o?: { confirm?: (s: { code: string }) => unknown }) => {
    await o?.confirm?.({ code: "K7Q2" });
  });
});

describe("public links", () => {
  it("reads the switch of the conversation, once for many controls", async () => {
    const id = app();
    h.bytesEgressRead.mockResolvedValue({ on: true, canChange: false });
    const [a, b] = await Promise.all([readPublicLinks(id), readPublicLinks(id)]);
    expect(a).toEqual({ on: true, canChange: false });
    expect(b).toBe(a);
    expect(h.bytesEgressRead).toHaveBeenCalledTimes(1);
    expect(h.bytesEgressRead).toHaveBeenCalledWith({ app: id });
  });

  it("does not keep a failed read", async () => {
    const id = app();
    h.bytesEgressRead.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce({ on: true });
    await expect(readPublicLinks(id)).rejects.toThrow("down");
    expect(await readPublicLinks(id)).toEqual({ on: true });
  });

  it("bound: goes to the consent page and keeps the intent", async () => {
    const id = app();
    h.me.mockResolvedValue({ app: "com.calimero.chat" });
    void setPublicLinks(id, true);
    await tick();
    expect(h.openConsentPage.mock.calls[0]![0]).toMatchObject({ kind: "setBytesEgress", subject: { app: id, on: true } });
    expect(consentIntent()).toEqual({ kind: "setBytesEgress", app: id, on: true });
    expect(h.bytesEgressSet).not.toHaveBeenCalled();
  });

  it("unbound: sets the switch itself, and the next read is fresh", async () => {
    const id = app();
    vi.resetModules(); // `frontendBound` answers once per load
    const { readPublicLinks, setPublicLinks } = await import("./publicLinks");
    h.me.mockResolvedValue({});
    h.bytesEgressSet.mockResolvedValue({});
    h.bytesEgressRead.mockResolvedValueOnce({ on: false }).mockResolvedValueOnce({ on: true });
    await readPublicLinks(id);
    await setPublicLinks(id, true);
    expect(h.bytesEgressSet.mock.calls[0]![0]).toEqual({ app: id, on: true });
    expect(await readPublicLinks(id)).toEqual({ on: true });
  });
});
