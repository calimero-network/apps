import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EngineChoiceDialog } from "./EngineChoiceDialog";
import type { BillingClient } from "./lib/billing";

afterEach(cleanup);

const localModel = { repo: "onnx-community/Qwen2.5-0.5B-Instruct", sizeMb: 483 };

const billing: BillingClient = {
  mock: true,
  balance: async () => ({ plan: "cloud", credits: 7, recent: [] }),
  packs: async () => [],
  checkout: async () => "",
  estimate: () => 1,
};

function setup(over: Partial<Parameters<typeof EngineChoiceDialog>[0]> = {}) {
  const props = {
    title: "Replace the current summary?",
    warning: "Any changes made to the current one by hand are lost.",
    confirmLabel: "Write summary",
    value: "local" as const,
    onChange: vi.fn(),
    onCancel: vi.fn(),
    onConfirm: vi.fn(),
    localModel,
    modelsMissing: async () => [],
    billing: null,
    cloudDisabled: true,
    ...over,
  };
  render(<EngineChoiceDialog {...props} />);
  return props;
}

describe("EngineChoiceDialog", () => {
  it("offers this laptop, with its model's size and whether it's downloaded, and Cloud AI as coming soon", async () => {
    const props = setup();
    const dialog = screen.getByRole("dialog", { name: "Replace the current summary?" });
    const local = within(dialog).getByRole("radio", { name: /On this laptop/ });
    expect(local.getAttribute("aria-checked")).toBe("true");
    expect(local.textContent).toContain("Free");
    expect(local.textContent).toContain("Private");
    expect(await within(dialog).findByText("Model downloaded (483 MB)")).toBeTruthy();
    const cloud = within(dialog).getByRole("radio", { name: /Cloud AI/ });
    expect(cloud.hasAttribute("disabled")).toBe(true);
    expect(cloud.textContent).toContain("Coming soon");
    expect(dialog.textContent).toContain("by hand are lost");
    fireEvent.click(within(dialog).getByRole("button", { name: /Write summary/ }));
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("says the model downloads once when it isn't in this browser", async () => {
    setup({ modelsMissing: async (repos) => [...repos] });
    expect(await screen.findByText("Model downloads once (483 MB)")).toBeTruthy();
  });

  it("shows what Cloud AI uses and the calls left, and picks it", async () => {
    const props = setup({ cloudDisabled: false, billing, cloudNote: "The transcript is sent to Cloud AI." });
    const cloud = screen.getByRole("radio", { name: /Cloud AI/ });
    expect(cloud.textContent).toContain("Faster");
    expect(cloud.textContent).toContain("Uses 1 call");
    expect(await screen.findByText("7 calls left")).toBeTruthy();
    // The note shows only while Cloud AI is picked.
    expect(screen.queryByText("The transcript is sent to Cloud AI.")).toBeNull();
    fireEvent.click(cloud);
    expect(props.onChange).toHaveBeenCalledWith("cloud");
    fireEvent.keyDown(screen.getByRole("radio", { name: /On this laptop/ }), { key: "ArrowRight" });
    expect(props.onChange).toHaveBeenLastCalledWith("cloud");
  });

  it("cancels on Esc, ✕ and Cancel", () => {
    const props = setup();
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(props.onCancel).toHaveBeenCalledTimes(3);
    expect(props.onConfirm).not.toHaveBeenCalled();
  });
});
