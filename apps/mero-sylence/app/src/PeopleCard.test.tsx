import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionView, Insights, SegmentView } from "./generated/client";
import { PeopleCard } from "./PeopleCard";
import { talkStats } from "./lib/stats";
import { useAnalyze, type Analyze, type WorkerFactory } from "./useAnalyze";
import { CLOUD_AI_READY, explainAiFailure, getAnalyzeWith, setAnalyzeWith } from "./lib/analyzeWith";
import { GENERIC } from "../../extension/src/lib/cloudAi";
import type { FromInsightsWorker, ToInsightsWorker } from "./ai/insightsProtocol";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const stats = talkStats(
  [
    { startMs: 0, endMs: 6_000, text: "We ship Friday.", label: "Speaker 1" },
    { startMs: 6_000, endMs: 9_000, text: "Who tests it?", label: "Speaker 2" },
  ],
  (s) => s.label,
);

const analyze = (over: Partial<Analyze> = {}): Analyze => ({
  phase: "idle",
  fraction: 0,
  message: null,
  code: null,
  saved: null,
  canWrite: false,
  engine: "local",
  run: vi.fn(async () => {}),
  cancel: vi.fn(),
  ...over,
});

const insights: Insights = {
  model: "go-emotions",
  updatedBy: "bob",
  updatedAt: "1764000000000",
  people: [
    {
      label: "Speaker 1",
      tone: "enthusiastic",
      profile: "Enthusiastic and talked the most (67% of the meeting).",
      emotions: [
        { label: "excitement", share: 520 },
        { label: "neutral", share: 300 },
        { label: "joy", share: 120 },
      ],
      keyPoints: ["We ship Friday."],
    },
  ],
};

const action: ActionView = {
  id: "a1",
  meetingId: "m",
  text: "Write the release notes",
  assignee: "eve",
  done: false,
  sourceSeq: 0,
  createdBy: "bob",
  createdAt: "1",
  updatedAt: "1",
};

const names = (label: string) => (label === "Speaker 1" ? "Eve" : label);

