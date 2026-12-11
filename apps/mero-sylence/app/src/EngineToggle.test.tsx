import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EngineToggle } from "./EngineToggle";
import { describedBy } from "./test/a11y";

afterEach(cleanup);

describe("EngineToggle", () => {
  it("is a radio group whose thumb sits on the choice", () => {
    const onChange = vi.fn();
    render(<EngineToggle value="local" onChange={onChange} cloudDisabled={false} label="Model" testId="engine" />);
    const group = screen.getByRole("radiogroup", { name: "Model" });
    expect(group.getAttribute("data-value")).toBe("local");
    const local = screen.getByRole("radio", { name: /Local model/ });
    const cloud = screen.getByRole("radio", { name: /Cloud AI/ });
    expect(local.getAttribute("aria-checked")).toBe("true");
    expect(cloud.getAttribute("aria-checked")).toBe("false");
    // One tab stop: the choice.
    expect(local.tabIndex).toBe(0);
    expect(cloud.tabIndex).toBe(-1);
    expect(screen.getByTestId("engine-cloud")).toBe(cloud);
    fireEvent.click(cloud);
    expect(onChange).toHaveBeenCalledWith("cloud");
  });

  it("moves the choice with the arrow keys", () => {
    const onChange = vi.fn();
    const { rerender } = render(<EngineToggle value="local" onChange={onChange} cloudDisabled={false} label="Model" />);
    fireEvent.keyDown(screen.getByRole("radio", { name: /Local model/ }), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("cloud");
    rerender(<EngineToggle value="cloud" onChange={onChange} cloudDisabled={false} label="Model" />);
    expect(screen.getByRole("radiogroup").getAttribute("data-value")).toBe("cloud");
    fireEvent.keyDown(screen.getByRole("radio", { name: /Cloud AI/ }), { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("local");
  });

  it("greys out Cloud AI with a Coming soon tooltip while it can't be picked", () => {
    const onChange = vi.fn();
    render(<EngineToggle value="cloud" onChange={onChange} cloudDisabled localLabel="This laptop" label="Engine" />);
    const cloud = screen.getByRole("radio", { name: "Cloud AI" }) as HTMLButtonElement;
    expect(cloud.disabled).toBe(true);
    expect(describedBy(cloud)).toBe("Coming soon");
    expect(screen.getByRole("tooltip").textContent).toBe("Coming soon");
    // A kept Cloud AI choice shows as this laptop, and the arrows can't reach Cloud AI.
    const local = screen.getByRole("radio", { name: "This laptop" });
    expect(local.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(local, { key: "ArrowRight" });
    expect(onChange).not.toHaveBeenCalled();
  });
});
