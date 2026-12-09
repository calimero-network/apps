import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({ listRoles: vi.fn() }));
vi.mock("../api/dataSource/clientApiDataSource", () => ({
  ClientApiDataSource: class {
    listRoles = h.listRoles;
  },
}));
vi.mock("../contexts/WebSocketContext", () => ({
  useWebSocketEvents: () => {},
}));

import { useMyChannelRole } from "./useMyChannelRole";

const ME = "a".repeat(64);

beforeEach(() => h.listRoles.mockReset());
afterEach(cleanup);

describe("useMyChannelRole", () => {
  it("reads no role at once when the context changes, before the new role lands", async () => {
    h.listRoles.mockResolvedValueOnce({
      data: [{ identity: ME, role: "Admin" }],
    });
    const { result, rerender } = renderHook(
      ({ ctx }) => useMyChannelRole(ctx, ME),
      { initialProps: { ctx: "ctx-1" } },
    );
    await act(async () => {});
    expect(result.current).toBe("Admin");

    h.listRoles.mockReturnValueOnce(new Promise(() => {}));
    rerender({ ctx: "ctx-2" });
    expect(result.current).toBeNull();
  });
});
