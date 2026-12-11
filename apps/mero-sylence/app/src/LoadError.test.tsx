import { CalimeroError, NotFound, UnavailableError } from "@calimero-network/mero-js";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LoadError } from "./LoadError";
import { plainError } from "./lib/errors";

afterEach(cleanup);

const contract = (appCode: string, message: string) => Object.assign(new Error(message), { appCode });

describe("plainError", () => {
  it("says what a failure means by its code, not the node's words", () => {
    expect(plainError(new UnavailableError("NETWORK", "the node could not be reached: fetch failed"))).toMatch(/can't reach Sylence/i);
    expect(plainError(new CalimeroError(504, "GATEWAY_TIMEOUT", "upstream"))).toMatch(/can't reach Sylence/i);
    expect(plainError(new NotFound("404 NOT_FOUND: app"))).toMatch(/isn't available/i);
    expect(plainError(new CalimeroError(500, "INTERNAL", "panic at x.rs:3"))).toBe("Something went wrong.");
  });

  it("keeps the app's own sentence for its refusals", () => {
    expect(plainError(contract("Forbidden", "only the recorder can do that"))).toBe("only the recorder can do that");
  });
});

describe("LoadError", () => {
  it("shows the plain message, a retry, and the raw error only behind Details", () => {
    const retry = vi.fn();
    render(<LoadError error={new UnavailableError("NETWORK", "the node could not be reached: fetch failed")} onRetry={retry} />);
    expect(screen.getByRole("alert").textContent).toMatch(/can't reach Sylence/i);
    const details = screen.getByText("Details").closest("details")!;
    expect(details.open).toBe(false);
    expect(details.textContent).toMatch(/fetch failed/);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("over data already shown, is a quiet notice that the refresh failed", () => {
    const retry = vi.fn();
    render(<LoadError stale error={new UnavailableError("NETWORK", "down")} onRetry={retry} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/couldn't refresh/i);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
