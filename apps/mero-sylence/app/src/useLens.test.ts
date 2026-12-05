import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Brief, FolderMeeting, Review, SegmentView } from "./generated/client";
import type { FromInsightsWorker, ToInsightsWorker } from "./ai/insightsProtocol";
import type { WriterWorker } from "./lib/regenerateActions";
import { CLOUD_AI_READY, setAnalyzeWith } from "./lib/analyzeWith";
import { fakeWorkspace, meeting } from "./test/workspace";
import { classifierOn, readWholeTranscript, useLens } from "./useLens";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const brief: Brief = { role: "Backend engineer", needs: "Distributed systems", lookFor: "", questions: [], criteria: [] };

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

const review = (meetingId: string): Review => ({
  meetingId,
  key: "k",
  candidate: "Eve",
  name: "Eve",
  model: "local",
  overall: 80,
  attitude: null,
  knowledge: 80,
  answers: [],
  criteria: [],
  risk: "",
  summary: "",
  updatedBy: "bob",
  updatedAt: "1",
});

/** The insights worker: emotion scores, and the writer's answers by what each prompt asks. */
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
        if (m.type === "generate") {
          const system = m.messages[0]!.content;
          const text = system.includes("List every real question")
            ? '{"pairs": [{"question": "Leader election", "q": 0, "a": [1]}]}'
            : system.includes("grade one interview answer")
              ? '{"score": 4, "line": 1, "evidence": "Raft", "reason": "Correct"}'
              : '{"best": "C1", "reason": "Only one."}';
          reply({ type: "text", id: m.id, text });
        }
      },
      terminate,
      addEventListener: ((_: string, fn: (e: Event) => void) => listeners.add(fn)) as never,
      removeEventListener: ((_: string, fn: (e: Event) => void) => listeners.delete(fn)) as never,
    };
  };
  return { create, made };
}

function setup({ webgpu = true, missing = [] as string[], calls = [item("aa11")] } = {}) {
  const fake = fakeWorkspace({
    transcript: () => ({ segments: interview, next: null }),
    saveReview: (args) => ({ ...review(args.meetingId as string), key: (args.review as { key: string }).key }),
    saveReport: (args) => ({ ...(args.report as object), order: ["aa11"], updatedBy: "bob", updatedAt: "1" }),
  });
  const worker = lensWorker();
  const modelsMissing = vi.fn(async (repos: readonly string[]) => repos.filter((r) => missing.includes(r)));
  const hook = renderHook(() =>
    useLens({
      workspace: fake.workspace,
      folderId: "f1",
      brief,
      calls: calls.map((i) => ({ item: i, candidate: null })),
      reviews: [],
      memberNames: [],
      createWorker: worker.create,
      webgpu: () => webgpu,
      modelsMissing,
    }),
  );
  return { fake, worker, hook, modelsMissing };
}

describe("useLens", () => {
  it("reviews on this laptop: asks about the models, grades the calls, saves the reviews and the comparison", async () => {
    const { fake, worker, hook, modelsMissing } = setup();
    expect(hook.result.current.engine).toBe("local");
    await act(() => hook.result.current.run());
    await waitFor(() => expect(hook.result.current.state.phase).toBe("done"));
    const state = hook.result.current.state;
    expect(state.phase === "done" && state.outcome).toEqual({ read: 1, cached: 0, failed: [], compared: true });
    expect(modelsMissing).toHaveBeenCalledWith(["SamLowe/roberta-base-go_emotions-onnx", "onnx-community/Qwen2.5-1.5B-Instruct"]);
    expect(fake.sent.map((s) => s.method)).toEqual(["transcript", "saveReview", "saveReport"]);
    const saved = fake.sent[1]!.args.review as { model: string; answers: { confidence: number }[] };
    expect(saved.model).toBe("qwen2.5-1.5b + go-emotions");
    expect(saved.answers[0]!.confidence).toBe(100);
    // The writer loads once, and the worker goes when the run is over.
    expect(worker.made[0]!.posted.filter((m) => m.type === "loadWriter")).toEqual([{ type: "loadWriter", model: "better" }]);
    expect(worker.made[0]!.terminate).toHaveBeenCalled();
  });

  it("reviews only the call asked for, current or not", async () => {
    const { fake, hook } = setup({ calls: [item("aa11"), item("bb22")] });
    await act(() => hook.result.current.run(true, "bb22"));
    await waitFor(() => expect(hook.result.current.state.phase).toBe("done"));
    expect(fake.sent.filter((s) => s.method === "saveReview").map((s) => s.args.meetingId)).toEqual(["bb22"]);
  });

  it("says what is missing without WebGPU, and starts no worker", async () => {
    const { worker, hook } = setup({ webgpu: false });
    await act(() => hook.result.current.run());
    const state = hook.result.current.state;
    expect(state.phase).toBe("error");
    if (state.phase === "error") {
      expect(state.message).toMatch(/no WebGPU/);
      if (!CLOUD_AI_READY) expect(state.message).not.toMatch(/Cloud AI/);
    }
    expect(worker.made).toHaveLength(0);
  });

  it("starts nothing while the download is not approved, nor once the page goes", async () => {
    const { worker, hook, fake } = setup({ missing: ["onnx-community/Qwen2.5-1.5B-Instruct"] });
    let running: Promise<void> | undefined;
    act(() => {
      running = hook.result.current.run();
    });
    // The download is asked about; leaving the page answers no.
    await waitFor(() => expect(hook.result.current.dialog).toBeTruthy());
    hook.unmount();
    await running;
    expect(worker.made).toHaveLength(0);
    expect(fake.sent).toHaveLength(0);
  });

  it.skipIf(CLOUD_AI_READY)("keeps to the local model while Cloud AI is coming soon, even where Cloud AI was kept", () => {
    setAnalyzeWith("cloud");
    const { hook } = setup();
    expect(hook.result.current.engine).toBe("local");
    act(() => hook.result.current.setEngine("cloud"));
    expect(hook.result.current.engine).toBe("local");
  });

  it("cancels a run: back to idle, the worker stopped", async () => {
    const { worker, hook } = setup();
    let running: Promise<void> | undefined;
    act(() => {
      running = hook.result.current.run();
    });
    await waitFor(() => expect(worker.made).toHaveLength(1));
    act(() => hook.result.current.cancel());
    await running;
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
