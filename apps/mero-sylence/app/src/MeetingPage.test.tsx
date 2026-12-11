import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionView, SegmentView } from "./sylenceApi";
import { MeetingPage } from "./MeetingPage";
import { fakeWorkspace, meeting } from "./test/workspace";
import { sha256Hex } from "./useRecording";

afterEach(cleanup);

const seg = (seq: number, text: string, speaker = "others", name = ""): SegmentView => ({
  seq,
  name,
  startMs: seq * 65_000,
  endMs: seq * 65_000 + 2_500,
  speaker,
  text,
  edited: false,
});

const action = (over: Partial<ActionView> = {}): ActionView => ({
  id: "act1",
  meetingId: "aa11",
  text: "Send the deck",
  assignee: "Cy",
  done: false,
  sourceSeq: null,
  createdBy: "cy",
  createdAt: "1",
  updatedAt: "1",
  ...over,
});

function setup({
  me = "bob",
  isOwner = false,
  live = false,
  pages = [[seg(0, "Morning all", "you"), seg(1, "Cy will send the deck")]],
  focusSeq,
  notified = false,
  endedAt,
  segments,
}: { me?: string; isOwner?: boolean; live?: boolean; pages?: SegmentView[][]; focusSeq?: number; notified?: boolean; endedAt?: string; segments?: number } = {}) {
  let actions: ActionView[] = [action()];
  let page = 0;
  const transcriptLines = new Map<number, SegmentView>();
  for (const p of pages) for (const s of p) transcriptLines.set(s.seq, s);
  const fake = fakeWorkspace({
    getMeeting: () => meeting({ live, notified, ...(endedAt ? { endedAt } : {}), ...(segments === undefined ? {} : { segments }) }),
    listActions: () => actions,
    transcript: (args) => {
      const from = args.fromSeq as number;
      if (from === 0 || page < pages.length) {
        const answer = pages[page] ?? [];
        const next = page + 1 < pages.length ? (pages[page + 1]![0]!.seq) : null;
        page += 1;
        if (from === 0 || answer.length) return { segments: answer, next };
      }
      const limit = args.limit as number;
      return { segments: [...transcriptLines.values()].filter((s) => s.seq >= from && s.seq < from + limit), next: null };
    },
    addAction: (args) => {
      actions = [...actions, action({ id: "act2", text: args.text as string, assignee: args.assignee as string, sourceSeq: (args.sourceSeq as number | null) ?? null, createdBy: me })];
      return "act2";
    },
    setActionDone: (args) => {
      actions = actions.map((a) => (a.id === args.actionId ? { ...a, done: args.done as boolean } : a));
      return actions.find((a) => a.id === args.actionId);
    },
    editSegment: (args) => ({ ...seg(args.seq as number, args.text as string), edited: true }),
    removeAction: () => null,
    shareLinkStatus: () => ({ enabled: true, token: "pl_" + "T".repeat(43) }),
    listShares: () => [],
    shareLines: () => "0123456789abcdef0123456789abcdef",
    deleteMeeting: (() => {
      let left = 1_200;
      return () => {
        left = Math.max(0, left - 1_000);
        return { remaining: left };
      };
    })(),
  });
  const onBack = vi.fn();
  render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me={me} isOwner={isOwner} onBack={onBack} focusSeq={focusSeq} />);
  return { ...fake, onBack, addLine: (s: SegmentView) => transcriptLines.set(s.seq, s) };
}


