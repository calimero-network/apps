/**
 * Deleting a workspace with its organization goes through the node's consent
 * page, after the handoff that shows its code. The delete dialog is a modal
 * `<dialog>`; the handoff must show above it and take the clicks, wherever the
 * dialog was opened from. `open` opens the dialog and presses its red button.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coveringModal, installTopLayer } from "./topLayer";

const STARTED = { requestId: "r1", code: "K7Q2-9XMB", url: "https://node.example/consent/r1" };

export function approvalAboveDialog({
  client,
  open,
  kept,
}: {
  /** The session's client: given the node's consent page for the test. */
  client: object;
  open: () => Promise<void>;
  /** After Cancel: the workspace is still there. */
  kept: () => void;
}) {
  let restore: () => void = () => {};
  const navigated = vi.fn();

  beforeEach(() => {
    restore = installTopLayer();
    navigated.mockReset();
    Object.assign(client, {
      openConsentPage: async (_request: unknown, o: { confirm: (s: typeof STARTED) => Promise<boolean> }) => {
        if (await o.confirm(STARTED)) navigated(STARTED.url);
        return STARTED;
      },
    });
  });
  afterEach(() => {
    restore();
    // A handoff left open (a failed test) is mounted on the body, outside what `cleanup` removes.
    document.querySelectorAll(".cp-consent-host").forEach((el) => el.remove());
    delete (client as { openConsentPage?: unknown }).openConsentPage;
  });

  const dialog = () => screen.getByTestId("delete-workspace-dialog") as HTMLDialogElement;

  it("the approval shows above the delete dialog, takes the click and goes to the node's page", async () => {
    await open();
    const handoff = await screen.findByTestId("consent-handoff");
    expect(within(handoff).getByTestId("consent-handoff-code").textContent).toBe(STARTED.code);
    // Nothing modal covers it: the delete dialog is still open (its progress kept), out of the top layer.
    expect(coveringModal(handoff)).toBeNull();
    expect(handoff.closest("[inert]")).toBeNull();
    expect(dialog().open).toBe(true);
    expect(dialog().matches(":modal")).toBe(false);
    const go = within(handoff).getByRole("button", { name: "Continue" });
    await waitFor(() => expect(document.activeElement).toBe(go));
    fireEvent.click(go);
    await waitFor(() => expect(navigated).toHaveBeenCalledWith(STARTED.url));
    await waitFor(() => expect(screen.queryByTestId("consent-handoff")).toBeNull());
    expect(within(dialog()).getByRole("button", { name: "Deleting…" })).toBeTruthy();
  });

  it("Cancel on the approval keeps the workspace and goes back to the delete dialog", async () => {
    await open();
    const handoff = await screen.findByTestId("consent-handoff");
    expect(coveringModal(handoff)).toBeNull();
    fireEvent.click(within(handoff).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("consent-handoff")).toBeNull());
    await waitFor(() => expect(within(dialog()).getByRole("button", { name: "Delete workspace" })).toHaveProperty("disabled", false));
    expect(dialog().matches(":modal")).toBe(true);
    expect(navigated).not.toHaveBeenCalled();
    kept();
  });
}
