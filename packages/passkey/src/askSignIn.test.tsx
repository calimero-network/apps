import { StrictMode } from "react";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureSignInAsk, signInAsked, takeSignInAsk, withSignIn } from "./askSignIn";
import { PasskeySignIn } from "./PasskeySignIn";

const open = (at: string) => {
  window.history.replaceState(null, "", at);
  captureSignInAsk();
};
const shown = (over = {}) => {
  const signIn = vi.fn(async () => {});
  render(
    <StrictMode>
      <PasskeySignIn api={{ busy: false, error: null, signIn, signUp: async () => {}, ...over }} />
    </StrictMode>,
  );
  return signIn;
};

describe("an app opened at its passkey prompt", () => {
  afterEach(() => {
    takeSignInAsk();
    vi.useRealTimers();
  });

  it("asks for the passkey once, and leaves the address clean", () => {
    open(withSignIn("/board?open=a1"));
    expect(window.location.href).toMatch(/\/board\?open=a1$/);
    expect(shown()).toHaveBeenCalledTimes(1);
    expect(shown()).not.toHaveBeenCalled();
  });

  it("gives a page its own fragment back", () => {
    open(withSignIn("/#/form/7?a=1"));
    expect(window.location.href).toMatch(/\/#\/form\/7\?a=1$/);
    expect(signInAsked()).toBe(true);
  });

  it("waits for a click on any other page, and where an invite is to be read first", () => {
    open("/board#connect-feed");
    expect(shown()).not.toHaveBeenCalled();
    open("/#sign-in");
    expect(shown({ hasInvite: true, knownAccount: true })).not.toHaveBeenCalled();
  });

  it("is over once the page has been open a while: signing out does not ask again", () => {
    vi.useFakeTimers();
    open("/#sign-in");
    expect(signInAsked()).toBe(true);
    vi.advanceTimersByTime(30_000);
    expect(signInAsked()).toBe(false);
  });
});