describe("MeetingPage", () => {
  it("offers developer logs from the call's menu: saved-correctly checks and its requests, nothing private", async () => {
    setup();
    await screen.findByText("Morning all");
    fireEvent.click(screen.getByTestId("export-menu"));
    fireEvent.click(await screen.findByTestId("get-dev-logs"));
    const dialog = await screen.findByTestId("devlogs");
    expect(within(dialog).getByTestId("check-ended").textContent).toContain("Call ended");
    expect(within(dialog).getByTestId("check-transcript").textContent).toContain("2 lines, all loaded.");
    expect(within(dialog).getByTestId("check-audio").textContent).toContain("No recording is attached");
    // What this page logged for the call: the check, by name only.
    expect(within(dialog).getByRole("list", { name: "Requests for this call" }).textContent).toContain("saved correctly");
    expect(dialog.textContent).not.toContain("Morning all");
    expect(dialog.textContent).not.toContain("Cy will send the deck");
    // Saved fine: no warning on the page.
    expect(screen.queryByTestId("save-check")).toBeNull();
  });

  it("says when part of a call didn't save, and leads to the developer logs", async () => {
    setup({ pages: [[]], segments: 0 });
    const notice = await screen.findByTestId("save-check");
    expect(notice.textContent).toContain("Part of this call may not have saved: no transcript lines were saved.");
    fireEvent.click(within(notice).getByRole("button", { name: "Get developer logs" }));
    expect(within(await screen.findByTestId("devlogs")).getByTestId("check-transcript").textContent).toContain("no transcript lines");
  });

  it("says when the call was told it is recorded", async () => {
    setup({ notified: true });
    expect((await screen.findByTestId("call-notified")).textContent).toContain("Call told it's recorded");
  });

  it("says nothing about telling the call when the extension posted no note", async () => {
    setup();
    await screen.findByText("Morning all");
    expect(screen.queryByTestId("call-notified")).toBeNull();
  });

  it("says the recording is still being saved right after a recorded call ends", async () => {
    setup({ endedAt: String(Date.now() - 20_000) });
    expect((await screen.findByTestId("audio-pending")).textContent).toContain("Saving the recording");
  });

  it("says nothing about a recording being saved for an old call without one", async () => {
    setup();
    await screen.findByText("Morning all");
    expect(screen.queryByTestId("audio-pending")).toBeNull();
  });

  it("shows the transcript with speakers and timestamps", async () => {
    setup({ me: "cy" });
    const lines = await screen.findAllByTestId("segment");
    expect(lines).toHaveLength(2);
    expect(within(lines[0]!).getByText("0:00")).toBeTruthy();
    expect(within(lines[1]!).getByText("1:05")).toBeTruthy();
    // Bob recorded it; Cy reads it: Bob's mic is "bob" shortened, the call is "Others".
    expect(lines[0]!.querySelector(".speaker-chip")!.textContent).toBe("bob");
    expect(lines[1]!.querySelector(".speaker-chip")!.textContent).toBe("Others");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Weekly sync");
  });

  it("names each line after who said it, and narrows the transcript to some speakers", async () => {
    setup({
      me: "cy",
      pages: [
        [
          seg(0, "Morning all", "you", "Alex"),
          seg(1, "Hi Alex", "others", "Eve"),
          seg(2, "Hello", "others", "John"),
          seg(3, "Agenda?", "others", "Eve"),
          seg(4, "Yes", "others", "Sam"),
        ],
      ],
      segments: 5,
    });
    const lines = await screen.findAllByTestId("segment");
    expect(lines.map((l) => l.querySelector(".speaker-chip")!.textContent)).toEqual(["Alex", "Eve", "John", "Eve", "Sam"]);
    const trigger = screen.getByTestId("speaker-filter");
    expect(trigger.textContent).toBe("Everyone");
    fireEvent.click(trigger);
    const list = await screen.findByRole("listbox", { name: "Speakers" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["Alex1", "Eve2", "John1", "Sam1"]);
    fireEvent.click(within(list).getByRole("option", { name: /^Eve/ }));
    fireEvent.click(within(list).getByRole("option", { name: /^Sam/ }));
    expect(trigger.textContent).toBe("Eve, Sam");
    expect(screen.getAllByTestId("segment")).toHaveLength(3);
    expect(screen.getByTestId("line-count").textContent).toBe("3 of 5 lines");
    fireEvent.click(within(list).getByRole("option", { name: /^John/ }));
    expect(trigger.textContent).toBe("3 people");
    expect(screen.getAllByTestId("segment")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(trigger.textContent).toBe("Everyone");
    expect(screen.getAllByTestId("segment")).toHaveLength(5);
    expect(screen.getByTestId("line-count").textContent).toBe("5 lines");
  });

  it("lists the meeting's speakers whose lines are still to load", async () => {
    let calls = 0;
    const fake = fakeWorkspace({
      getMeeting: () =>
        meeting({
          live: true,
          segments: 3,
          speakers: [
            { speaker: "others", name: "Eve" },
            { speaker: "others", name: "John" },
            { speaker: "others", name: "Sam" },
          ],
        }),
      listActions: () => [],
      transcript: () => {
        calls += 1;
        return { segments: [seg(0, "Hi", "others", "Eve"), seg(1, "Hello", "others", "John")], next: 2 };
      },
    });
    render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me="cy" isOwner={false} onBack={() => {}} />);
    await screen.findAllByTestId("segment");
    expect(calls).toBe(1);
    fireEvent.click(screen.getByTestId("speaker-filter"));
    const list = await screen.findByRole("listbox", { name: "Speakers" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["Eve1", "John1", "Sam"]);
  });

  it("shows no speaker filter with one speaker", async () => {
    setup({ me: "cy", pages: [[seg(0, "a"), seg(1, "b")]] });
    await screen.findAllByTestId("segment");
    expect(screen.queryByTestId("speaker-filter")).toBeNull();
  });

  it("gives the recorder the edit controls and nobody else", async () => {
    setup({ me: "cy" });
    await screen.findAllByTestId("segment");
    expect(screen.queryByRole("button", { name: "Rename meeting" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit line" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Write one/ })).toBeNull();
  });

  it("lets the recorder correct a line", async () => {
    const { sent } = setup({ me: "bob" });
    const lines = await screen.findAllByTestId("segment");
    expect(lines[0]!.querySelector(".speaker-chip")!.textContent).toBe("You");
    fireEvent.click(within(lines[1]!).getByRole("button", { name: "Edit line" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Segment text" }), { target: { value: "Cy sends the deck" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Cy sends the deck");
    expect(sent.find((s) => s.method === "editSegment")!.args).toEqual({ meetingId: "aa11", seq: 1, text: "Cy sends the deck" });
    expect(await screen.findByText("(edited)", { exact: false })).toBeTruthy();
  });

  it("lets the owner delete someone else's meeting, in batches", async () => {
    const { sent, onBack } = setup({ me: "owner", isOwner: true });
    await screen.findAllByTestId("segment");
    fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete for everyone" }));
    await waitFor(() => expect(onBack).toHaveBeenCalled());
    expect(sent.filter((s) => s.method === "deleteMeeting")).toHaveLength(2);
  });

  it("adds an action item and ticks one off", async () => {
    const { sent } = setup({ me: "cy" });
    await screen.findAllByTestId("action-item");
    fireEvent.change(screen.getByRole("textbox", { name: "New action item" }), { target: { value: "Book the room" } });
    // Assign through the picker: type a name nobody in the call has, and take it.
    fireEvent.click(screen.getByRole("button", { name: "Assign the new action item" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Assignee name" }), { target: { value: "Gus" } });
    fireEvent.click(screen.getByRole("option", { name: /Assign to “Gus”/ }));
    expect(screen.getByRole("button", { name: /Assigned to Gus/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    await waitFor(() => expect(sent.some((s) => s.method === "addAction")).toBe(true));
    expect(sent.find((s) => s.method === "addAction")!.args).toEqual({
      meetingId: "aa11",
      text: "Book the room",
      assignee: "Gus",
      sourceSeq: null,
    });

    fireEvent.click(screen.getByRole("checkbox", { name: "Done: Send the deck" }));
    await waitFor(() => expect(sent.some((s) => s.method === "setActionDone")).toBe(true));
    expect(sent.find((s) => s.method === "setActionDone")!.args).toEqual({ actionId: "act1", done: true });
  });

  it("reassigns an action item to a speaker of the call", async () => {
    const { sent } = setup({ me: "cy" });
    const [first] = await screen.findAllByTestId("action-item");
    fireEvent.click(within(first!).getByTestId("assignee"));
    const options = screen.getAllByRole("option");
    expect(options.some((o) => /in this call/.test(o.textContent ?? ""))).toBe(true);
    const speaker = options.find((o) => /in this call/.test(o.textContent ?? ""))!;
    fireEvent.click(speaker);
    await waitFor(() => expect(sent.some((s) => s.method === "editAction")).toBe(true));
    const args = sent.find((s) => s.method === "editAction")!.args as { assignee: string; text: string };
    expect(args.text).toBe("Send the deck");
    expect(speaker.textContent).toContain(args.assignee);
  });

  it("asks before deleting an action item, and unassigns from the chip's x", async () => {
    const { sent } = setup({ me: "cy" });
    const [first] = await screen.findAllByTestId("action-item");
    fireEvent.click(within(first!).getByRole("button", { name: "Remove Send the deck" }));
    const dialog = screen.getByTestId("remove-action-dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(sent.some((s) => s.method === "removeAction")).toBe(false);
    fireEvent.click(within(first!).getByRole("button", { name: "Remove Send the deck" }));
    fireEvent.click(within(screen.getByTestId("remove-action-dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(sent.some((s) => s.method === "removeAction")).toBe(true));
    expect(sent.find((s) => s.method === "removeAction")!.args).toEqual({ actionId: "act1" });

    fireEvent.click(within(first!).getByRole("button", { name: "Unassign Cy: Send the deck" }));
    await waitFor(() => expect(sent.some((s) => s.method === "editAction")).toBe(true));
    expect(sent.find((s) => s.method === "editAction")!.args).toEqual({ actionId: "act1", text: "Send the deck", assignee: "" });
  });

  it("makes an action item from a line of the transcript", async () => {
    const { sent } = setup({ me: "cy" });
    const lines = await screen.findAllByTestId("segment");
    fireEvent.click(within(lines[1]!).getByRole("button", { name: "Make action item" }));
    // The picker offers the call's people; the item goes to the one picked.
    await screen.findAllByRole("option");
    const option = document.querySelector(".who-options [role=option]") as HTMLElement;
    const picked = option.querySelector(".who-option-name")!.textContent!;
    expect(picked).not.toBe("Others");
    fireEvent.click(option);
    await waitFor(() => expect(sent.some((s) => s.method === "addAction")).toBe(true));
    expect(sent.find((s) => s.method === "addAction")!.args).toEqual({
      meetingId: "aa11",
      text: "Cy will send the deck",
      assignee: picked,
      sourceSeq: 1,
    });
  });

  it("finds action items in the transcript after the call, without repeating ones already there", async () => {
    const { sent } = setup({ me: "cy" });
    await screen.findAllByTestId("segment");
    fireEvent.click(await screen.findByTestId("find-actions"));
    await waitFor(() => expect(screen.getByTestId("find-actions").textContent).toMatch(/Found \d+ new|Nothing new found/));
    const added = sent.filter((s) => s.method === "addAction").map((s) => s.args as { text: string; sourceSeq: number | null });
    // Whatever was found points back at its line, and nothing already listed is added again.
    expect(added.every((a) => typeof a.sourceSeq === "number")).toBe(true);
    expect(added.some((a) => a.text.toLowerCase() === "send the deck")).toBe(false);
  });

  it("makes an action item from a line without assigning it", async () => {
    const { sent } = setup({ me: "cy" });
    const lines = await screen.findAllByTestId("segment");
    fireEvent.click(within(lines[1]!).getByRole("button", { name: "Make action item" }));
    const none = await screen.findByRole("option", { name: /Add without assigning/ });
    // Pinned first, outside the list that scrolls.
    expect(screen.getAllByRole("option")[0]).toBe(none);
    expect(none.closest(".who-options")).toBeNull();
    fireEvent.click(none);
    await waitFor(() => expect(sent.some((s) => s.method === "addAction")).toBe(true));
    expect(sent.find((s) => s.method === "addAction")!.args).toMatchObject({ assignee: "", sourceSeq: 1 });
  });

  it("reads an ended meeting whole, so its talk time covers every line", async () => {
    const { sent } = setup({ me: "cy", pages: [[seg(0, "first", "others", "Eve")], [seg(1, "second", "others", "Sam")]] });
    await screen.findByText("second");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(sent.filter((s) => s.method === "transcript").map((s) => s.args.fromSeq)).toEqual([0, 1]);
    expect(await screen.findAllByTestId("talk-row")).toHaveLength(2);
  });

  it("loads a live transcript a page at a time", async () => {
    const { sent } = setup({ me: "cy", live: true, pages: [[seg(0, "first")], [seg(1, "second")]] });
    await screen.findByText("first");
    expect(screen.queryByText("second")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("second");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(sent.filter((s) => s.method === "transcript").map((s) => s.args.fromSeq)).toEqual([0, 1]);
  });

  it("appends lines live from TranscriptChanged, reading only that range", async () => {
    const { emit, sent, addLine } = setup({ me: "cy", live: true });
    await screen.findAllByTestId("segment");
    expect(screen.getAllByTestId("live-badge")).toHaveLength(1);
    addLine(seg(2, "a new line"));
    act(() => emit({ kind: "TranscriptChanged", data: { meetingId: "aa11", from: 2, to: 3 } }));
    await screen.findByText("a new line");
    const reads = sent.filter((s) => s.method === "transcript");
    expect(reads[reads.length - 1]!.args).toEqual({ meetingId: "aa11", fromSeq: 2, limit: 1 });
    // Another meeting's change is not read.
    act(() => emit({ kind: "TranscriptChanged", data: { meetingId: "other", from: 0, to: 9 } }));
    expect(sent.filter((s) => s.method === "transcript")).toHaveLength(reads.length);
  });

  it("finds in the transcript: reads every page, keeps matching lines, marks the words", async () => {
    setup({ pages: [[seg(0, "Morning all", "you"), seg(1, "Cy will send the deck")], [seg(2, "The DECK is late"), seg(3, "Fine")]] });
    await screen.findAllByTestId("segment");
    fireEvent.change(screen.getByRole("searchbox", { name: "Find in transcript" }), { target: { value: "deck" } });
    await waitFor(() => expect(screen.getAllByTestId("segment")).toHaveLength(2));
    const lines = screen.getAllByTestId("segment");
    expect(lines.map((l) => l.querySelector(".segment-text")!.textContent)).toEqual(["Cy will send the deck", "The DECK is late"]);
    expect([...document.querySelectorAll(".segment-text mark")].map((m) => m.textContent)).toEqual(["deck", "DECK"]);
    expect(screen.getByTestId("line-count").textContent).toContain("2 of");
    fireEvent.change(screen.getByRole("searchbox", { name: "Find in transcript" }), { target: { value: "zebra" } });
    expect(await screen.findByText(/No line contains/)).toBeTruthy();
  });

  it("opens at a linked line: reads up to it and marks it", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    setup({ pages: [[seg(0, "Morning all", "you"), seg(1, "One")], [seg(2, "Two"), seg(3, "The line we want")]], focusSeq: 3 });
    await waitFor(() => expect(document.getElementById("line-3")).toBeTruthy());
    expect(document.getElementById("line-3")!.className).toContain("focused");
    await waitFor(() => expect(scrolled).toHaveBeenCalled());
  });
});

describe("talk time and playback", () => {
  const lines = [seg(0, "Shall we start?", "others", "Speaker 1"), seg(1, "Yes, the beta ships Friday.", "others", "Speaker 2"), seg(2, "Great.", "others", "Speaker 1")];

  it("shows who talked how much, under the names given to them", async () => {
    const fake = fakeWorkspace({
      getMeeting: () => meeting({ platform: "upload", speakerNames: [{ label: "Speaker 2", name: "Eve" }] }),
      listActions: () => [],
      transcript: () => ({ segments: lines, next: null }),
    });
    render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me="bob" isOwner={false} onBack={() => {}} />);
    const rows = await screen.findAllByTestId("talk-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Speaker 1")).toBeTruthy();
    expect(within(rows[1]!).getByText("Eve")).toBeTruthy();
    expect(screen.getByText(/Uploaded by/)).toBeTruthy();
    // No recording: no player.
    expect(screen.queryByRole("region", { name: "Recording" })).toBeNull();
  });

  it("lets the recorder name a speaker", async () => {
    const fake = fakeWorkspace({
      getMeeting: () => meeting({ platform: "upload" }),
      listActions: () => [],
      transcript: () => ({ segments: lines, next: null }),
      setSpeakerName: () => meeting({ speakerNames: [{ label: "Speaker 1", name: "Sam" }] }),
    });
    render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me="bob" isOwner={false} onBack={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Rename Speaker 1" }));
    fireEvent.change(screen.getByLabelText("Name for Speaker 1"), { target: { value: "Sam" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fake.sent.some((s) => s.method === "setSpeakerName")).toBe(true));
    expect(fake.sent.find((s) => s.method === "setSpeakerName")!.args).toEqual({ meetingId: "aa11", label: "Speaker 1", name: "Sam" });
  });

  it("plays a meeting's recording and seeks from a line", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const id = await sha256Hex(bytes.slice().buffer);
    const fake = fakeWorkspace({
      getMeeting: () => meeting({ platform: "upload", audio: { blob: id, mime: "audio/mpeg", size: 3, durationMs: 200_000 } }),
      listActions: () => [],
      transcript: () => ({ segments: lines, next: null }),
    });
    fake.stored.set("aa11", bytes);
    const created = vi.fn(() => "blob:recording");
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me="cy" isOwner={false} onBack={() => {}} />);
    expect(await screen.findByRole("region", { name: "Recording" })).toBeTruthy();
    await waitFor(() => expect(document.querySelector("audio")?.getAttribute("src")).toBe("blob:recording"));
    const play = await screen.findByRole("button", { name: "Play from 1:05" });
    // A play pill: the play icon before the time.
    expect(play.querySelector("svg")).toBeTruthy();
    expect(play.textContent).toBe("1:05");
    act(() => fireEvent.click(play));
    expect(screen.getByRole("slider", { name: "Seek" }).getAttribute("aria-valuetext")).toBe("1:05");
    // Not the recorder: no rename.
    expect(screen.queryByRole("button", { name: /^Rename Speaker/ })).toBeNull();
  });
});

describe("speakers are keyed the same for every reader", () => {
  const lines = [seg(0, "Hello", "you"), seg(1, "Hi there", "others", "Eve")];
  for (const me of ["bob", "cy"]) {
    it(`shows the name given to the recorder's lines to ${me}`, async () => {
      const fake = fakeWorkspace({
        getMeeting: () => meeting({ speakerNames: [{ label: "you", name: "Robert" }] }),
        listActions: () => [],
        transcript: () => ({ segments: lines, next: null }),
        insights: () => ({ model: "m", updatedBy: "bob", updatedAt: "1", people: [{ label: "you", tone: "enthusiastic", profile: "Led the call.", emotions: [], keyPoints: [] }] }),
      });
      render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me={me} isOwner={false} onBack={() => {}} />);
      const rows = await screen.findAllByTestId("talk-row");
      expect(rows.some((r) => within(r).queryByText("Robert"))).toBe(true);
      expect(await screen.findByText("Led the call.")).toBeTruthy();
    });
  }
});

describe("round-2 fixes", () => {
  it("does not retry a failing transcript read in a loop", async () => {
    let reads = 0;
    const fake = fakeWorkspace({
      getMeeting: () => meeting(),
      listActions: () => [],
      transcript: (args) => {
        reads += 1;
        if ((args.fromSeq as number) === 0) return { segments: [seg(0, "first")], next: 1 };
        throw new Error("node busy");
      },
    });
    render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me="cy" isOwner={false} onBack={() => {}} />);
    await screen.findByText("node busy");
    await new Promise((r) => setTimeout(r, 100));
    expect(reads).toBeLessThanOrEqual(3);
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
  });

  it("keeps the rename form when the rename is refused", async () => {
    const fake = fakeWorkspace({
      getMeeting: () => meeting({ platform: "upload" }),
      listActions: () => [],
      transcript: () => ({ segments: [seg(0, "Hi", "others", "Speaker 1")], next: null }),
      setSpeakerName: () => {
        throw new Error("a meeting keeps at most 50 speaker names");
      },
    });
    render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me="bob" isOwner={false} onBack={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Rename Speaker 1" }));
    fireEvent.change(screen.getByLabelText("Name for Speaker 1"), { target: { value: "Sam" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/at most 50 speaker names/);
    expect((screen.getByLabelText("Name for Speaker 1") as HTMLInputElement).value).toBe("Sam");
  });

  it("marks no line as playing before anything played", async () => {
    const bytes = new Uint8Array([4, 5, 6]);
    const id = await sha256Hex(bytes.slice().buffer);
    const fake = fakeWorkspace({
      getMeeting: () => meeting({ platform: "upload", audio: { blob: id, mime: "audio/mpeg", size: 3, durationMs: 60_000 } }),
      listActions: () => [],
      transcript: () => ({ segments: [{ ...seg(0, "From the start"), startMs: 0 }], next: null }),
    });
    fake.stored.set("aa11", bytes);
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() });
    render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me="cy" isOwner={false} onBack={() => {}} />);
    await screen.findByText("From the start");
    expect(document.querySelector(".segment.playing")).toBeNull();
  });

  it("keeps the meeting's details behind Info in the header, with copy buttons, and no Details block", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    setup();
    await screen.findByText("Morning all");
    expect(screen.queryByText("Details")).toBeNull();
    expect(screen.queryByText("Meeting id")).toBeNull();
    const head = document.querySelector(".meeting-head") as HTMLElement;
    fireEvent.click(within(head).getByRole("button", { name: "Info" }));
    const info = await screen.findByRole("dialog", { name: "Meeting info" });
    for (const field of ["Speech model", "Language", "Call link", "Meeting id", "Recorder"]) expect(within(info).getByText(field)).toBeTruthy();
    expect(within(info).getByText("whisper-large-v3-turbo")).toBeTruthy();
    expect(within(info).getByText("https://meet.google.com/abc-defg-hij")).toBeTruthy();
    expect(within(info).getByText("aa11")).toBeTruthy();
    fireEvent.click(within(info).getByRole("button", { name: "Copy meeting id" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("aa11"));
    fireEvent.click(within(info).getByRole("button", { name: "Copy call link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://meet.google.com/abc-defg-hij"));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Meeting info" })).toBeNull());
  });

  it("sums the meeting up in the header: the people who spoke and quick numbers", async () => {
    setup({ me: "cy" });
    await screen.findAllByTestId("segment");
    const head = document.querySelector(".meeting-head") as HTMLElement;
    expect(within(head).getByRole("list", { name: "Spoke: bob, Others" })).toBeTruthy();
    const chips = within(head).getByRole("list", { name: "At a glance" });
    expect(chips.textContent).toContain("30 min");
    expect(chips.textContent).toContain("9 words");
    expect(within(chips).getByTestId("speaker-count").textContent).toContain("2 speakers");
    expect(chips.textContent).toContain("1 open");
  });

  it("puts summary and transcript in the main column and action items, people and talk time in the rail", async () => {
    setup();
    await screen.findAllByTestId("segment");
    const rail = screen.getByRole("complementary", { name: "Action items and people" });
    expect(within(rail).getByRole("heading", { name: "Action items" })).toBeTruthy();
    expect(within(rail).getByRole("heading", { name: "Talk time" })).toBeTruthy();
    expect(within(rail).queryByRole("heading", { name: "Transcript" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Summary" }).closest(".meeting-rail")).toBeNull();
  });

  it("offers Regenerate on the action items to the recorder only", async () => {
    setup();
    await screen.findAllByTestId("segment");
    expect(await screen.findByTestId("regenerate-actions")).toBeTruthy();
    cleanup();
    setup({ me: "cy" });
    await screen.findAllByTestId("segment");
    expect(screen.queryByTestId("regenerate-actions")).toBeNull();
  });

  it("offers Generate summary to those who may edit, once the transcript is long enough", async () => {
    const three = [[seg(0, "Morning all", "you"), seg(1, "Cy will send the deck"), seg(2, "Then demos", "you")]];
    setup({ pages: three });
    await screen.findByText("Then demos");
    const summary = screen.getByRole("heading", { name: "Summary" }).closest("section")!;
    expect(within(summary).getByTestId("regenerate-summary").textContent).toContain("Generate summary");
    cleanup();
    setup({ pages: three, me: "cy", isOwner: true });
    await screen.findByText("Then demos");
    expect(screen.getByTestId("regenerate-summary")).toBeTruthy();
    cleanup();
    setup({ pages: three, me: "cy" });
    await screen.findByText("Then demos");
    expect(screen.queryByTestId("regenerate-summary")).toBeNull();
    cleanup();
    setup();
    await screen.findAllByTestId("segment");
    expect(screen.queryByTestId("regenerate-summary")).toBeNull();
  });
});

describe("sharing selected lines", () => {
  const four = [[seg(0, "Morning all", "you"), seg(1, "Hi John", "others", "Eve"), seg(2, "Agenda first", "others", "Sam"), seg(3, "Then demos", "you")]];

  it("selects lines with checkboxes and Shift ranges, then shares them", async () => {
    const fake = setup({ pages: four });
    await screen.findByText("Then demos");
    fireEvent.click(screen.getByTestId("select-lines"));
    const boxes = () => screen.getAllByTestId("segment-check") as HTMLInputElement[];
    expect(boxes()).toHaveLength(4);
    expect(screen.getByTestId("selected-count").textContent).toMatch(/^0 selected/);
    expect((screen.getByRole("button", { name: /Share lines/ }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(boxes()[0]!);
    fireEvent.click(boxes()[2]!, { shiftKey: true });
    expect(boxes().map((b) => b.checked)).toEqual([true, true, true, false]);
    // A click on the row itself (a big target on touch) toggles it too.
    fireEvent.click(screen.getByText("Then demos"));
    expect(boxes()[3]!.checked).toBe(true);
    fireEvent.click(boxes()[1]!);
    expect(screen.getByTestId("selected-count").textContent).toMatch(/^3 selected/);

    fireEvent.click(screen.getByRole("button", { name: "Share 3 lines" }));
    const dialog = await screen.findByTestId("share-dialog");
    const preview = within(dialog).getByRole("region", { name: "Preview of the shared page" });
    expect(within(preview).getByText("Morning all")).toBeTruthy();
    expect(within(preview).queryByText("Hi John")).toBeNull();
    expect(within(preview).getByText("Agenda first")).toBeTruthy();
    expect(within(preview).getByText("Sam")).toBeTruthy();

    fireEvent.click(await within(dialog).findByRole("button", { name: /^Share$/ }));
    const link = (await within(dialog).findByTestId("share-link")) as HTMLInputElement;
    expect(link.value).toMatch(/#\/s\/app-sylence-1\/pl_T+\/0123456789abcdef0123456789abcdef$/);
    expect(fake.sent.find((x) => x.method === "shareLines")?.args).toMatchObject({ meetingId: "aa11", seqs: [0, 2, 3] });
  });

  it("selects all lines in view, honouring the speaker filter, and Cancel leaves select mode", async () => {
    setup({ pages: four });
    await screen.findByText("Then demos");
    fireEvent.click(screen.getByTestId("speaker-filter"));
    fireEvent.click(within(await screen.findByRole("listbox", { name: "Speakers" })).getByRole("option", { name: /^Eve/ }));
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByTestId("select-lines"));
    fireEvent.click(screen.getByRole("button", { name: "Select all in view" }));
    expect(screen.getByTestId("selected-count").textContent).toMatch(/^1 selected/);
    expect(screen.getByRole("button", { name: "Clear all in view" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryAllByTestId("segment-check")).toHaveLength(0);
    expect(screen.getByTestId("select-lines")).toBeTruthy();
  });
});
