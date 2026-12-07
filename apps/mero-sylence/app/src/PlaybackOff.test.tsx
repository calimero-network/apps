import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const signedIn = { client: { apps: {} }, passkey: () => ({}), after: vi.fn() };
vi.mock("./sessionContext", () => ({ useMaybeSignedIn: () => signedIn }));

const { PlaybackOff } = await import("./PlaybackOff");

afterEach(cleanup);

describe("PlaybackOff", () => {
  it("lets the owner turn playback on with a passkey, then loads the recording again", async () => {
    const turnOn = vi.fn(async () => {});
    const onTurnedOn = vi.fn();
    render(<PlaybackOff appId="app1" isOwner onTurnedOn={onTurnedOn} turnOn={turnOn} />);
    expect(screen.getByText("Playback is off in this workspace")).toBeTruthy();
    fireEvent.click(screen.getByTestId("turn-on-playback"));
    await waitFor(() => expect(onTurnedOn).toHaveBeenCalled());
    expect(turnOn).toHaveBeenCalledWith(signedIn.client, "app1", signedIn.passkey);
  });

  it("says why when turning it on is refused", async () => {
    const turnOn = vi.fn(async () => {
      throw new Error("only the app's owner or an admin of its organization sets its bytes egress");
    });
    render(<PlaybackOff appId="app1" isOwner onTurnedOn={() => {}} turnOn={turnOn} />);
    fireEvent.click(screen.getByTestId("turn-on-playback"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/sets its bytes egress/);
  });

  it("tells anyone else to ask the owner, with no button", () => {
    render(<PlaybackOff appId="app1" isOwner={false} onTurnedOn={() => {}} />);
    expect(screen.getByText(/Ask the workspace's owner to turn playback on/)).toBeTruthy();
    expect(screen.queryByTestId("turn-on-playback")).toBeNull();
  });
});
