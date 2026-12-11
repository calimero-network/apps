import { LoginRequired, type CalimeroClient } from "@calimero-network/mero-js";
import { SessionStore, type Target } from "@calimero-apps/connect";
import { withRoutes } from "@calimero-apps/connect/testing";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const TARGET: Target = { kind: "local", nodes: ["http://127.0.0.1:2428"] };
const SESSION = {
  accountId: "acct-dead",
  sessionToken: "s",
  refreshToken: "r",
  expiresAt: 9e12,
};

const fake = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@calimero-apps/connect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@calimero-apps/connect")>()),
  connectTarget: async () => TARGET,
  createClient: async () => fake.client,
}));

it("drops a stored session the node refuses to refresh, and starts signed out", async () => {
  const client = withRoutes({
    session: undefined as typeof SESSION | undefined,
    useSession(s: typeof SESSION) {
      client.session = s;
    },
    me: vi.fn(async () => {
      throw new LoginRequired("unknown refresh token");
    }),
    signUpPolicy: vi.fn(async () => undefined),
    transport: { signOut: vi.fn() },
  });
  fake.client = client as unknown as CalimeroClient;
  const { startCalimero, useCalimero } = await import("./calimero");
  const key = new SessionStore("mero-chat", TARGET).key;
  localStorage.setItem(key, JSON.stringify(SESSION));

  const { result } = renderHook(() => useCalimero());
  await startCalimero();

  await waitFor(() => expect(result.current.status).toBe("signed-out"));
  expect(localStorage.getItem(key)).toBeNull();
});
