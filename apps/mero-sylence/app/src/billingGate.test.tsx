import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionView, SegmentView } from "./sylenceApi";
import { fakeWorkspace } from "./test/workspace";
import { RegenerateActions } from "./RegenerateActions";
import { PlanCredits } from "./PlanCredits";
import { useAnalyze } from "./useAnalyze";
import { useAutoSummary } from "./lib/autoSummary";
import { CLOUD_AI_READY, setAnalyzeWith } from "./lib/analyzeWith";
import { mockBilling } from "./lib/billing";

/** The mock with `calls` bought. */
const withCalls = (calls: number) => mockBilling(localStorage, { start: { calls } });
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
    const checkout = vi.spyOn(billing.api, "checkout");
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
      useAnalyze({ workspace: workspace as never, meetingId: "m1", segments, labelOf, stats, subscribe: (() => () => undefined) as never, model: "qwen", billing: withCalls(0) }),
    );
    await act(async () => {
      await result.current.run({ engine: "cloud" });
    });
    expect(result.current.phase).toBe("error");
    expect(result.current.message).toMatch(/^Out of Cloud AI calls: this workspace has none left/);
    expect(analyzeWithAi).not.toHaveBeenCalled();
  });

  it("Analyze runs once there are calls, and the run takes one", async () => {
    const billing = withCalls(10);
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

  it("Regenerate locks Cloud AI with the way to buy and leaves the action items alone", async () => {
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "x", analyzeWithAi: () => 2 });
    render(
      <RegenerateActions workspace={fake.workspace} meetingId="m1" actions={[generated]} segments={segments} writers={["bob"]} model="qwen" billing={withCalls(0)} />,
    );
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    const lock = await screen.findByTestId("cloud-ai-locked");
    expect(lock.textContent).toContain("Out of Cloud AI calls");
    expect(lock.textContent).toContain("free");
    expect(screen.getByRole("link", { name: /Buy calls/ }).getAttribute("href")).toBe("#/billing");
    expect((screen.getByRole("button", { name: /Replace action items/ }) as HTMLButtonElement).disabled).toBe(true);
    // Local stays open.
    fireEvent.click(screen.getByRole("radio", { name: /Local model/ }));
    expect(screen.queryByTestId("cloud-ai-locked")).toBeNull();
    expect((screen.getByRole("button", { name: /Replace action items/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(fake.sent).toEqual([]);
  });

  it("Regenerate shows the calls left, and re-running on the same content is free", async () => {
    const billing = withCalls(3);
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "x", analyzeWithAi: () => 2 });
    const { unmount } = render(
      <RegenerateActions workspace={fake.workspace} meetingId="m1" actions={[generated]} segments={segments} writers={["bob"]} model="qwen" billing={billing} />,
    );
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    expect((await screen.findByTestId("cloud-ai-calls")).textContent).toContain("Uses 1 of this workspace's 3 Cloud AI calls");
    unmount();
    billing.simulateRun!("m1");
    render(<RegenerateActions workspace={fake.workspace} meetingId="m1" actions={[generated]} segments={segments} writers={["bob"]} model="qwen" billing={billing} />);
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    expect((await screen.findByTestId("cloud-ai-calls")).textContent).toContain("already used its call: re-running on the same content is free");
  });

  it("Regenerate shows nothing about calls while billing is not set up", async () => {
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "x", analyzeWithAi: () => 2 });
    render(
      <RegenerateActions
        workspace={fake.workspace}
        meetingId="m1"
        actions={[generated]}
        segments={segments}
        writers={["bob"]}
        model="qwen"
        billing={mockBilling(localStorage, { start: { configured: false } })}
      />,
    );
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("cloud-ai-locked")).toBeNull();
    expect(screen.queryByTestId("cloud-ai-calls")).toBeNull();
    expect((screen.getByRole("button", { name: /Replace action items/ }) as HTMLButtonElement).disabled).toBe(false);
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

describe("Plan on the Profile page", () => {
  it.skipIf(!CLOUD_AI_READY)("says the workspace's calls left and opens Billing", async () => {
    render(<PlanCredits client={withCalls(4)} />);
    await waitFor(() => expect(screen.getByTestId("plan-balance").textContent).toBe("4 Cloud AI calls left in this workspace."));
    expect(screen.getByTestId("open-billing").getAttribute("href")).toBe("#/billing");
  });

  it.skipIf(!CLOUD_AI_READY)("says local models are free while billing is not set up", async () => {
    render(<PlanCredits client={mockBilling(localStorage, { start: { configured: false } })} />);
    await waitFor(() => expect(screen.getByTestId("plan-balance").textContent).toContain("Local models are free"));
  });

  it.skipIf(!CLOUD_AI_READY)("asks for a workspace when none is open, and says when billing can't be read", async () => {
    const { unmount } = render(<PlanCredits client={withCalls(4)} hasWorkspace={false} />);
    expect(screen.getByTestId("plan-balance").textContent).toContain("Open a workspace");
    expect(screen.queryByTestId("open-billing")).toBeNull();
    unmount();
    const down = { ...withCalls(0), balance: () => Promise.reject(new Error("offline")) };
    render(<PlanCredits client={down} />);
    await waitFor(() => expect(screen.getByTestId("plan-balance").textContent).toContain("couldn't be read"));
  });

  it("is not there with billing off", () => {
    const { container } = render(<PlanCredits client={null} />);
    expect(container.innerHTML).toBe("");
  });
});
