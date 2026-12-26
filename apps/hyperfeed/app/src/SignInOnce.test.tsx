import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CORE_PACKAGES } from "./apps";
import { asksEachApp, openable } from "./openable";
import { SessionContext, type SessionApi } from "./session";
import { SignInOnce } from "./SignInOnce";

const refresh = vi.fn(async (_body: object) => ({ refreshToken: "r2" }));
const api = (kind: string) =>
  ({
    session: {
      status: "signed-in",
      target: { kind },
      client: { session: { refreshToken: "r" }, transport: { holder: { prove: async () => ({}) } }, auth: { refresh }, useSession: vi.fn() },
    },
  }) as unknown as SessionApi;
const show = (kind = "cloud") => render(<SignInOnce />, { wrapper: ({ children }) => <SessionContext.Provider value={api(kind)}>{children}</SessionContext.Provider> });

describe("one sign-in for the Hyperfeed apps", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    refresh.mockClear();
  });

  it("opens every app but Pass", () => {
    expect(openable()).toHaveLength(CORE_PACKAGES.length - 1);
    expect(openable()).not.toContain("com.calimero.mero-pass");
  });

  it("is turned off on the node first, then here", async () => {
    show();
    fireEvent.click(screen.getByRole("checkbox"));
    expect((await screen.findByRole("status")).textContent).toMatch(/Each app asks/);
    expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ opens: [] }));
    expect(asksEachApp()).toBe(true);
    expect(openable()).toEqual([]);
  });

  it("stays on when the node does not answer", async () => {
    refresh.mockRejectedValueOnce(new Error("offline"));
    show();
    fireEvent.click(screen.getByRole("checkbox"));
    await screen.findByRole("alert");
    expect(asksEachApp()).toBe(false);
  });

  it("is not offered on a local node", () => {
    show("local");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
