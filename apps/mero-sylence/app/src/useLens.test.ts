import { createElement, type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderMeeting, SegmentView } from "./generated/client";
import type { FromInsightsWorker, ToInsightsWorker } from "./ai/insightsProtocol";
import type { WriterWorker } from "./lib/regenerateActions";
import { runLensWithCloudAi, type LensOutcome, type LensProgress } from "./lib/lens";
import { fakeWorkspace, meeting } from "./test/workspace";
import { classifierOn, readWholeTranscript, useLens } from "./useLens";
import { LensRunPill, LensRunsProvider, lensEta, readPerCallMs, recordPerCallMs } from "./LensRuns";
import { LENS_SHAPES, LensLoader } from "./LensLoader";
import { LensRunner } from "./LensResults";

const flags = vi.hoisted(() => ({ cloud: true }));
vi.mock("./lib/analyzeWith", async (original) => {
  const real = await original<typeof import("./lib/analyzeWith")>();
  return {
    ...real,
    get CLOUD_AI_READY() {
      return flags.cloud;
    },
  };
});
vi.mock("./lib/lens", async (original) => ({ ...(await original<typeof import("./lib/lens")>()), runLensWithCloudAi: vi.fn() }));

const cloudRun = vi.mocked(runLensWithCloudAi);
const DONE: LensOutcome = { read: 1, cached: 0, failed: [], compared: true };

