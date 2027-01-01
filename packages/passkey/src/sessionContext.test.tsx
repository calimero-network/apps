import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionApi, SessionDeps } from "./session";
import { createSessionContext } from "./sessionContext";

const PACKAGE = "com.example.app";
const RELEASE = { applicationId: "app-1", package: PACKAGE, version: "1.2.0" };
const deps = { env: { DEV: false }, passkey: () => ({}) as never } as unknown as SessionDeps;
const connecting = { session: { status: "connecting" }, store: null, signOut: async () => {} } as unknown as SessionApi;

function signedIn(client: object, sync = vi.fn()): SessionApi {
  return {
    session: { status: "signed-in", client, accountId: "me", target: {} },
    store: { sync },
    signOut: async () => {},
  } as unknown as SessionApi;
}

function make(api: SessionApi, options: { resolveRelease?: boolean; useOnSession?: (v: unknown) => void } = {}) {
  const context = createSessionContext({ appPackage: PACKAGE, defaultDeps: deps, useSession: () => api, ...options });
  const wrapper = ({ children }: { children: ReactNode }) => <context.SessionProvider>{children}</context.SessionProvider>;
  return { ...context, wrapper };
}

afterEach(cleanup);

describe("createSessionContext", () => {
  it("gives a signed-in screen its session, and keeps the stored one current after a request", () => {
    const client = {};
    const sync = vi.fn();
    const c = make(signedIn(client, sync));
    const { result, rerender } = renderHook(() => c.useSignedIn(), { wrapper: c.wrapper });
    expect(result.current).toMatchObject({ client, accountId: "me", source: { package: PACKAGE }, sourcePending: false });
    act(() => result.current.after());
    expect(sync).toHaveBeenCalledWith(client);
    // Effects depend on it: a render must not hand out a new one.
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it("has no signed-in session before there is one, or outside the provider", () => {
    const c = make(connecting);
    expect(renderHook(() => c.useMaybeSignedIn(), { wrapper: c.wrapper }).result.current).toBeNull();
    expect(renderHook(() => c.useMaybeSignedIn()).result.current).toBeNull();
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => c.useSignedIn(), { wrapper: c.wrapper })).toThrow("without a session");
    expect(() => renderHook(() => c.useSessionApi())).toThrow("outside <SessionProvider>");
  });

  it("reads the newest release only for an app that asks for it", async () => {
    const list = vi.fn(async () => ({ items: [RELEASE], nextCursor: null }));
    const client = { applications: { list }, listApplications: list };
    const plain = make(signedIn(client));
    const { result } = renderHook(() => plain.useSignedIn(), { wrapper: plain.wrapper });
    expect(result.current.sourcePending).toBe(false);
    const resolving = make(signedIn(client), { resolveRelease: true });
    const second = renderHook(() => resolving.useSignedIn(), { wrapper: resolving.wrapper });
    expect(second.result.current.sourcePending).toBe(true);
    await waitFor(() => expect(second.result.current.sourcePending).toBe(false));
  });

  it("tells the app's own modules who is signed in before any screen renders", () => {
    const order: string[] = [];
    const c = make(signedIn({}), { useOnSession: () => void order.push("told") });
    renderHook(() => order.push("screen"), { wrapper: c.wrapper });
    expect(order.slice(0, 2)).toEqual(["told", "screen"]);
  });
});
