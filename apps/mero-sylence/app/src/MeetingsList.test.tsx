import { UnavailableError } from "@calimero-network/mero-js";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchResult } from "./generated/client";
import { MeetingsList } from "./MeetingsList";
import { meeting } from "./test/workspace";

afterEach(cleanup);

describe("MeetingsList", () => {
  const meetings = [
    meeting({ id: "a1", title: "Roadmap review", live: true, platform: "zoom" }),
    meeting({ id: "b2", title: "Weekly sync", openActions: 3 }),
    meeting({ id: "c3", title: "Design sync", platform: "teams" }),
  ];

  it("lists every meeting with its platform, live badge and counts", () => {
    render(<MeetingsList meetings={meetings} onOpen={() => {}} />);
    const rows = screen.getAllByTestId("meeting-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain("Roadmap review");
    expect(screen.getAllByTestId("live-badge")).toHaveLength(1);
    expect(screen.getByRole("img", { name: "Zoom" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Microsoft Teams" })).toBeTruthy();
    expect(rows[1]!.textContent).toContain("30 min");
  });

  it("searches titles as you type", () => {
    const { container } = render(<MeetingsList meetings={meetings} onOpen={() => {}} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "sync" } });
    expect(screen.getAllByTestId("meeting-row").map((r) => r.querySelector(".meeting-title")!.textContent)).toEqual([
      "Weekly sync",
      "Design sync",
    ]);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "budget" } });
    expect(screen.queryAllByTestId("meeting-row")).toHaveLength(0);
    expect(screen.getByTestId("no-match").textContent).toContain("budget");
    // No empty list is left behind: its border would show as a bare line.
    expect(container.querySelector(".meeting-list")).toBeNull();
  });

  it("opens a meeting", () => {
    const onOpen = vi.fn();
    render(<MeetingsList meetings={meetings} onOpen={onOpen} />);
    fireEvent.click(screen.getAllByTestId("meeting-row")[2]!);
    expect(onOpen).toHaveBeenCalledWith("c3");
  });

  it("explains the extension when there are no meetings", () => {
    render(<MeetingsList meetings={[]} onOpen={() => {}} />);
    const empty = screen.getByTestId("empty-meetings");
    expect(empty.textContent).toContain("Record your first meeting");
    expect(empty.querySelectorAll(".steps li")).toHaveLength(3);
    const cta = screen.getByRole("link", { name: /Get the extension/ });
    expect(cta.getAttribute("href")).toBe("#/install");
  });

  it("says it is loading, and shows a failed read", () => {
    const { rerender } = render(<MeetingsList meetings={null} onOpen={() => {}} />);
    expect(screen.getByText("Loading meetings…")).toBeTruthy();
    const retry = vi.fn();
    rerender(<MeetingsList meetings={null} error={new UnavailableError("NETWORK", "no route to node")} onRetry={retry} onOpen={() => {}} />);
    expect(screen.getByRole("alert").textContent).toMatch(/can't reach Sylence/i);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("keeps the list when a later read fails, and says it could not refresh", () => {
    render(<MeetingsList meetings={[meeting()]} error={new UnavailableError("NETWORK", "down")} onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.getAllByTestId("meeting-row")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toMatch(/couldn't refresh/i);
  });

  it("searches the transcripts too and opens a meeting at the matching line", async () => {
    const result: SearchResult = {
      hits: [
        { meetingId: "b2", title: "Weekly sync", platform: "meet", startedAt: "1700000000000", seq: null, startMs: null, speaker: null, name: null, text: null },
        { meetingId: "b2", title: "Weekly sync", platform: "meet", startedAt: "1700000000000", seq: 4, startMs: 65_000, speaker: "others", name: null, text: "The pricing page ships Friday" },
      ],
      more: false,
      next: null,
      scanned: 40,
    };
    const search = vi.fn(async () => result);
    const onOpen = vi.fn();
    render(<MeetingsList meetings={meetings} onOpen={onOpen} searchTranscripts={search} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "pricing" } });
    const hit = await screen.findByTestId("search-hit");
    expect(search).toHaveBeenCalledWith("pricing");
    // Title hits are the list above; only lines are listed here.
    expect(screen.getAllByTestId("search-hit")).toHaveLength(1);
    expect(hit.querySelector("mark")!.textContent).toBe("pricing");
    expect(hit.textContent).toContain("1:05");
    fireEvent.click(hit);
    expect(onOpen).toHaveBeenCalledWith("b2", 4);
  });

  it("waits for a pause in typing and keeps only the last answer", async () => {
    vi.useFakeTimers();
    try {
      const search = vi.fn(async (q: string) => ({ hits: [], more: false, next: null, scanned: 0, q }));
      render(<MeetingsList meetings={meetings} onOpen={() => {}} searchTranscripts={search} />);
      const box = screen.getByRole("searchbox", { name: "Search meetings" });
      fireEvent.change(box, { target: { value: "p" } });
      fireEvent.change(box, { target: { value: "pr" } });
      fireEvent.change(box, { target: { value: "pri" } });
      await vi.advanceTimersByTimeAsync(300);
      expect(search).toHaveBeenCalledTimes(1);
      expect(search).toHaveBeenCalledWith("pri");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says when nothing matches titles or transcripts", async () => {
    render(<MeetingsList meetings={meetings} onOpen={() => {}} searchTranscripts={async () => ({ hits: [], more: false, next: null, scanned: 0 })} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "zebra" } });
    expect((await screen.findByTestId("no-match")).textContent).toContain("in titles or transcripts");
  });

  const line = (meetingId: string, seq: number, text: string, name = "Eve"): SearchResult["hits"][number] => ({
    meetingId,
    title: meetingId === "b2" ? "Weekly sync" : "Design sync",
    platform: "meet",
    startedAt: "1700000000000",
    seq,
    startMs: seq * 1_000,
    speaker: "others",
    name,
    text,
  });

  it("loads more results after the limit and appends them", async () => {
    const next = { startedAt: "1700000000000", meetingId: "b2", seq: 5 };
    const first: SearchResult = { hits: [line("b2", 4, "Pricing is first")], more: true, next, scanned: 10 };
    const second: SearchResult = { hits: [line("b2", 7, "Pricing again", "John"), line("c3", 1, "Pricing in design")], more: false, next: null, scanned: 20 };
    const search = vi.fn(async (_q: string, from?: SearchResult["next"]) => (from ? second : first));
    render(<MeetingsList meetings={meetings} onOpen={() => {}} searchTranscripts={search} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "pricing" } });
    await screen.findByTestId("search-hit");
    expect(screen.queryByText(/Add a word/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Load more results" }));
    await screen.findByText("Design sync");
    expect(search).toHaveBeenLastCalledWith("pricing", next);
    expect(screen.getAllByTestId("search-hit").map((h) => h.querySelector(".hit-text")!.textContent)).toEqual([
      "Pricing is first",
      "Pricing again",
      "Pricing in design",
    ]);
    // The later line joins its meeting's group.
    expect(screen.getAllByTestId("hit-group")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Load more results" })).toBeNull();
  });

  it("groups lines by meeting and shows the rest of a meeting on request", async () => {
    const hits = [1, 2, 3, 4, 5].map((seq) => line("b2", seq, `Budget line ${seq}`));
    const search = vi.fn(async () => ({ hits: [...hits, line("c3", 9, "Budget in design")], more: false, next: null, scanned: 50 }));
    render(<MeetingsList meetings={meetings} onOpen={() => {}} searchTranscripts={search} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "budget" } });
    await screen.findAllByTestId("search-hit");
    const groups = screen.getAllByTestId("hit-group");
    expect(groups).toHaveLength(2);
    expect(groups[0]!.querySelectorAll("[data-testid=search-hit]")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "+2 more in this meeting" }));
    expect(screen.getAllByTestId("hit-group")[0]!.querySelectorAll("[data-testid=search-hit]")).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /more in this meeting/ })).toBeNull();
  });

  it("shows the first 20 title matches, then all on request", () => {
    const many = Array.from({ length: 25 }, (_, i) => meeting({ id: `m${i}`, title: `Standup ${i}` }));
    render(<MeetingsList meetings={many} onOpen={() => {}} />);
    // Without a search every meeting is listed.
    expect(screen.getAllByTestId("meeting-row")).toHaveLength(25);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "standup" } });
    expect(screen.getAllByTestId("meeting-row")).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: "Show all 25" }));
    expect(screen.getAllByTestId("meeting-row")).toHaveLength(25);
    // A new search starts capped again.
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "stand" } });
    expect(screen.getAllByTestId("meeting-row")).toHaveLength(20);
    // Few matches: no cap to lift.
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "standup 2" } });
    expect(screen.getAllByTestId("meeting-row")).toHaveLength(7);
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("says how far a search read and searches older lines on request", async () => {
    const next = { startedAt: "1700000000000", meetingId: "b2", seq: 120 };
    const older: SearchResult = {
      hits: [{ meetingId: "b2", title: "Weekly sync", platform: "meet", startedAt: "1700000000000", seq: 130, startMs: 65_000, speaker: "you", name: null, text: "Pricing moves to May" }],
      more: false,
      next: null,
      scanned: 900,
    };
    const search = vi.fn(async (_q: string, from?: SearchResult["next"]) => (from ? older : { hits: [], more: false, next, scanned: 5_000 }));
    render(<MeetingsList meetings={meetings} onOpen={() => {}} searchTranscripts={search} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search meetings" }), { target: { value: "pricing" } });
    expect((await screen.findByTestId("search-stopped")).textContent).toBe("Searched the newest 5,000 lines.");
    expect(screen.queryByTestId("no-match")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Search older lines" }));
    expect((await screen.findByTestId("search-hit")).textContent).toContain("Pricing moves to May");
    expect(search).toHaveBeenLastCalledWith("pricing", next);
    expect(screen.queryByTestId("search-stopped")).toBeNull();
    expect(screen.queryByRole("button", { name: "Search older lines" })).toBeNull();
  });
});