describe("PeopleCard", () => {
  it("offers to analyze when nothing is saved", async () => {
    const a = analyze();
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={a} modelsMissing={async () => []} />);
    // Local model by default: the transcript stays on this laptop.
    expect(screen.getByRole("radio", { name: /Local model/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("analyze-note").textContent).toMatch(/Runs on this laptop/);
    expect(screen.getAllByTestId("person")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /Analyze/ }));
    await waitFor(() => expect(a.run).toHaveBeenCalledWith({ useLlm: false, engine: "local" }));
    expect(screen.queryByTestId("model-download-dialog")?.hasAttribute("open") ?? false).toBe(false);
    expect(screen.queryByLabelText(/Smart notes/)).toBeNull();
  });

  it("asks before downloading the local models: Cancel runs nothing, Download and continue runs", async () => {
    const a = analyze({ canWrite: true });
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={a} modelsMissing={async (repos) => [...repos]} />);
    fireEvent.click(screen.getByLabelText(/Write profiles with Smart notes model/));
    fireEvent.click(screen.getByRole("button", { name: /Analyze/ }));
    let dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    const items = within(dialog).getAllByTestId("model-download-item");
    expect(items.map((i) => i.textContent)).toEqual([expect.stringContaining("Tone and emotions · GoEmotions"), expect.stringMatching(/Profiles and notes · Qwen2\.5/)]);
    expect(items[0]!.textContent).toContain("125 MB");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(a.run).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Analyze/ }));
    dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Download and continue" }));
    await waitFor(() => expect(a.run).toHaveBeenCalledWith({ useLlm: true, engine: "local" }));
  });

  it.skipIf(!CLOUD_AI_READY)("asks nothing before Cloud AI: no model is downloaded", async () => {
    const a = analyze();
    const missing = vi.fn(async (repos: readonly string[]) => [...repos]);
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={a} modelsMissing={missing} />);
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    fireEvent.click(screen.getByRole("button", { name: /Analyze/ }));
    await waitFor(() => expect(a.run).toHaveBeenCalledWith({ useLlm: false, engine: "cloud" }));
    expect(missing).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows Cloud AI as coming soon until it is ready, and analyzes on this laptop even where Cloud AI was kept", async () => {
    if (CLOUD_AI_READY) return;
    setAnalyzeWith("cloud");
    expect(getAnalyzeWith()).toBe("local");
    const a = analyze({ canWrite: true });
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={a} modelsMissing={async () => []} />);
    const cloud = screen.getByRole("radio", { name: /Cloud AI/ }) as HTMLButtonElement;
    expect(cloud.disabled).toBe(true);
    expect(cloud.textContent).toMatch(/Coming soon/);
    expect(screen.getByRole("radio", { name: /Local model/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Analyze/ }));
    await waitFor(() => expect(a.run).toHaveBeenCalledWith(expect.objectContaining({ engine: "local" })));
  });

  it.skipIf(!CLOUD_AI_READY)("analyzes with Cloud AI when chosen, says the transcript is sent there, and keeps the choice", () => {
    const a = analyze({ canWrite: true });
    const first = render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={a} />);
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    expect(screen.getByRole("radio", { name: /Cloud AI/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("analyze-note").textContent).toMatch(/transcript is sent to Cloud AI/);
    // Smart notes are the local model's: not offered with Cloud AI.
    expect(screen.queryByLabelText(/Smart notes/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Analyze/ }));
    expect(a.run).toHaveBeenCalledWith({ useLlm: false, engine: "cloud" });
    expect(getAnalyzeWith()).toBe("cloud");

    first.unmount();
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={a} />);
    expect(screen.getByRole("radio", { name: /Cloud AI/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: /Local model/ }));
    expect(screen.getByLabelText(/Write profiles with Smart notes model/)).toBeTruthy();
    expect(getAnalyzeWith()).toBe("local");
  });

  it("shows Cloud AI's progress without a percentage", () => {
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={analyze({ phase: "writing", engine: "cloud" })} />);
    expect(screen.getByRole("status").textContent).toMatch(/Cloud AI is writing…/);
  });

  it("offers the writing model with WebGPU", async () => {
    const a = analyze({ canWrite: true });
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={a} modelsMissing={async () => []} />);
    fireEvent.click(screen.getByLabelText(/Write profiles with Smart notes model/));
    fireEvent.click(screen.getByRole("button", { name: /Analyze/ }));
    await waitFor(() => expect(a.run).toHaveBeenCalledWith({ useLlm: true, engine: "local" }));
  });

  it("shows progress and cancels", () => {
    const a = analyze({ phase: "classifying", fraction: 0.4 });
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={a} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(a.cancel).toHaveBeenCalled();
  });

  it("says loading, not downloading, when the emotion model is already in this browser", () => {
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={analyze({ phase: "model", modelCached: true })} />);
    expect(screen.getByRole("status").textContent).toMatch(/Loading the emotion model/);
    expect(screen.getByRole("status").textContent).not.toMatch(/Downloading/);
    cleanup();
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={analyze({ phase: "model", modelCached: false })} />);
    expect(screen.getByRole("status").textContent).toMatch(/Downloading the emotion model \(125 MB, once\)/);
  });

  it("shows tone, emotions, profile, key points and the person's action items", () => {
    render(<PeopleCard insights={insights} stats={stats} actions={[action]} displayName={names} canAnalyze analyze={analyze()} />);
    const [eve, other] = screen.getAllByTestId("person");
    const e = within(eve!);
    expect(e.getByText("Eve")).toBeTruthy();
    expect(e.getByText("Speaker 1")).toBeTruthy();
    expect(e.getByText("Enthusiastic")).toBeTruthy();
    expect(e.getByText(/talked the most/)).toBeTruthy();
    expect(e.getByText("excitement")).toBeTruthy();
    expect(e.queryByText("neutral")).toBeNull();
    // Expressiveness apart from the mix; the mix is renormalised without neutral.
    const meter = e.getByRole("meter", { name: "Expressiveness" });
    expect(meter.getAttribute("aria-valuenow")).toBe("68");
    expect(meter.textContent).toContain("High 68%");
    expect(e.getByRole("list", { name: /emotion mix/ }).textContent).toMatch(/excitement81%.*joy19%/);
    // One analysed person: nobody to stand out against.
    expect(e.queryByTestId("standout")).toBeNull();
    expect(within(other!).queryByTestId("expressiveness")).toBeNull();
    expect(e.getByText("We ship Friday.")).toBeTruthy();
    expect(e.getByText("Write the release notes")).toBeTruthy();
    expect(within(other!).queryByText("Write the release notes")).toBeNull();
    expect(screen.getByRole("button", { name: /Re-analyze/ })).toBeTruthy();
    expect(screen.getByText(/go-emotions/)).toBeTruthy();
  });

  it("says where each person stands out against the others, for Cloud AI's tone groups too", () => {
    const lines = ["John", "Eve"].flatMap((label, k) =>
      Array.from({ length: 6 }, (_, i) => ({ startMs: (k * 6 + i) * 4_000, endMs: (k * 6 + i) * 4_000 + 3_000, text: "We talked about the plan.", label })),
    );
    const many = talkStats(lines, (s) => s.label);
    const both: Insights = {
      ...insights,
      model: "cloud",
      people: [
        { label: "John", tone: "curious", profile: "", keyPoints: [], emotions: [{ label: "curious", share: 300 }, { label: "neutral", share: 700 }] },
        { label: "Eve", tone: "neutral", profile: "", keyPoints: [], emotions: [{ label: "neutral", share: 900 }, { label: "positive", share: 100 }] },
      ],
    };
    render(<PeopleCard insights={both} stats={many} actions={[]} displayName={(l) => l} canAnalyze={false} analyze={analyze()} />);
    const [john, eve] = screen.getAllByTestId("person");
    expect(within(john!).getByTestId("standout").textContent).toBe("More curious than the others");
    expect(within(john!).getByRole("meter").textContent).toContain("Medium 30%");
    expect(within(eve!).getByTestId("standout").textContent).toBe("More positive than the others");
    expect(within(eve!).getByTestId("expressiveness").textContent).toContain("Low 10%");
  });

  it("is read-only for people who cannot analyze", () => {
    render(<PeopleCard insights={null} stats={stats} actions={null} displayName={names} canAnalyze={false} analyze={analyze()} />);
    expect(screen.queryByRole("button", { name: /Analyze/ })).toBeNull();
    expect(screen.getByText(/recorder can analyze/)).toBeTruthy();
  });

  it("shows one person at a time and moves between them by tab and arrows", () => {
    render(<PeopleCard insights={insights} stats={stats} actions={[action]} displayName={names} canAnalyze analyze={analyze()} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual([expect.stringContaining("Eve"), expect.stringContaining("Speaker 2")]);
    const [eve, other] = screen.getAllByTestId("person");
    expect(eve!.hidden).toBe(false);
    expect(other!.hidden).toBe(true);
    fireEvent.click(tabs[1]!);
    expect(eve!.hidden).toBe(true);
    expect(other!.hidden).toBe(false);
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Next person" }));
    expect(eve!.hidden).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Previous person" }));
    expect(other!.hidden).toBe(false);
  });

  it("jumps to where a person first spoke", () => {
    const onSeek = vi.fn();
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze={false} analyze={analyze()} onSeek={onSeek} />);
    fireEvent.click(screen.getAllByRole("tab")[1]!);
    fireEvent.click(screen.getByRole("button", { name: /First spoke at/ }));
    expect(onSeek).toHaveBeenCalledWith(6_000);
  });
});

