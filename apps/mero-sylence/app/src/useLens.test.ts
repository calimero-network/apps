import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderMeeting, SegmentView } from "./generated/client";
import type { FromInsightsWorker, ToInsightsWorker } from "./ai/insightsProtocol";
import type { WriterWorker } from "./lib/regenerateActions";
import { runLensWithCloudAi, type LensOutcome } from "./lib/lens";
import { fakeWorkspace, meeting } from "./test/workspace";
import { classifierOn, readWholeTranscript, useLens } from "./useLens";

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

function setup({ missing = [] as string[] } = {}) {
  const fake = fakeWorkspace({});
  const worker = lensWorker();
  const modelsMissing = vi.fn(async (repos: readonly string[]) => repos.filter((r) => missing.includes(r)));
  const hook = renderHook(() =>
    useLens({
      workspace: fake.workspace,
      folderId: "f1",
      brief: { role: "Backend engineer", needs: "", lookFor: "", questions: [], criteria: [] },
      calls: [{ item: item("aa11"), candidate: null }],
      reviews: [],
      memberNames: [],
      createWorker: worker.create,
      modelsMissing,
      billing: null,
    }),
  );
  return { fake, worker, hook, modelsMissing };
}

describe("useLens", () => {
  it("reviews with Cloud AI, reading tone with the emotion model on this laptop", async () => {
    const { worker, hook, modelsMissing } = setup();
    await act(() => hook.result.current.run());
    await waitFor(() => expect(hook.result.current.state.phase).toBe("done"));
    const state = hook.result.current.state;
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
    const { hook } = setup();
    await act(() => hook.result.current.run(true, "aa11"));
    await waitFor(() => expect(hook.result.current.state.phase).toBe("done"));
    expect(cloudRun.mock.calls[0]![0]).toMatchObject({ force: true, only: "aa11" });
  });

  it("says it is coming soon and starts nothing while Cloud AI is off", async () => {
    flags.cloud = false;
    const { worker, hook, modelsMissing, fake } = setup();
    await act(() => hook.result.current.run());
    const state = hook.result.current.state;
    expect(state.phase === "error" && state.message).toMatch(/needs Cloud AI/);
    expect(cloudRun).not.toHaveBeenCalled();
    expect(modelsMissing).not.toHaveBeenCalled();
    expect(worker.made).toHaveLength(0);
    expect(fake.sent).toHaveLength(0);
  });

  it("starts nothing once the page goes while the emotion model's download is asked about", async () => {
    const { worker, hook } = setup({ missing: ["SamLowe/roberta-base-go_emotions-onnx"] });
    let running: Promise<void> | undefined;
    act(() => {
      running = hook.result.current.run();
    });
    await waitFor(() => expect(hook.result.current.dialog).toBeTruthy());
    hook.unmount();
    await running;
    expect(worker.made).toHaveLength(0);
    expect(cloudRun).not.toHaveBeenCalled();
  });

  it("cancels a run: back to idle, the worker stopped", async () => {
    cloudRun.mockImplementation(() => new Promise(() => undefined));
    const { worker, hook } = setup();
    act(() => {
      void hook.result.current.run();
    });
    await waitFor(() => expect(cloudRun).toHaveBeenCalled());
    act(() => hook.result.current.cancel());
    expect(hook.result.current.state.phase).toBe("idle");
    expect(worker.made[0]!.terminate).toHaveBeenCalled();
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
