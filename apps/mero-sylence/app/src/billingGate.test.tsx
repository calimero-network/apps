import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionView, SegmentView } from "./sylenceApi";
import { fakeWorkspace } from "./test/workspace";
import { RegenerateActions } from "./RegenerateActions";
import { PlanCredits } from "./PlanCredits";
import { useAnalyze } from "./useAnalyze";
import { useAutoSummary } from "./lib/autoSummary";
import { setAnalyzeWith } from "./lib/analyzeWith";
import { PACKS, mockBilling } from "./lib/billing";
import { talkStats } from "./lib/stats";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const segments: SegmentView[] = [
  { seq: 0, name: "", speaker: "you", text: "Eve, can you send the deck by Friday?", startMs: 0, endMs: 2_000, edited: false },
  { seq: 1, name: "Eve", speaker: "others", text: "Sure, I'll send it.", startMs: 2_100, endMs: 3_000, edited: false },
  { seq: 2, name: "Eve", speaker: "others", text: "And book the venue.", startMs: 3_100, endMs: 4_000, edited: false },
];
const labelOf = (s: SegmentView) => s.name || s.speaker;
const stats = talkStats(segments, labelOf);

const generated: ActionView = {
  id: "gen",
  meetingId: "m1",
  text: "Old guess",
  assignee: "",
  done: false,
  sourceSeq: null,
  createdBy: "bob",
  createdAt: "1",
  updatedAt: "1",
};

describe("Cloud AI without credits (billing on)", () => {
  it("Analyze never asks the contract and says why", async () => {
    const analyzeWithAi = vi.fn(async () => 3);
    const workspace = { act: async <T,>(fn: (c: never) => Promise<T>) => fn({ analyzeWithAi } as never) };
    const { result } = renderHook(() =>
      useAnalyze({ workspace: workspace as never, meetingId: "m1", segments, labelOf, stats, subscribe: (() => () => undefined) as never, model: "qwen", billing: mockBilling() }),
    );
    await act(async () => {
      await result.current.run({ engine: "cloud" });
    });
    expect(result.current.phase).toBe("error");
    expect(result.current.message).toMatch(/^Out of Cloud AI credits: this meeting needs 5 credits/);
    expect(analyzeWithAi).not.toHaveBeenCalled();
  });

  it("Analyze runs once there are credits, and the run takes them", async () => {
    const billing = mockBilling();
    await billing.checkout(PACKS[0]!);
    const analyzeWithAi = vi.fn(async () => 3);
    const workspace = { act: async <T,>(fn: (c: never) => Promise<T>) => fn({ analyzeWithAi } as never) };
    const { result } = renderHook(() =>
      useAnalyze({ workspace: workspace as never, meetingId: "m1", segments, labelOf, stats, subscribe: (() => () => undefined) as never, model: "qwen", billing, waitMs: 10 }),
    );
    await act(async () => {
      await result.current.run({ engine: "cloud" });
    });
    expect(analyzeWithAi).toHaveBeenCalledTimes(1);
    expect((await billing.balance()).credits).toBe(995);
  });

  it("Analyze with billing off asks the contract as before", async () => {
    const analyzeWithAi = vi.fn(async () => 3);
    const workspace = { act: async <T,>(fn: (c: never) => Promise<T>) => fn({ analyzeWithAi } as never) };
    const { result } = renderHook(() =>
      useAnalyze({ workspace: workspace as never, meetingId: "m1", segments, labelOf, stats, subscribe: (() => () => undefined) as never, model: "qwen", billing: null, waitMs: 10 }),
    );
    await act(async () => {
      await result.current.run({ engine: "cloud" });
    });
    expect(analyzeWithAi).toHaveBeenCalledTimes(1);
  });

  it("Regenerate shows the callout with Buy credits and leaves the action items alone", async () => {
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "x", analyzeWithAi: () => 2 });
    render(
      <RegenerateActions workspace={fake.workspace} meetingId="m1" actions={[generated]} segments={segments} writers={["bob"]} model="qwen" billing={mockBilling()} />,
    );
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    fireEvent.click(screen.getByRole("button", { name: /Replace action items/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Out of Cloud AI credits");
    expect(alert.textContent).toContain("free");
    expect(screen.getByRole("link", { name: /Buy credits/ }).getAttribute("href")).toBe("#/credits");
    expect(fake.sent).toEqual([]);
  });

  it("the automatic summary waits for credits instead of failing", async () => {
    setAnalyzeWith("cloud");
    const run = vi.fn(async () => undefined);
    let afford = false;
    const canAfford = vi.fn(async () => afford);
    const opts = { meetingId: "m1", live: false, summary: "", canEdit: true, lines: 12, complete: true, busy: false, run, canAfford };
    const { rerender } = renderHook((o: typeof opts) => useAutoSummary(o), { initialProps: opts });
    await waitFor(() => expect(canAfford).toHaveBeenCalled());
    expect(run).not.toHaveBeenCalled();
    // Topped up: the next look writes it.
    afford = true;
    rerender({ ...opts, canAfford: vi.fn(async () => afford) });
    await waitFor(() => expect(run).toHaveBeenCalledWith({ engine: "cloud" }));
  });
});

describe("Plan & credits", () => {
  it("shows Free with no credits, then Cloud AI after buying a pack, with the purchase in Recent", async () => {
    render(<PlanCredits client={mockBilling()} />);
    expect(screen.getByRole("note").textContent).toMatch(/Preview/);
    await waitFor(() => expect(screen.getByTestId("plan-name").textContent).toContain("Free"));
    expect(screen.getByTestId("plan-balance").textContent).toContain("0");
    fireEvent.click(await screen.findByRole("button", { name: "Buy 1,000 credits for $10" }));
    await waitFor(() => expect(screen.getByTestId("plan-name").textContent).toContain("Cloud AI"));
    expect(screen.getByTestId("plan-balance").textContent).toContain("1,000");
    expect(screen.getByTestId("plan-balance").textContent).toContain("about 125 one-hour meetings");
    expect(screen.getByTestId("plan-recent").textContent).toContain("+1,000");
  });

  it("is not there with billing off", () => {
    const { container } = render(<PlanCredits client={null} />);
    expect(container.innerHTML).toBe("");
  });
});