// ── useAnalyze, with a fake worker ──────────────────────────────────────────

function fakeWorker(answer: (m: ToInsightsWorker, post: (r: FromInsightsWorker) => void) => void) {
  const listeners = new Set<(e: Event) => void>();
  const terminate = vi.fn();
  const w = {
    postMessage: (m: ToInsightsWorker) =>
      queueMicrotask(() => answer(m, (r) => listeners.forEach((l) => l({ data: r } as MessageEvent)))),
    terminate,
    addEventListener: (_: string, l: (e: Event) => void) => listeners.add(l),
    removeEventListener: (_: string, l: (e: Event) => void) => listeners.delete(l),
  };
  return { factory: (() => w) as unknown as WorkerFactory, terminate };
}

const segs: SegmentView[] = [
  { seq: 0, startMs: 0, endMs: 6_000, speaker: "others", name: "Speaker 1", text: "We decided to ship the beta on Friday.", edited: false },
  { seq: 1, startMs: 6_000, endMs: 9_000, speaker: "others", name: "Speaker 2", text: "Who tests it before then?", edited: false },
];
const segStats = talkStats(segs, (s) => s.name);

describe("useAnalyze", () => {
  it("classifies every line and saves the insights", async () => {
    const { factory } = fakeWorker((m, post) => {
      if (m.type === "classify") {
        post({ type: "progress", step: "classify", fraction: 0.5 });
        post({ type: "scores", id: m.id, scores: [{ excitement: 0.9 }, { curiosity: 0.9 }] });
      }
    });
    const setInsights = vi.fn(async () => null);
    const workspace = { act: async <T,>(fn: (c: never) => Promise<T>) => fn({ setInsights } as never) };
    const { result } = renderHook(() =>
      useAnalyze({ workspace: workspace as never, meetingId: "m1", segments: segs, labelOf: (s) => s.name, stats: segStats, createWorker: factory }),
    );
    await act(() => result.current.run());
    expect(result.current.phase).toBe("done");
    const args = (setInsights.mock.calls[0] as unknown as [{ meetingId: string; insights: { model: string; people: { label: string; tone: string }[] } }])[0];
    expect(args.meetingId).toBe("m1");
    expect(args.insights.model).toBe("go-emotions");
    expect(args.insights.people.map((p) => [p.label, p.tone])).toEqual([
      ["Speaker 1", "enthusiastic"],
      ["Speaker 2", "curious"],
    ]);
  });

  it("classifies sentences, not whole lines, and skips filler and short ones", async () => {
    const lines: SegmentView[] = [
      { ...segs[0]!, name: "John", text: "Yeah, okay. We decided to ship the beta on Friday. That makes me really happy." },
      { ...segs[1]!, name: "Eve", text: "Sure. Who tests it before then?" },
    ];
    const sent: string[][] = [];
    const { factory } = fakeWorker((m, post) => {
      if (m.type === "classify") {
        sent.push(m.texts);
        post({ type: "scores", id: m.id, scores: [{ neutral: 0.9 }, { joy: 0.8, neutral: 0.1 }, { curiosity: 0.6, neutral: 0.4 }] });
      }
    });
    const setInsights = vi.fn(async () => null);
    const workspace = { act: async <T,>(fn: (c: never) => Promise<T>) => fn({ setInsights } as never) };
    const { result } = renderHook(() =>
      useAnalyze({ workspace: workspace as never, meetingId: "m1", segments: lines, labelOf: (s) => s.name, stats: talkStats(lines, (s) => s.name), createWorker: factory }),
    );
    await act(() => result.current.run());
    expect(sent).toEqual([["We decided to ship the beta on Friday.", "That makes me really happy.", "Who tests it before then?"]]);
    const args = (setInsights.mock.calls[0] as unknown as [{ insights: { people: { label: string; tone: string; emotions: { label: string; share: number }[] }[] } }])[0];
    const john = args.insights.people.find((p) => p.label === "John")!;
    expect(john.tone).toBe("enthusiastic");
    expect(john.emotions).toEqual([
      { label: "joy", share: 500 },
      { label: "neutral", share: 500 },
    ]);
    expect(args.insights.people.find((p) => p.label === "Eve")!.tone).toBe("curious");
  });

  it("reports a model error and cancels cleanly", async () => {
    const { factory, terminate } = fakeWorker((m, post) => {
      if (m.type === "classify") post({ type: "error", id: m.id, error: "no network" });
    });
    const workspace = { act: vi.fn() };
    const { result } = renderHook(() =>
      useAnalyze({ workspace: workspace as never, meetingId: "m1", segments: segs, labelOf: (s) => s.name, stats: segStats, createWorker: factory }),
    );
    await act(() => result.current.run());
    expect(result.current.phase).toBe("error");
    expect(result.current.message).toBe("no network");
    expect(workspace.act).not.toHaveBeenCalled();
    act(() => result.current.cancel());
    await waitFor(() => expect(result.current.phase).toBe("idle"));
    expect(terminate).toHaveBeenCalled();
  });

  it.skipIf(!CLOUD_AI_READY)("with Cloud AI asks the contract and finishes on the meeting's insights", async () => {
    const analyzeWithAi = vi.fn(async () => 3);
    const workspace = { act: async <T,>(fn: (c: never) => Promise<T>) => fn({ analyzeWithAi } as never) };
    let listener: ((e: { kind: string; data: { meetingId: string } }) => void) | null = null;
    const subscribe = vi.fn((fn: never) => {
      listener = fn;
      return () => {
        listener = null;
      };
    });
    const createWorker = vi.fn();
    const { result } = renderHook(() =>
      useAnalyze({
        workspace: workspace as never,
        meetingId: "m1",
        segments: segs,
        labelOf: (s) => s.name,
        stats: segStats,
        createWorker: createWorker as never,
        subscribe: subscribe as never,
        model: "qwen",
      }),
    );
    let done!: Promise<void>;
    act(() => {
      done = result.current.run({ engine: "cloud" });
    });
    await waitFor(() => expect(analyzeWithAi).toHaveBeenCalledWith({ meetingId: "m1", model: "qwen" }));
    await waitFor(() => expect(result.current.message).toMatch(/Cloud AI is reading the meeting \(3 requests\)/));
    expect(result.current.phase).toBe("writing");
    act(() => listener?.({ kind: "InsightsChanged", data: { meetingId: "other" } }));
    expect(result.current.phase).toBe("writing");
    await act(async () => {
      listener?.({ kind: "InsightsChanged", data: { meetingId: "m1" } });
      await done;
    });
    expect(result.current.phase).toBe("done");
    expect(createWorker).not.toHaveBeenCalled();
    expect(listener).toBeNull();
  });

  it.skipIf(!CLOUD_AI_READY)("with Cloud AI says so when no answer comes, and needs a model", async () => {
    const workspace = { act: async <T,>(fn: (c: never) => Promise<T>) => fn({ analyzeWithAi: async () => 3 } as never) };
    const quiet = renderHook(() =>
      useAnalyze({
        workspace: workspace as never,
        meetingId: "m1",
        segments: segs,
        labelOf: (s) => s.name,
        stats: segStats,
        subscribe: (() => () => undefined) as never,
        model: "qwen",
        waitMs: 10,
      }),
    );
    await act(() => quiet.result.current.run({ engine: "cloud" }));
    expect(quiet.result.current.phase).toBe("error");
    expect(quiet.result.current.message).toMatch(/No answer from Cloud AI yet/);

    const unnamed = renderHook(() =>
      useAnalyze({ workspace: workspace as never, meetingId: "m1", segments: segs, labelOf: (s) => s.name, stats: segStats, model: "" }),
    );
    await act(() => unnamed.result.current.run({ engine: "cloud" }));
    expect(unnamed.result.current.message).toMatch(/No Cloud AI model is set/);
  });

  it.skipIf(!CLOUD_AI_READY)("with Cloud AI shows the node's reason when every request is refused", async () => {
    let listener: ((e: { kind: string; data: Record<string, string> }) => void) | null = null;
    const subscribe = (fn: never) => {
      listener = fn;
      return () => {
        listener = null;
      };
    };
    const refused = "not set up: secret NEAR_AI_API_KEY has no value for this app";
    const reason = JSON.stringify({ code: "CloudAi", fields: { code: "not_set_up", fatal: true, message: refused } });
    // The node refuses both requests while the call is answered.
    const analyzeWithAi = vi.fn(async () => {
      listener?.({ kind: "ActionFailed", data: { actionId: "1", method: "aiPerson", reason } });
      return 2;
    });
    const workspace = { act: async <T,>(fn: (c: never) => Promise<T>) => fn({ analyzeWithAi } as never) };
    const { result } = renderHook(() =>
      useAnalyze({ workspace: workspace as never, meetingId: "m1", segments: segs, labelOf: (s) => s.name, stats: segStats, subscribe: subscribe as never, model: "qwen" }),
    );
    let done!: Promise<void>;
    act(() => {
      done = result.current.run({ engine: "cloud" });
    });
    await waitFor(() => expect(analyzeWithAi).toHaveBeenCalled());
    // Another action's failure is not Analyze's.
    act(() => listener?.({ kind: "ActionFailed", data: { actionId: "2", method: "somethingElse", reason: "x" } }));
    expect(result.current.phase).toBe("writing");
    await act(async () => {
      // Failed after Cloud AI took it: told to whoever asked.
      listener?.({ kind: "AiFailed", data: { method: "aiSummary", reason: refused, code: "not_set_up", fatal: true, meetingId: "m1", folderId: "" } } as never);
      await done;
    });
    expect(result.current.phase).toBe("error");
    expect(result.current.engine).toBe("cloud");
    expect(result.current.message).toBe(explainAiFailure({ code: "not_set_up", fatal: true }));
    expect(listener).toBeNull();
  });
});

