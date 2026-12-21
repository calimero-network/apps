import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { PublicLinksSetting } from "./PublicLinksSetting";
import { usePublicLinks, type PublicLinksState } from "./usePublicLinks";

afterEach(cleanup);

const ok = (on: boolean, canChange: boolean): PublicLinksState => ({ status: "ok", on, canChange });
const ASK = "Only the workspace owner or an admin can change this.";

describe("PublicLinksSetting", () => {
  it("offers Turn on to someone who can change it while it is off", () => {
    const onChange = vi.fn();
    render(<PublicLinksSetting state={ok(false, true)} onChange={onChange} />);
    expect(screen.getByText("Public links")).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.queryByText(ASK)).toBeNull();
  });

  it("tells a member who to ask and offers no button", () => {
    render(<PublicLinksSetting state={ok(false, false)} onChange={vi.fn()} />);
    expect(screen.getByText(ASK)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers Turn off while it is on", () => {
    const onChange = vi.fn();
    render(<PublicLinksSetting state={ok(true, true)} onChange={onChange} />);
    expect(screen.getByText("On")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("names what the links are shared out of", () => {
    render(<PublicLinksSetting state={ok(false, true)} onChange={vi.fn()} place="conversation" />);
    expect(screen.getByText("Let people outside this conversation open links you share.")).toBeTruthy();
  });

  it("uses the app's label class for the title", () => {
    render(<PublicLinksSetting state={ok(false, true)} onChange={vi.fn()} titleClassName="app-label" />);
    expect(screen.getByText("Public links").className).toBe("app-label");
  });

  it("says it is checking while loading, with no button", () => {
    render(<PublicLinksSetting state={{ status: "loading", on: false, canChange: false }} onChange={vi.fn()} />);
    expect(screen.getByText("Checking...")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says it could not check on error, with no button", () => {
    render(<PublicLinksSetting state={{ status: "error", on: false, canChange: false }} onChange={vi.fn()} />);
    expect(screen.getByText("Could not check this. Try again later.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows why a change failed", async () => {
    const onChange = vi.fn().mockRejectedValue(new Error("Stayed here"));
    render(<PublicLinksSetting state={ok(false, true)} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Stayed here");
  });
});

describe("usePublicLinks", () => {
  it("reads the switch and the right to change it", async () => {
    const read = vi.fn().mockResolvedValue({ on: true, canChange: true });
    const { result } = renderHook(() => usePublicLinks("app1", read));
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current).toMatchObject(ok(true, true)));
    expect(read).toHaveBeenCalledWith("app1");
  });

  it("treats a missing switch and a missing canChange as off and not changeable", async () => {
    const read = vi.fn().mockResolvedValue({});
    const { result } = renderHook(() => usePublicLinks("app1", read));
    await waitFor(() => expect(result.current).toMatchObject(ok(false, false)));
  });

  it("reads again on reload", async () => {
    const read = vi.fn().mockResolvedValueOnce({ on: false }).mockResolvedValueOnce({ on: true });
    const { result } = renderHook(() => usePublicLinks("app1", read));
    await waitFor(() => expect(result.current.on).toBe(false));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.on).toBe(true));
  });

  it("reports an error when the read fails", async () => {
    const read = vi.fn().mockRejectedValue(new Error("no"));
    const { result } = renderHook(() => usePublicLinks("app1", read));
    await waitFor(() => expect(result.current.status).toBe("error"));
  });
});
