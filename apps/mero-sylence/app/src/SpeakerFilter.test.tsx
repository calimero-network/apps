import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SpeakerFilter } from "./SpeakerFilter";
import { filterLabel, narrows, type FilterSpeaker } from "./lib/speakerFilter";

afterEach(cleanup);

const people: FilterSpeaker[] = [
  { label: "John", name: "John", color: "#111", lines: 4 },
  { label: "Eve", name: "Eve", color: "#222", lines: 2 },
  { label: "Sam", name: "Sam", color: "#333", lines: 1 },
  { label: "Alex", name: "Alex", color: "#444", lines: 0 },
];

function Harness() {
  const [who, setWho] = useState<ReadonlySet<string>>(() => new Set());
  return (
    <>
      <SpeakerFilter speakers={people} who={who} onChange={setWho} />
      <output data-testid="picked">{[...who].join(",")}</output>
    </>
  );
}

const picked = () => screen.getByTestId("picked").textContent;
const trigger = () => screen.getByTestId("speaker-filter");
async function openList() {
  fireEvent.click(trigger());
  return screen.findByRole("listbox", { name: "Speakers" });
}

describe("filterLabel", () => {
  it("reads Everyone, the names, or a count", () => {
    expect(filterLabel(new Set(), people)).toBe("Everyone");
    expect(filterLabel(new Set(["Eve"]), people)).toBe("Eve");
    expect(filterLabel(new Set(["Eve", "Sam"]), people)).toBe("Eve, Sam");
    expect(filterLabel(new Set(["Eve", "Sam", "John"]), people)).toBe("3 people");
    expect(filterLabel(new Set(people.map((p) => p.label)), people)).toBe("Everyone");
  });

  it("narrows only when someone is left out", () => {
    expect(narrows(new Set(), people)).toBe(false);
    expect(narrows(new Set(["Eve"]), people)).toBe(true);
    expect(narrows(new Set(people.map((p) => p.label)), people)).toBe(false);
  });
});

describe("SpeakerFilter", () => {
  it("lists every speaker with a dot, a name and their line count", async () => {
    render(<Harness />);
    expect(trigger().textContent).toBe("Everyone");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    const list = await openList();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    const rows = within(list).getAllByRole("option");
    expect(rows.map((r) => r.textContent)).toEqual(["John4", "Eve2", "Sam1", "Alex"]);
    expect(rows.every((r) => r.querySelector(".spk-dot"))).toBe(true);
    expect(rows.every((r) => r.getAttribute("aria-selected") === "false")).toBe(true);
  });

  it("ticks several speakers, and Select all / Clear", async () => {
    render(<Harness />);
    const list = await openList();
    fireEvent.click(within(list).getByRole("option", { name: /^Eve/ }));
    fireEvent.click(within(list).getByRole("option", { name: /^Sam/ }));
    expect(picked()).toBe("Eve,Sam");
    expect(trigger().textContent).toBe("Eve, Sam");
    expect(within(list).getByRole("option", { name: /^Eve/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(within(list).getByRole("option", { name: /^Eve/ }));
    expect(picked()).toBe("Sam");
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(picked()).toBe("John,Eve,Sam,Alex");
    expect(trigger().textContent).toBe("Everyone");
    expect((screen.getByRole("button", { name: "Select all" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(picked()).toBe("");
    expect((screen.getByRole("button", { name: "Clear" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("moves with the arrows, ticks with Space, and Escape hands focus back", async () => {
    render(<Harness />);
    const list = await openList();
    const rows = within(list).getAllByRole("option");
    await waitFor(() => expect(document.activeElement).toBe(rows[0]));
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(list, { key: " " });
    expect(picked()).toBe("Eve");
    fireEvent.keyDown(list, { key: "ArrowUp" });
    fireEvent.keyDown(list, { key: "ArrowUp" });
    expect(document.activeElement).toBe(rows[3]);
    fireEvent.keyDown(list, { key: " " });
    expect(picked()).toBe("Eve,Alex");
    fireEvent.keyDown(list, { key: "Home" });
    expect(document.activeElement).toBe(rows[0]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger());
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("opens on the first ticked speaker", async () => {
    render(<Harness />);
    let list = await openList();
    fireEvent.click(within(list).getByRole("option", { name: /^Sam/ }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(document.activeElement).toBe(trigger());
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    list = await openList();
    const sam = within(list).getByRole("option", { name: /^Sam/ });
    await waitFor(() => expect(document.activeElement).toBe(sam));
  });
});
