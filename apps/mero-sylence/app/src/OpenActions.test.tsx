import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionView } from "./sylenceApi";
import { OpenActions, OpenActionsList } from "./OpenActions";
import { fakeWorkspace, meeting } from "./test/workspace";

afterEach(cleanup);

const a = (id: string, meetingId: string, text: string): ActionView => ({
  id,
  meetingId,
  text,
  assignee: "",
  done: false,
  sourceSeq: null,
  createdBy: "bob",
  createdAt: "1",
  updatedAt: "1",
});

describe("OpenActionsList", () => {
  it("groups open items by meeting and ticks one off", () => {
    const onToggle = vi.fn();
    const onOpen = vi.fn();
    render(
      <OpenActionsList
        actions={[a("1", "m1", "Send the deck"), a("2", "m2", "Book the room"), a("3", "m1", "Write notes")]}
        meetings={[meeting({ id: "m1", title: "Weekly sync" }), meeting({ id: "m2", title: "Roadmap" })]}
        onToggle={onToggle}
        onOpen={onOpen}
      />,
    );
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Weekly sync", "Roadmap"]);
    expect(screen.getAllByTestId("open-action")).toHaveLength(3);
    fireEvent.click(screen.getByRole("checkbox", { name: "Done: Book the room" }));
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ id: "2" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Roadmap" }));
    expect(onOpen).toHaveBeenCalledWith("m2");
  });

  it("folds each call, and opens or folds them all", () => {
    const actions = ["m1", "m2", "m3", "m4"].map((m, i) => a(String(i), m, `Item ${i}`));
    const meetings = ["m1", "m2", "m3", "m4"].map((id) => meeting({ id, title: `Call ${id}` }));
    render(<OpenActionsList actions={actions} meetings={meetings} onToggle={() => {}} onOpen={() => {}} />);
    const groups = screen.getAllByTestId("open-action-group") as HTMLDetailsElement[];
    // Four calls: the newest two start open.
    expect(groups.map((g) => g.open)).toEqual([true, true, false, false]);
    expect(screen.getByText("4 open items from 4 calls")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(groups.every((g) => g.open)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(groups.some((g) => g.open)).toBe(false);
  });

  it("says when nothing is open", () => {
    render(<OpenActionsList actions={[]} meetings={[]} onToggle={() => {}} onOpen={() => {}} />);
    expect(screen.getByTestId("no-open-actions")).toBeTruthy();
  });

  it("groups by person, unassigned last, each item naming its call", () => {
    const onOpen = vi.fn();
    const items = [
      { ...a("1", "m1", "Send the deck"), assignee: "John" },
      { ...a("2", "m2", "Book the room"), assignee: "" },
      { ...a("3", "m2", "Write notes"), assignee: "john" },
    ];
    render(
      <OpenActionsList
        actions={items}
        meetings={[meeting({ id: "m1", title: "Weekly sync" }), meeting({ id: "m2", title: "Roadmap" })]}
        onToggle={() => {}}
        onOpen={onOpen}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "By person" }));
    const people = screen.getAllByTestId("open-action-person");
    expect(people.map((p) => p.querySelector("h2")?.textContent)).toEqual(["John", "Not assigned yet"]);
    expect(people[0]!.querySelectorAll("[data-testid=open-action]")).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: /Roadmap/ })[0]!);
    expect(onOpen).toHaveBeenCalledWith("m2");
  });

  it("shows a done item ticked, and edits, removes and reassigns", () => {
    const onEdit = vi.fn();
    const onRemove = vi.fn();
    const onAssign = vi.fn();
    render(
      <OpenActionsList
        actions={[{ ...a("1", "m1", "Send the deck"), done: true }, a("2", "m1", "Book the room")]}
        meetings={[meeting({ id: "m1", title: "Weekly sync" })]}
        onToggle={() => {}}
        onEdit={onEdit}
        onRemove={onRemove}
        onAssign={onAssign}
        onOpen={() => {}}
      />,
    );
    expect((screen.getByRole("checkbox", { name: "Done: Send the deck" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("1 open item from 1 call")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit Book the room" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Action item text" }), { target: { value: "Book room 4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "2" }), "Book room 4", "");
    // Removing asks first; Cancel keeps the item.
    fireEvent.click(screen.getByRole("button", { name: "Remove Send the deck" }));
    const dialog = screen.getByTestId("remove-action-dialog");
    expect(within(dialog).getByText("Send the deck")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onRemove).not.toHaveBeenCalled();
    expect(screen.queryByTestId("remove-action-dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove Send the deck" }));
    fireEvent.click(within(screen.getByTestId("remove-action-dialog")).getByRole("button", { name: "Delete" }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }));
    fireEvent.click(screen.getByRole("button", { name: "Assign Book the room" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Assignee name" }), { target: { value: "Sam" } });
    fireEvent.click(screen.getByRole("option", { name: /Assign to “Sam”/ }));
    expect(onAssign).toHaveBeenCalledWith(expect.objectContaining({ id: "2" }), "Sam");
  });

  it("edits the text and who it is for in one card, and cancels on Escape", () => {
    const onEdit = vi.fn();
    render(
      <OpenActionsList
        actions={[{ ...a("1", "m1", "Send the deck"), assignee: "Eve" }]}
        meetings={[meeting({ id: "m1", title: "Weekly sync" })]}
        onToggle={() => {}}
        onEdit={onEdit}
        onOpen={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit Send the deck" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Action item text" }), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Action item text" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit Send the deck" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Action item text" }), { target: { value: "Send the new deck" } });
    fireEvent.click(screen.getByRole("button", { name: /Assigned to Eve: this action item/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Assignee name" }), { target: { value: "Alex" } });
    fireEvent.click(screen.getByRole("option", { name: /Assign to “Alex”/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "Send the new deck", "Alex");
  });

  it("unassigns from the chip's x and from the top of the picker, done items too", () => {
    const onAssign = vi.fn();
    render(
      <OpenActionsList
        actions={[{ ...a("1", "m1", "Send the deck"), assignee: "Eve", done: true }, { ...a("2", "m1", "Book the room"), assignee: "Sam" }]}
        meetings={[meeting({ id: "m1", title: "Weekly sync" })]}
        onToggle={() => {}}
        onAssign={onAssign}
        onOpen={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Unassign Eve: Send the deck" }));
    expect(onAssign).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "");
    fireEvent.click(screen.getByRole("button", { name: /Assigned to Sam: Book the room/ }));
    const options = screen.getAllByRole("option");
    // Pinned first, outside the list that scrolls.
    expect(options[0]!.textContent).toBe("Unassign");
    expect(options[0]!.closest(".who-options")).toBeNull();
    fireEvent.click(options[0]!);
    expect(onAssign).toHaveBeenCalledWith(expect.objectContaining({ id: "2" }), "");
  });

  it("offers the call's speakers for a meeting that keeps no list, read from its lines once, when the picker opens", async () => {
    const loadSpeakers = vi.fn(async () => [
      { speaker: "others", name: "Speaker 1" },
      { speaker: "others", name: "" },
      { speaker: "you", name: "" },
    ]);
    render(
      <OpenActionsList
        actions={[a("1", "m1", "Send the deck"), a("2", "m2", "Book the room")]}
        meetings={[
          meeting({ id: "m1", title: "Old call", speakers: [] }),
          meeting({ id: "m2", title: "New call", speakers: [{ speaker: "others", name: "Eve" }] }),
        ]}
        onToggle={() => {}}
        onAssign={() => {}}
        onOpen={() => {}}
        loadSpeakers={loadSpeakers}
      />,
    );
    // Nothing is read up front.
    expect(loadSpeakers).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Assign Send the deck" }));
    expect(loadSpeakers).toHaveBeenCalledWith("m1");
    expect(await screen.findByRole("option", { name: /Speaker 1.*in this call/ })).toBeTruthy();
    // The unnamed "others" is no one to give work to.
    expect(screen.queryByRole("option", { name: /^O.*Others/ })).toBeNull();
    // Read once: opening it again asks nothing more.
    fireEvent.click(screen.getByRole("button", { name: "Assign Send the deck" }));
    fireEvent.click(screen.getByRole("button", { name: "Assign Send the deck" }));
    await waitFor(() => expect(loadSpeakers).toHaveBeenCalledTimes(1));
    // A meeting with its own list is never read.
    fireEvent.click(screen.getByRole("button", { name: "Assign Book the room" }));
    expect(await screen.findByRole("option", { name: /Eve.*in this call/ })).toBeTruthy();
    expect(loadSpeakers).not.toHaveBeenCalledWith("m2");
  });
});

describe("OpenActions", () => {
  it("reads the meetings again on Try again, so the groups get their titles back", async () => {
    let down = true;
    const { workspace } = fakeWorkspace({
      openActions: () => {
        if (down) throw new Error("down");
        return [a("x1", "m1", "Send the deck")];
      },
      listMeetings: () => {
        if (down) throw new Error("down");
        return [meeting({ id: "m1", title: "Pricing review" })];
      },
    });
    render(<OpenActions workspace={workspace} onOpen={() => {}} />);
    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    down = false;
    fireEvent.click(tryAgain);
    expect(await screen.findByText("Send the deck")).toBeTruthy();
    expect(await screen.findByText("Pricing review")).toBeTruthy();
  });

  it("offers Try again when only the meetings failed to read", async () => {
    let down = true;
    const { workspace } = fakeWorkspace({
      openActions: () => [a("x1", "m1", "Send the deck")],
      listMeetings: () => {
        if (down) throw new Error("down");
        return [meeting({ id: "m1", title: "Pricing review" })];
      },
    });
    render(<OpenActions workspace={workspace} onOpen={() => {}} />);
    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    down = false;
    fireEvent.click(tryAgain);
    expect(await screen.findByText("Pricing review")).toBeTruthy();
  });
});
