import { useCallback, useEffect, useRef, useState } from "react";
import type { Brief, Review, SegmentView } from "./generated/client";
import type { Workspace } from "./useWorkspace";
import { AI_MODEL, CLOUD_AI_READY, codeOfError, explainError } from "./lib/analyzeWith";
import { CLOUD_AI_WAIT_MS } from "./useAnalyze";
import { EMOTION_MODEL, type FromInsightsWorker, type ToInsightsWorker } from "./ai/insightsProtocol";
import type { WriterWorker } from "./lib/regenerateActions";
import { LensStopped, callsForRun, runLensWithCloudAi, type LensCall, type LensOutcome } from "./lib/lens";
import { billing, gateCloudAiCalls, type BillingClient } from "./lib/billing";
import { useModelConsent, type MissingModels } from "./useModelConsent";

export type LensState =
  | { phase: "idle" }
  | { phase: "running"; step: string; fraction: number }
  | { phase: "done"; outcome: LensOutcome }
  | { phase: "error"; message: string; code?: string };

const defaultWorker = (): WriterWorker => new Worker(new URL("./ai/insights.worker.ts", import.meta.url), { type: "module" });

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
 * Runs a folder's lens with Cloud AI: the contract asks the model to grade
 * each call; attitude is still worked out here with the emotion model, which
 * asks before it downloads. Grading needs a stronger model than this laptop
 * runs, so there is no local lens.
 */
export function useLens({
  workspace,
  folderId,
  brief,
  calls,
  reviews,
  memberNames,
  createWorker = defaultWorker,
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
  model?: string;
  waitMs?: number;
  modelsMissing?: MissingModels;
  /** Cloud AI calls (`VITE_SYLENCE_BILLING`): each call Cloud AI reviews uses one. `null`: no check. */
  billing?: BillingClient | null;
}) {
  const consent = useModelConsent(modelsMissing);
  const [state, setState] = useState<LensState>({ phase: "idle" });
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
      if (!CLOUD_AI_READY) {
        setState({ phase: "error", message: "Reviewing interviews needs Cloud AI, which is coming soon." });
        return;
      }
      try {
        // Each call Cloud AI reviews uses one of the account's calls (free if it already used one).
        const todo = callsForRun(b, cs, rs, force, only).map((c) => c.item.meeting.id);
        const paid = await gateCloudAiCalls(billingClient, todo);
        if (!live()) return;
        if (!paid.ok) {
          setState({ phase: "error", message: paid.message, code: paid.code });
          return;
        }
        // Attitude is read here: the emotion model, if it may download.
        const tone = await consent.confirm([EMOTION_MODEL.repo]);
        if (!live()) return;
        setState({ phase: "running", step: "Starting", fraction: 0 });
        stopWorker();
        if (tone) worker.current = createWorker();
        const w = worker.current;
        const outcome = await runLensWithCloudAi({
          ...base,
          classify: w ? classifierOn(w) : undefined,
          model,
          subscribe: ws.subscribe,
          waitMs,
        });
        if (!live()) return;
        stopWorker();
        setState({ phase: "done", outcome });
      } catch (e) {
        if (e instanceof LensStopped || !live()) return;
        stopWorker();
        setState({ phase: "error", message: explainError(e), code: codeOfError(e) });
      }
    },
    [billingClient, consent, createWorker, folderId, model, stopWorker, waitMs],
  );

  return { state, run, cancel, dialog: consent.dialog };
}
