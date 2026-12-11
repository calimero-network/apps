import { useCallback, useEffect, useRef, useState } from "react";
import type { Brief, Review, SegmentView } from "./generated/client";
import type { Workspace } from "./useWorkspace";
import { AI_MODEL, CLOUD_AI_READY, codeOfError, explainError, getAnalyzeWith, setAnalyzeWith, type AnalyzeWith } from "./lib/analyzeWith";
import { CLOUD_AI_WAIT_MS } from "./useAnalyze";
import { EMOTION_MODEL, WRITERS, type FromInsightsWorker, type ToInsightsWorker } from "./ai/insightsProtocol";
import { writerOn, type WriterWorker } from "./lib/regenerateActions";
import { LOCAL_ANSWER_TOKENS, LensStopped, callsForRun, runLensLocally, runLensWithCloudAi, type LensCall, type LensOutcome } from "./lib/lens";
import { billing, gateCloudAiCalls, type BillingClient } from "./lib/billing";
import { useModelConsent, type MissingModels } from "./useModelConsent";

/** The writer the lens grades with on this laptop: Qwen2.5-1.5B. The 0.5B one is too weak to grade answers. */
export const LENS_WRITER = "better" as const;

export type LensState =
  | { phase: "idle" }
  | { phase: "running"; step: string; fraction: number }
  | { phase: "done"; outcome: LensOutcome }
  | { phase: "error"; message: string; code?: string };

const defaultWorker = (): WriterWorker => new Worker(new URL("./ai/insights.worker.ts", import.meta.url), { type: "module" });
const hasWebGpu = () => typeof navigator !== "undefined" && "gpu" in navigator;

/** The emotion model's per-line scores through the insights worker. */
export function classifierOn(worker: WriterWorker) {
  let next = 1_000_000;
  return (texts: string[]) =>
    new Promise<Record<string, number>[]>((resolve, reject) => {
      const id = next++;
      const onMessage = (event: Event) => {
        const m = (event as MessageEvent<FromInsightsWorker>).data;
        if (m.type === "scores" && m.id === id) done(() => resolve(m.scores));
        else if (m.type === "error" && (m.id === undefined || m.id === id)) done(() => reject(new Error(m.error)));
      };
      const done = (fn: () => void) => {
        worker.removeEventListener("message", onMessage);
        fn();
      };
      worker.addEventListener("message", onMessage);
      worker.postMessage({ type: "classify", id, texts } satisfies ToInsightsWorker);
    });
}

/** Every line of a meeting, a page of 500 at a time. */
export async function readWholeTranscript(client: NonNullable<Workspace["client"]>, meetingId: string): Promise<SegmentView[]> {
  const out: SegmentView[] = [];
  let from: number | null = 0;
  for (let guard = 0; from !== null && guard < 100; guard++) {
    const page = await client.transcript({ meetingId, fromSeq: from, limit: 500 });
    out.push(...page.segments);
    from = page.next;
  }
  return out;
}

/**
 * Runs a folder's lens with the model picked for Analyze: on this laptop (the
 * emotion model for attitude, Qwen2.5-1.5B on WebGPU for the answers) or with
 * Cloud AI (the contract asks it; attitude is still worked out here). Asks
 * before any model download.
 */