beforeEach(() => {
  flags.cloud = true;
  cloudRun.mockReset();
  cloudRun.mockResolvedValue(DONE);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const seg = (seq: number, speaker: string, name: string, text: string): SegmentView => ({ seq, speaker, name, text, startMs: seq * 1_000, endMs: seq * 1_000 + 500, edited: false });
const interview = [seg(0, "you", "", "How would you design leader election?"), seg(1, "others", "Eve", "I would use Raft with randomized timeouts so two nodes rarely collide.")];

const item = (id: string): FolderMeeting => ({
  meeting: meeting({ id, title: `Call ${id}` }),
  addedBy: "bob",
  addedAt: "1",
  candidate: "",
  interviewers: [],
  rolesBy: "",
  rolesAt: "0",
});

/** The insights worker: emotion scores for whatever it is asked. */
function lensWorker() {
  const made: { posted: ToInsightsWorker[]; terminate: ReturnType<typeof vi.fn> }[] = [];
  const create = (): WriterWorker => {
    const listeners = new Set<(e: Event) => void>();
    const posted: ToInsightsWorker[] = [];
    const terminate = vi.fn();
    made.push({ posted, terminate });
    const reply = (data: FromInsightsWorker) => setTimeout(() => listeners.forEach((fn) => fn({ data } as MessageEvent)), 0);
    return {
      postMessage: (m: ToInsightsWorker) => {
        posted.push(m);
        if (m.type === "classify") reply({ type: "scores", id: m.id, scores: m.texts.map(() => ({ joy: 0.9 })) });
      },
      terminate,
      addEventListener: ((_: string, fn: (e: Event) => void) => listeners.add(fn)) as never,
      removeEventListener: ((_: string, fn: (e: Event) => void) => listeners.delete(fn)) as never,
    };
  };
  return { create, made };
}

type Lens = ReturnType<typeof useLens>;

/** The provider with a page per folder that can come and go, as navigation does. */
function setup({ missing = [] as string[], folders = ["f1"] } = {}) {
  const fake = fakeWorkspace({});
  const worker = lensWorker();
  const modelsMissing = vi.fn(async (repos: readonly string[]) => repos.filter((r) => missing.includes(r)));
  const lenses: Record<string, Lens> = {};
  function Page({ folderId }: { folderId: string }) {
    lenses[folderId] = useLens({
      folderId,
      name: folderId === "f1" ? "Backend" : "Design",
      brief: { role: "Backend engineer", needs: "", lookFor: "", questions: [], criteria: [] },
      calls: [{ item: item(`${folderId}-aa11`), candidate: null }],
      reviews: [],
      memberNames: [],
    });
    return null;
  }
  const tree = (shown: readonly string[]): ReactNode =>
    createElement(
      LensRunsProvider,
      {
        workspace: fake.workspace,
        createWorker: worker.create,
        modelsMissing,
        billing: null,
        waitMs: 1_000,
        children: [
          ...shown.map((f) => createElement(Page, { key: f, folderId: f })),
          createElement(LensRunPill, { key: "pill" }),
        ],
      },
    );
  const view = render(tree(folders));
  const show = (shown: readonly string[]) => view.rerender(tree(shown));
  return { fake, worker, lenses, modelsMissing, show, view };
}

/** A Cloud AI run that waits until the test lets it finish. */
function heldRuns() {
  const release: Record<string, (o: LensOutcome) => void> = {};
  const progress: Record<string, (p: LensProgress) => void> = {};
  cloudRun.mockImplementation(
    (deps) =>
      new Promise<LensOutcome>((resolve) => {
        release[deps.folderId] = resolve;
        progress[deps.folderId] = (p) => deps.onProgress?.(p);
      }),
  );
  return { release, progress };
}

describe("useLens", () => {
  it("reviews with Cloud AI, reading tone with the emotion model on this laptop", async () => {
    const { worker, lenses, modelsMissing } = setup();
    await act(() => lenses.f1!.run());
    await waitFor(() => expect(lenses.f1!.state.phase).toBe("done"));
    const state = lenses.f1!.state;
    expect(state.phase === "done" && state.outcome).toEqual(DONE);
    // Only the emotion model is ever asked about: no grading model downloads.
    expect(modelsMissing).toHaveBeenCalledWith(["SamLowe/roberta-base-go_emotions-onnx"]);
    expect(cloudRun).toHaveBeenCalledTimes(1);
    expect(cloudRun.mock.calls[0]![0]).toMatchObject({ folderId: "f1", force: false });
    expect(cloudRun.mock.calls[0]![0].classify).toBeTypeOf("function");
    expect(worker.made[0]!.posted.some((m) => m.type === "loadWriter" || m.type === "generate")).toBe(false);
    expect(worker.made[0]!.terminate).toHaveBeenCalled();
  });

  it("passes on the call asked for and a forced run", async () => {
    const { lenses } = setup();
    await act(() => lenses.f1!.run(true, "f1-aa11"));
    await waitFor(() => expect(lenses.f1!.state.phase).toBe("done"));
    expect(cloudRun.mock.calls[0]![0]).toMatchObject({ force: true, only: "f1-aa11" });
  });

  it("says it is coming soon and starts nothing while Cloud AI is off", async () => {
    flags.cloud = false;
    const { worker, lenses, modelsMissing, fake } = setup();
    await act(() => lenses.f1!.run());
    const state = lenses.f1!.state;
    expect(state.phase === "error" && state.message).toMatch(/needs Cloud AI/);
    expect(cloudRun).not.toHaveBeenCalled();
    expect(modelsMissing).not.toHaveBeenCalled();
    expect(worker.made).toHaveLength(0);
    expect(fake.sent).toHaveLength(0);
  });

  it("asks about the emotion model in one dialog for the workspace, and starts nothing on Cancel", async () => {
    const { worker, lenses } = setup({ missing: ["SamLowe/roberta-base-go_emotions-onnx"] });
    await act(() => lenses.f1!.run());
    const dialog = await screen.findByRole("dialog");
    act(() => (dialog.querySelector("button") as HTMLButtonElement).click());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => undefined);
    expect(worker.made).toHaveLength(0);
  });

  it("cancels a run: back to idle, the worker stopped", async () => {
    heldRuns();
    const { worker, lenses } = setup();
    await act(() => lenses.f1!.run());
    await waitFor(() => expect(cloudRun).toHaveBeenCalled());
    act(() => lenses.f1!.cancel());
    expect(lenses.f1!.state.phase).toBe("idle");
    expect(worker.made[0]!.terminate).toHaveBeenCalled();
    expect(cloudRun.mock.calls[0]![0].live!()).toBe(false);
  });
});

describe("a review that outlives its page", () => {
  it("keeps running when the page goes, and shows its result when it comes back", async () => {
    const { release } = heldRuns();
    const { lenses, show, worker } = setup();
    await act(() => lenses.f1!.run());
    await waitFor(() => expect(cloudRun).toHaveBeenCalled());
    const live = cloudRun.mock.calls[0]![0].live!;
    // Off to the Calls tab, a meeting, anywhere.
    show([]);
    expect(live()).toBe(true);
    expect(worker.made[0]!.terminate).not.toHaveBeenCalled();
    await act(async () => release.f1!(DONE));
    show(["f1"]);
    await waitFor(() => expect(lenses.f1!.state.phase).toBe("done"));
  });

  it("shows where it is in the workspace bar, linking back to the collection", async () => {
    const { progress, release } = heldRuns();
    const { lenses, show } = setup();
    await act(() => lenses.f1!.run());
    await waitFor(() => expect(cloudRun).toHaveBeenCalled());
    act(() => progress.f1!({ done: 1, of: 6, step: "x" }));
    show([]);
    const pill = screen.getByTestId("lens-pill");
    expect(pill.textContent).toBe("Reviewing ‘Backend’ · 2/5");
    expect(pill.getAttribute("href")).toBe("#/f/f1/results");
    await act(async () => release.f1!(DONE));
    await waitFor(() => expect(screen.queryByTestId("lens-pill")).toBeNull());
  });
});

describe("one review at a time", () => {
  it("queues a second collection behind the first, then runs it in order", async () => {
    const { release } = heldRuns();
    const { lenses } = setup({ folders: ["f1", "f2"] });
    await act(() => lenses.f1!.run());
    await waitFor(() => expect(cloudRun).toHaveBeenCalledTimes(1));
    await act(() => lenses.f2!.run());
    expect(lenses.f2!.state).toEqual({ phase: "queued", behind: "Backend" });
    expect(cloudRun).toHaveBeenCalledTimes(1);
    await act(async () => release.f1!(DONE));
    await waitFor(() => expect(cloudRun).toHaveBeenCalledTimes(2));
    expect(cloudRun.mock.calls.map((c) => c[0].folderId)).toEqual(["f1", "f2"]);
    expect(lenses.f1!.state.phase).toBe("done");
    expect(lenses.f2!.state.phase).toBe("running");
    await act(async () => release.f2!(DONE));
    await waitFor(() => expect(lenses.f2!.state.phase).toBe("done"));
  });

  it("takes a queued review out on Cancel; the running one goes on", async () => {
    const { release } = heldRuns();
    const { lenses } = setup({ folders: ["f1", "f2"] });
    await act(() => lenses.f1!.run());
    await waitFor(() => expect(cloudRun).toHaveBeenCalledTimes(1));
    await act(() => lenses.f2!.run());
    act(() => lenses.f2!.cancel());
    expect(lenses.f2!.state.phase).toBe("idle");
    await act(async () => release.f1!(DONE));
    await waitFor(() => expect(lenses.f1!.state.phase).toBe("done"));
    expect(cloudRun).toHaveBeenCalledTimes(1);
  });

  it("won't start while another tab holds the review lock", async () => {
    const request = vi.fn(async (_name: string, _opts: unknown, fn: (lock: unknown) => unknown) => fn(null));
    vi.stubGlobal("navigator", { ...navigator, locks: { request } });
    const { lenses } = setup();
    await act(() => lenses.f1!.run());
    await waitFor(() => expect(lenses.f1!.state.phase).toBe("error"));
    const state = lenses.f1!.state;
    expect(state.phase === "error" && state.message).toMatch(/Another tab is reviewing/);
    expect(request).toHaveBeenCalledWith("sylence-lens", { ifAvailable: true }, expect.any(Function));
    expect(cloudRun).not.toHaveBeenCalled();
  });
});

describe("how long a review takes", () => {
  it("starts with the last runs' average and times each call", async () => {
    localStorage.setItem("sylence.lens.perCallMs", "20000");
    const { progress, release } = heldRuns();
    const { lenses } = setup();
    await act(() => lenses.f1!.run());
    await waitFor(() => expect(cloudRun).toHaveBeenCalled());
    const first = lenses.f1!.state;
    expect(first).toMatchObject({ phase: "running", done: 0, of: 2, perCallMs: 20_000, startedAt: expect.any(Number) });
    act(() => progress.f1!({ done: 1, of: 2, step: "Cloud AI is comparing the candidates" }));
    expect(readPerCallMs()).not.toBe(20_000);
    await act(async () => release.f1!(DONE));
  });

  it("says the time left and per call", () => {
    const base = { phase: "running" as const, step: "", fraction: 0, startedAt: 0, stepAt: 0 };
    expect(lensEta({ ...base, done: 1, of: 6, perCallMs: 25_000 }, 0)).toBe("About 2 min left · ~25 s per call");
    expect(lensEta({ ...base, done: 4, of: 5, perCallMs: 25_000 }, 10_000)).toBe("Less than a minute left · ~25 s per call");
    expect(lensEta({ ...base, done: 0, of: 3, perCallMs: null }, 0)).toBeNull();
  });

  it("shows the loader, the call and the time left while running; the collection ahead while queued", () => {
    const lens = { run: vi.fn(), cancel: vi.fn() };
    const props = { ready: true, calls: 5, toRead: 5, report: null, onEditBrief: () => undefined };
    const running = { phase: "running" as const, step: "“Call 2”: reading the tone", fraction: 0.2, done: 1, of: 6, startedAt: 0, stepAt: Date.now(), perCallMs: 25_000 };
    const view = render(createElement(LensRunner, { ...props, lens: { ...lens, state: running } }));
    expect(screen.getByTestId("lens-loader")).toBeTruthy();
    expect(screen.getByTestId("lens-eta").textContent).toBe("Call 2 of 5 · About 2 min left · ~25 s per call");
    view.rerender(createElement(LensRunner, { ...props, lens: { ...lens, state: { phase: "queued", behind: "Backend" } } }));
    expect(screen.getByTestId("lens-queued").textContent).toMatch(/Queued\. Another review is running: ‘Backend’/);
  });

  it("keeps a rolling average across runs", () => {
    expect(readPerCallMs()).toBeNull();
    expect(recordPerCallMs(20_000)).toBe(20_000);
    expect(recordPerCallMs(30_000)).toBe(23_000);
    expect(readPerCallMs()).toBe(23_000);
  });

  it("morphs between shapes with the same points, and holds still under reduced motion", () => {
    const counts = LENS_SHAPES.map((d) => d.split("L").length);
    expect(new Set(counts)).toEqual(new Set([10]));
    const { container, unmount } = render(createElement(LensLoader));
    expect(container.querySelector("animate")).toBeTruthy();
    unmount();
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    const still = render(createElement(LensLoader));
    expect(still.container.querySelector("animate")).toBeNull();
  });
});

describe("the lens's helpers", () => {
  it("reads a whole transcript a page at a time", async () => {
    const pages: Record<number, { segments: SegmentView[]; next: number | null }> = {
      0: { segments: [interview[0]!], next: 1 },
      1: { segments: [interview[1]!], next: null },
    };
    const fake = fakeWorkspace({ transcript: (args) => pages[args.fromSeq as number] });
    expect(await readWholeTranscript(fake.workspace.client!, "aa11")).toEqual(interview);
    expect(fake.sent.map((s) => s.args.fromSeq)).toEqual([0, 1]);
  });

  it("asks the worker for emotion scores and passes its error on", async () => {
    const worker = lensWorker();
    const w = worker.create();
    await expect(classifierOn(w)(["hi", "there"])).resolves.toEqual([{ joy: 0.9 }, { joy: 0.9 }]);
    const failing: WriterWorker = {
      postMessage: (m: ToInsightsWorker) => setTimeout(() => listener?.({ data: { type: "error", id: (m as { id: number }).id, error: "no model" } } as MessageEvent), 0),
      terminate: vi.fn(),
      addEventListener: ((_: string, fn: (e: Event) => void) => (listener = fn)) as never,
      removeEventListener: (() => (listener = null)) as never,
    };
    let listener: ((e: Event) => void) | null = null;
    await expect(classifierOn(failing)(["x"])).rejects.toThrow("no model");
  });
});
