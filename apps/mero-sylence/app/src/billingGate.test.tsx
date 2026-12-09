import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionView, SegmentView } from "./sylenceApi";
import { fakeWorkspace } from "./test/workspace";
import { RegenerateActions } from "./RegenerateActions";
import { PlanCredits } from "./PlanCredits";
import { useAnalyze } from "./useAnalyze";
import { useAutoSummary } from "./lib/autoSummary";
import { CLOUD_AI_READY, setAnalyzeWith } from "./lib/analyzeWith";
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

describe("while Cloud AI is coming soon", () => {
  it.skipIf(CLOUD_AI_READY)("Analyze asked for Cloud AI runs on this laptop and never asks the contract", async () => {
    const analyzeWithAi = vi.fn(async () => 3);
    const billing = mockBilling();
    const balance = vi.spyOn(billing, "balance");
    const workspace = { act: async <T,>(fn: (c: never) => Promise<T>) => fn({ analyzeWithAi } as never) };
    const { result } = renderHook(() =>
      useAnalyze({ workspace: workspace as never, meetingId: "m1", segments, labelOf, stats, subscribe: (() => () => undefined) as never, model: "qwen", billing, waitMs: 10 }),
    );
    await act(async () => {
      await result.current.run({ engine: "cloud" }).catch(() => undefined);
    });
    expect(result.current.engine).toBe("local");
    expect(analyzeWithAi).not.toHaveBeenCalled();
    expect(balance).not.toHaveBeenCalled();
  });

  it.skipIf(CLOUD_AI_READY)("no automatic summary, even where Cloud AI was kept", async () => {
    setAnalyzeWith("cloud");
    const run = vi.fn(async () => undefined);
    const canAfford = vi.fn(async () => true);
    renderHook(() => useAutoSummary({ meetingId: "m1", live: false, summary: "", canEdit: true, lines: 12, complete: true, busy: false, run, canAfford }));
    await new Promise((r) => setTimeout(r, 20));
    expect(canAfford).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it.skipIf(CLOUD_AI_READY)("Plan shows Cloud AI as coming soon, with nothing to buy and no balance read", () => {
    const billing = mockBilling();
    const balance = vi.spyOn(billing, "balance");
    const checkout = vi.spyOn(billing, "checkout");
    render(<PlanCredits client={billing} />);
    expect(screen.getByTestId("plan-name").textContent).toContain("Free");
    expect(screen.getByTestId("plan-cloud-soon").textContent).toContain("Coming soon");
    expect(screen.queryByRole("button", { name: /Buy/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Coming soon" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByTestId("plan-balance")).toBeNull();
    expect(balance).not.toHaveBeenCalled();
    expect(checkout).not.toHaveBeenCalled();
  });

  it.skipIf(CLOUD_AI_READY)("Regenerate keeps Cloud AI disabled and offers no Buy link", () => {
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "x", analyzeWithAi: () => 2 });
    render(
      <RegenerateActions workspace={fake.workspace} meetingId="m1" actions={[generated]} segments={segments} writers={["bob"]} model="qwen" billing={mockBilling()} />,
    );
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    const cloud = screen.getByRole("radio", { name: /Cloud AI/ });
    expect(cloud.hasAttribute("disabled")).toBe(true);
    expect(cloud.textContent).toContain("Coming soon");
    expect(screen.queryByRole("link", { name: /Buy/ })).toBeNull();
  });
});

describe.skipIf(!CLOUD_AI_READY)("Cloud AI with no calls left (billing on)", () => {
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
    expect(result.current.message).toMatch(/^Out of Cloud AI calls: you have none left/);
    expect(analyzeWithAi).not.toHaveBeenCalled();
  });

  it("Analyze runs once there are calls, and the run takes one", async () => {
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
    expect((await billing.balance()).credits).toBe(9);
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

  it("Regenerate shows the callout with Buy 10 calls and leaves the action items alone", async () => {
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "x", analyzeWithAi: () => 2 });
    render(
      <RegenerateActions workspace={fake.workspace} meetingId="m1" actions={[generated]} segments={segments} writers={["bob"]} model="qwen" billing={mockBilling()} />,
    );
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    fireEvent.click(screen.getByRole("button", { name: /Replace action items/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Out of Cloud AI calls");
    expect(alert.textContent).toContain("free");
    expect(screen.getByRole("link", { name: /Buy 10 calls/ }).getAttribute("href")).toBe("#/plan");
    expect(fake.sent).toEqual([]);
  });

  it("the automatic summary waits for calls instead of failing", async () => {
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

describe("Plan", () => {
  it.skipIf(!CLOUD_AI_READY)("shows Free with no calls, then Cloud AI after buying 10, with the purchase in Recent", async () => {
    render(<PlanCredits client={mockBilling()} />);
    expect(screen.getByRole("note").textContent).toMatch(/Preview/);
    await waitFor(() => expect(screen.getByTestId("plan-name").textContent).toContain("Free"));
    expect(screen.getByTestId("plan-balance").textContent).toContain("0");
    fireEvent.click(await screen.findByRole("button", { name: "Buy 10 calls for $14" }));
    await waitFor(() => expect(screen.getByTestId("plan-name").textContent).toContain("Cloud AI"));
    expect(screen.getByTestId("plan-balance").textContent).toContain("10");
    expect(screen.getByTestId("plan-recent").textContent).toContain("+10");
    expect(screen.getByTestId("plan-credits").textContent).not.toMatch(/credit/i);
  });

  it("is not there with billing off", () => {
    const { container } = render(<PlanCredits client={null} />);
    expect(container.innerHTML).toBe("");
  });
});