export function useLens({
  workspace,
  folderId,
  brief,
  calls,
  reviews,
  memberNames,
  createWorker = defaultWorker,
  webgpu = hasWebGpu,
  model = AI_MODEL,
  waitMs = CLOUD_AI_WAIT_MS,
  modelsMissing,
  billing: billingClient = billing(),
}: {
  workspace: Pick<Workspace, "act" | "client"> & Partial<Pick<Workspace, "subscribe">>;
  folderId: string;
  brief: Brief;
  calls: readonly LensCall[];
  reviews: readonly Review[];
  memberNames: readonly string[];
  createWorker?: () => WriterWorker;
  webgpu?: () => boolean;
  model?: string;
  waitMs?: number;
  modelsMissing?: MissingModels;
  /** Cloud AI calls (`VITE_SYLENCE_BILLING`): each call Cloud AI reviews uses one. `null`: no check. */
  billing?: BillingClient | null;
}) {
  const consent = useModelConsent(modelsMissing);
  const [state, setState] = useState<LensState>({ phase: "idle" });
  const [engine, setEngineState] = useState<AnalyzeWith>(getAnalyzeWith);
  const worker = useRef<WriterWorker | null>(null);
  const runId = useRef(0);
  const latest = useRef({ workspace, brief, calls, reviews, memberNames });
  latest.current = { workspace, brief, calls, reviews, memberNames };

  const stopWorker = useCallback(() => {
    worker.current?.terminate();
    worker.current = null;
  }, []);
  useEffect(
    () => () => {
      runId.current += 1;
      stopWorker();
    },
    [stopWorker],
  );

  const setEngine = useCallback((next: AnalyzeWith) => {
    if (next === "cloud" && !CLOUD_AI_READY) return;
    setEngineState(next);
    setAnalyzeWith(next);
  }, []);

  const cancel = useCallback(() => {
    runId.current += 1;
    stopWorker();
    setState({ phase: "idle" });
  }, [stopWorker]);

  const run = useCallback(
    async (force = false, only?: string) => {
      const id = ++runId.current;
      const live = () => id === runId.current;
      const { workspace: ws, brief: b, calls: cs, reviews: rs, memberNames: names } = latest.current;
      const client = ws.client;
      if (!client) return;
      const onProgress = (p: { done: number; of: number; step: string }) => {
        if (live()) setState({ phase: "running", step: p.step, fraction: p.of ? Math.min(1, p.done / p.of) : 0 });
      };
      const base = {
        folderId,
        brief: b,
        calls: cs,
        reviews: rs,
        force,
        only,
        memberNames: names,
        readTranscript: (meetingId: string) => readWholeTranscript(client, meetingId),
        act: ws.act,
        onProgress,
        live,
      };
      try {
        let outcome: LensOutcome;
        if (engine === "cloud" && CLOUD_AI_READY) {
          // Each review uses one of the workspace's calls (free again with the same brief), and the comparison one more.
          const todo = callsForRun(b, cs, rs, force, only).map((c) => c.item.meeting.id);
          const paid = await gateCloudAiCalls(billingClient, folderId, todo);
          if (!live()) return;
          if (!paid.ok) {
            setState({ phase: "error", message: paid.message, code: paid.code });
            return;
          }
          // Attitude is read here either way: the emotion model only, if it may download.
          const tone = await consent.confirm([EMOTION_MODEL.repo]);
          if (!live()) return;
          setState({ phase: "running", step: "Starting", fraction: 0 });
          stopWorker();
          if (tone) worker.current = createWorker();
          const w = worker.current;
          outcome = await runLensWithCloudAi({
            ...base,
            classify: w ? classifierOn(w) : undefined,
            model,
            subscribe: ws.subscribe,
            waitMs,
          });
        } else {
          if (!webgpu()) {
            setState({
              phase: "error",
              message: CLOUD_AI_READY
                ? "This browser has no WebGPU, which the local model needs to grade answers. Pick Cloud AI, or open Sylence in Chrome or Edge."
                : "This browser has no WebGPU, which the local model needs to grade answers. Open Sylence in Chrome or Edge.",
            });
            return;
          }
          const ok = await consent.confirm([EMOTION_MODEL.repo, WRITERS[LENS_WRITER].repo]);
          if (!live()) return;
          if (!ok) {
            setState({ phase: "idle" });
            return;
          }
          setState({ phase: "running", step: "Loading the models", fraction: 0 });
          stopWorker();
          worker.current = createWorker();
          const w = worker.current;
          const generate = writerOn(
            w,
            LENS_WRITER,
            (f) => live() && setState({ phase: "running", step: `Loading the grading model · ${Math.round(f * 100)}%`, fraction: 0 }),
            LOCAL_ANSWER_TOKENS,
          );
          outcome = await runLensLocally({ ...base, classify: classifierOn(w), generate, model: `${WRITERS[LENS_WRITER].name} + ${EMOTION_MODEL.name}` });
        }
        if (!live()) return;
        stopWorker();
        setState({ phase: "done", outcome });
      } catch (e) {
        if (e instanceof LensStopped || !live()) return;
        stopWorker();
        setState({ phase: "error", message: explainError(e), code: codeOfError(e) });
      }
    },
    [billingClient, consent, createWorker, engine, folderId, model, stopWorker, waitMs, webgpu],
  );

  return { state, engine, setEngine, run, cancel, dialog: consent.dialog };
}
