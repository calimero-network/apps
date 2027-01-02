import { LoginRequired } from "@calimero-network/mero-js";
import { beforeEach, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({ me: vi.fn(), cleared: vi.fn(), made: 0 }));

vi.mock("@calimero-apps/connect", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  connectTarget: async () => ({ kind: "local", nodes: ["http://localhost:2501"] }),
  createClient: async () => ({ made: ++h.made, session: undefined, auth: { me: h.me } }),
  readSignUpPolicy: async () => null,
  SessionStore: class {
    restore = (c: { session?: unknown }) => {
      c.session = { accountId: "acct-1" };
      return true;
    };
    sync = vi.fn();
    keep = vi.fn();
    clear = h.cleared;
  },
}));
vi.mock("@calimero-apps/passkey", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resumeSignUpHere: async () => null,
}));

beforeEach(() => {
  vi.resetModules();
  h.cleared.mockClear();
});

async function opened() {
  const { startCalimero, useCalimero } = await import("./calimero");
  await startCalimero();
  return renderHook(() => useCalimero()).result.current;
}

it("asks to sign in again when the cluster ended the stored session", async () => {
  h.me.mockRejectedValue(new LoginRequired("unknown refresh token"));
  const s = await opened();
  expect(s.status).toBe("signed-out");
  expect(h.cleared).toHaveBeenCalled();
  // A client without the dead session.
  expect(s.signedOutClient?.session).toBeUndefined();
});

it("stays signed in when the node is down", async () => {
  h.me.mockRejectedValue(new TypeError("Failed to fetch"));
  expect((await opened()).status).toBe("signed-in");
  expect(h.cleared).not.toHaveBeenCalled();
});
