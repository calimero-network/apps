import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConsentNotStarted } from "./consent";
import { orgChangeRequest, orgTrip, type OrgChange } from "./orgTrip";

const KEY = "test:change";
const RETURN = "https://app.example/?request_id=req-1&result=approved";
const confirm = vi.fn(async (_s: { code?: string | null }, _i: OrgChange) => true);
const trip = orgTrip({ key: KEY, returnTo: () => "https://app.example/", confirm });

function client(app: string | null) {
  return {
    auth: { me: async () => ({ app }) },
    openConsentPage: vi.fn(async (_request: unknown, options: { confirm: (s: unknown) => Promise<boolean> }) => {
      await options.confirm({ requestId: "req-1", code: "ABC-DEF" });
      return { requestId: "req-1", code: "ABC-DEF" };
    }),
  } as never as Parameters<typeof trip.start>[0] & { openConsentPage: ReturnType<typeof vi.fn> };
}

const resuming = (answer: unknown) => ({ resumeConsent: vi.fn(async () => answer) }) as never;

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  confirm.mockClear();
  confirm.mockResolvedValue(true);
});

describe("orgChangeRequest", () => {
  it("writes each kind as core takes it, without what the app kept with it", () => {
    const at = "https://app.example/";
    const subject = (change: OrgChange) => orgChangeRequest(change, at);
    expect(subject({ kind: "setMemberRole", org: "o", account: "a", role: "admin", name: "Bob" } as OrgChange)).toEqual({
      kind: "setMemberRole",
      subject: { org: "o", account: "a", role: "admin" },
      returnTo: at,
    });
    expect(subject({ kind: "removeMember", org: "o", account: "a" })).toMatchObject({ subject: { org: "o", account: "a" } });
    expect(subject({ kind: "leaveOrg", org: "o" })).toMatchObject({ kind: "leaveOrg", subject: { org: "o" } });
    expect(subject({ kind: "deleteOrg", org: "o" })).toMatchObject({ kind: "deleteOrg", subject: { org: "o" } });
    expect(subject({ kind: "renameOrg", org: "o", name: "Acme" })).toMatchObject({ subject: { org: "o", name: "Acme" } });
    expect(subject({ kind: "setCapabilities", org: "o", capabilities: 5 })).toHaveProperty("subject", { org: "o", capabilities: 5 });
    expect(subject({ kind: "setBytesEgress", app: "a", on: true })).toMatchObject({ subject: { app: "a", on: true } });
  });
});

describe("going to the page", () => {
  it("an unbound session is left to make the change itself", async () => {
    const c = client(null);
    expect(await trip.ask(c, { kind: "leaveOrg", org: "o" })).toBe(false);
    expect(c.openConsentPage).not.toHaveBeenCalled();
    expect(trip.kept()).toBeNull();
  });

  it("a bound one keeps the change, after the app's dialog with the page's code", async () => {
    const intent: OrgChange = { kind: "leaveOrg", org: "o" };
    expect(await trip.start(client("com.example.app"), intent)).toBe(true);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ code: "ABC-DEF" }), intent);
    expect(trip.kept()).toEqual(intent);
  });

  it("keeps nothing when the person stays, or the node refuses the request", async () => {
    confirm.mockResolvedValue(false);
    await expect(trip.start(client("a"), { kind: "leaveOrg", org: "o" })).rejects.toBeInstanceOf(ConsentNotStarted);
    expect(trip.kept()).toBeNull();
    const c = client("a");
    c.openConsentPage.mockRejectedValue(new Error("refused"));
    await expect(trip.start(c, { kind: "leaveOrg", org: "o" })).rejects.toThrow("refused");
    expect(trip.kept()).toBeNull();
  });
});

describe("back from the page", () => {
  const keep = (v: unknown) => sessionStorage.setItem(KEY, JSON.stringify(v));

  it("pairs the node's decision with what was asked, forgets it and tidies the address", async () => {
    keep({ kind: "renameOrg", org: "o", name: "Acme" });
    window.history.replaceState(null, "", "/teams?tab=1&request_id=req-1&result=approved");
    const result = { requestId: "req-1", kind: "renameOrg", status: "declined" };
    expect(await trip.resume(resuming(result))).toEqual({
      intent: { kind: "renameOrg", org: "o", name: "Acme" },
      result,
      approved: false,
    });
    expect(trip.kept()).toBeNull();
    expect(window.location.search).toBe("?tab=1");
  });

  it("does not take another request's decision for its own", async () => {
    keep({ kind: "leaveOrg", org: "o" });
    const back = await trip.resume(resuming({ requestId: "r", kind: "deleteOrg", status: "approved" }), RETURN);
    expect(back).toMatchObject({ intent: null, approved: true });
  });

  it("passes on the refusal of a return this tab did not start", async () => {
    keep({ kind: "leaveOrg", org: "o" });
    const resumeConsent = vi.fn(async () => Promise.reject(new Error("CONSENT_NOT_STARTED")));
    await expect(trip.resume({ resumeConsent } as never, RETURN)).rejects.toThrow("CONSENT_NOT_STARTED");
    expect(trip.kept()).toBeNull();
  });
});
