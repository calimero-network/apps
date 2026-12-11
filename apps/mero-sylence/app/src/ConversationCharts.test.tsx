import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationCharts } from "./ConversationCharts";
import type { Insights, SegmentView } from "./generated/client";
import { talkStats } from "./lib/stats";

afterEach(cleanup);

const line = (seq: number, speaker: string, startMs: number, endMs: number, text: string): SegmentView => ({
  seq,
  speaker,
  name: "",
  startMs,
  endMs,
  text,
  edited: false,
});

const segments = [
  line(0, "Speaker 1", 0, 20_000, "We should ship on Friday if the tests pass in time"),
  line(1, "Speaker 2", 21_000, 30_000, "Who is testing it?"),
  line(2, "Speaker 1", 90_000, 120_000, "I will take it and write up the notes for everyone after"),
];
const labelOf = (s: SegmentView) => s.speaker;
const stats = talkStats(segments, labelOf);
const names: Record<string, string> = { "Speaker 1": "Eve", "Speaker 2": "Sam" };
const props = {
  segments,
  labelOf,
  stats,
  nameOf: (l: string) => names[l] ?? l,
  colorOf: (l: string) => (l === "Speaker 1" ? "var(--spk-0)" : "var(--spk-1)"),
  durationMs: 120_000,
};

describe("ConversationCharts", () => {
  it("draws who spoke when, the talk share and the pace, each with an accessible summary and table", () => {
    render(<ConversationCharts {...props} />);
    const card = screen.getByTestId("conversation-card");
    expect(within(card).getByRole("heading", { name: "Conversation" })).toBeTruthy();
    expect(screen.getAllByTestId("timeline-lane")).toHaveLength(2);
    expect(screen.getAllByTestId("share-seg")).toHaveLength(2);
    expect(screen.getAllByTestId("pace-bar").length).toBeGreaterThan(0);

    const imgs = screen.getAllByRole("img");
    expect(imgs.map((i) => i.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/^Who spoke when over 2 min: Eve spoke 2 times, first at 0:00; Sam spoke 1 time/),
      "Share of talk time: Eve 85%, Sam 15%.",
      expect.stringMatching(/^Pace: \d+ words per minute on average; busiest .*; 2 quiet 30-second stretches\.$/),
    ]);
    const share = screen.getByRole("table", { name: "Share of talk time" });
    expect(within(share).getByRole("rowheader", { name: "Eve" })).toBeTruthy();
    expect(within(share).getByText("85%")).toBeTruthy();
    // No insights yet: no tone chart.
    expect(screen.queryByTestId("chart-tone")).toBeNull();
  });

  it("seeks from the timeline and from a pace bar, and shows tooltips on hover", () => {
    const onSeek = vi.fn();
    render(<ConversationCharts {...props} onSeek={onSeek} />);
    const hit = screen.getByTestId("timeline-hit");
    fireEvent.pointerMove(hit, { clientX: 300, clientY: 10 });
    expect(document.querySelector(".chart-tip")?.textContent).toMatch(/Click to play from here/);
    fireEvent.click(hit, { clientX: 300, clientY: 10 });
    expect(onSeek).toHaveBeenCalledTimes(1);
    const ms = onSeek.mock.calls[0]![0] as number;
    expect(ms).toBeGreaterThanOrEqual(0);
    expect(ms).toBeLessThanOrEqual(120_000);

    const paceHits = screen.getByTestId("chart-pace").querySelectorAll("rect.chart-hit");
    expect(paceHits).toHaveLength(4);
    fireEvent.click(paceHits[3]!);
    expect(onSeek).toHaveBeenLastCalledWith(90_000);
    fireEvent.pointerMove(paceHits[2]!);
    expect(screen.getByTestId("chart-pace").querySelector(".chart-tip")?.textContent).toMatch(/Quiet/);
  });

  it("does not seek without a recording", () => {
    render(<ConversationCharts {...props} />);
    expect(screen.getByTestId("timeline-hit").getAttribute("class")).not.toMatch(/seekable/);
  });

  it("adds tone by person once insights exist", () => {
    const insights: Insights = {
      model: "goemotions",
      updatedBy: "",
      updatedAt: "",
      people: [
        { label: "Speaker 1", tone: "positive", profile: "", keyPoints: [], emotions: [{ label: "joy", share: 600 }, { label: "neutral", share: 400 }] },
        { label: "Speaker 2", tone: "concerned", profile: "", keyPoints: [], emotions: [{ label: "fear", share: 1000 }] },
      ],
    };
    render(<ConversationCharts {...props} insights={insights} />);
    expect(screen.getAllByTestId("tone-row")).toHaveLength(2);
    const table = screen.getByRole("table", { name: "Tone by person" });
    const eve = within(table).getByRole("rowheader", { name: "Eve" }).closest("tr")!;
    expect([...eve.querySelectorAll("td")].map((td) => td.textContent)).toEqual(["100%", "0%", "0%", "40%"]);
    expect(within(screen.getByTestId("chart-tone")).getAllByText("40% neutral")).toHaveLength(1);
  });

  it("renders nothing without lines", () => {
    const { container } = render(<ConversationCharts {...props} segments={[]} stats={talkStats([], labelOf)} />);
    expect(container.innerHTML).toBe("");
  });
});