describe("Cloud AI not approved", () => {
  it("shows the refusal as a callout with a title and what to do", () => {
    const message = explainAiFailure({ code: "not_approved", fatal: true });
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={analyze({ phase: "error", engine: "cloud", message, code: "not_approved" })} />);
    const callout = screen.getByRole("alert");
    expect(callout.className).toMatch(/callout warn/);
    expect(within(callout).getByText("Use the local model for now")).toBeTruthy();
    expect(callout.textContent).toMatch(/Cloud AI isn't turned on for this workspace, so nothing was sent/);
    expect(callout.textContent).toMatch(/Calimero turns Cloud AI on for workspaces/);
    expect(callout.textContent).toMatch(/pick Local model above/);
  });

  it("keeps other errors as a plain error line", () => {
    render(<PeopleCard insights={null} stats={stats} actions={[]} displayName={names} canAnalyze analyze={analyze({ phase: "error", message: "There is no transcript to analyze yet." })} />);
    const line = screen.getByRole("alert");
    expect(line.className).toBe("err");
  });
});

describe("explainAiFailure", () => {
  it("says the sentence for the failure's code, never the node's words", () => {
    expect(explainAiFailure({ code: "not_approved", fatal: true })).toMatch(/isn't turned on for this workspace, so/);
    expect(explainAiFailure({ code: "awaiting_approval", fatal: true })).toBe(
      "Cloud AI isn't approved for this version of Sylence in this workspace yet, so nothing was sent.",
    );
    expect(explainAiFailure({ code: "over_monthly_limit", fatal: true })).toMatch(/allowance for the month/);
    expect(explainAiFailure({ code: "failed", fatal: false })).toBe(GENERIC);
  });
});
