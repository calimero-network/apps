import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
  /** Waiting its turn behind `behind`, the collection under review. */
  | { phase: "queued"; behind: string }
  | {
      phase: "running";
      step: string;
      fraction: number;
      /** Steps done of all: one per call, then the comparison. */
      done: number;
      of: number;
      startedAt: number;
      /** When the last step finished. */
      stepAt: number;
      /** How long a call takes, from this run and the ones before; null until there is one. */
      perCallMs: number | null;
    }
  | { phase: "done"; outcome: LensOutcome }
  | { phase: "error"; message: string; code?: string };

/** What a review needs from the collection, taken when it is asked for. */
export interface LensJob {
  /** The collection's name, for the pill and the queue. */
  name: string;
  brief: Brief;
  calls: readonly LensCall[];
  reviews: readonly Review[];
  memberNames: readonly string[];
  force?: boolean;
  only?: string;
}

export interface LensRun {
  state: LensState;
  cancel: () => void;
}

/** The review running now, for the workspace bar. */
export interface ActiveLens {
  folderId: string;
  name: string;
  done: number;
  of: number;
}

interface LensRunsValue {
  states: Readonly<Record<string, LensState>>;
  active: ActiveLens | null;
  start: (folderId: string, job: LensJob) => void;
  cancel: (folderId: string) => void;
}

const LensRunsContext = createContext<LensRunsValue | null>(null);

const defaultWorker = (): WriterWorker =>
  new Worker(new URL("./ai/insights.worker.ts", import.meta.url), {
    type: "module",
  });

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
      worker.postMessage({
        type: "classify",
        id,
        texts,
      } satisfies ToInsightsWorker);
    });
}

/** Every line of a meeting, a page of 500 at a time. */
export async function readWholeTranscript(client: NonNullable<Workspace["client"]>, meetingId: string): Promise<SegmentView[]> {
  const out: SegmentView[] = [];
  let from: number | null = 0;
  for (let guard = 0; from !== null && guard < 100; guard++) {
    const page = await client.transcript({
      meetingId,
      fromSeq: from,
      limit: 500,
    });
    out.push(...page.segments);
    from = page.next;
  }
  return out;
}

// ── how long a call takes ─────────────────────────────────────────────────────

const PER_CALL_KEY = "sylence.lens.perCallMs";

/** The rolling average of how long Cloud AI takes per call, kept from earlier runs. */
export function readPerCallMs(): number | null {
  try {
    const n = Number(localStorage.getItem(PER_CALL_KEY));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Folds one call's time into the rolling average and keeps it; returns the new average. */
export function recordPerCallMs(sampleMs: number): number {
  const sample = Math.min(10 * 60_000, Math.max(1_000, sampleMs));
  const prev = readPerCallMs();
  const next = Math.round(prev === null ? sample : prev * 0.7 + sample * 0.3);
  try {
    localStorage.setItem(PER_CALL_KEY, String(next));
  } catch {
    // Private mode: the estimate lasts this run only.
  }
  return next;
}

/** "About 2 min left · ~25 s per call"; null until a call has been timed. */
export function lensEta(state: Extract<LensState, { phase: "running" }>, now: number): string | null {
  const per = state.perCallMs;
  if (per === null) return null;
  const left = Math.max(0, (state.of - state.done) * per - Math.max(0, now - state.stepAt));
  const leftText = left < 60_000 ? "Less than a minute left" : `About ${Math.round(left / 60_000)} min left`;
  const perText = per < 90_000 ? `~${Math.max(1, Math.round(per / 1_000))} s per call` : `~${Math.round(per / 60_000)} min per call`;
  return `${leftText} · ${perText}`;
}

// ── the runs ──────────────────────────────────────────────────────────────────

const BUSY = Symbol("busy");

/** Runs `fn` holding the cross-tab review lock; `BUSY` when another tab holds it. */
async function withLensLock<T>(fn: () => Promise<T>): Promise<T | typeof BUSY> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks?.request) return fn();
  return locks.request("sylence-lens", { ifAvailable: true }, (lock) => (lock ? fn() : BUSY)) as Promise<T | typeof BUSY>;
}

interface Queued {
  folderId: string;
  job: LensJob;
}

/**
 * Owns every interview review in the workspace: one runs at a time (and one
 * across this browser's tabs), the rest wait their turn in order. A run stops
 * only on Cancel; leaving the collection just hides it. Also owns the emotion
 * worker and the model download dialog.
 */
export function LensRunsProvider({
  workspace,
  children,
  createWorker = defaultWorker,
  model = AI_MODEL,
  waitMs = CLOUD_AI_WAIT_MS,
  modelsMissing,
  billing: billingProp,
}: {
  workspace: Pick<Workspace, "act" | "client"> & Partial<Pick<Workspace, "subscribe">>;
  children: ReactNode;
  createWorker?: () => WriterWorker;
  model?: string;
  waitMs?: number;
  modelsMissing?: MissingModels;
  /** Cloud AI calls (`VITE_SYLENCE_BILLING`): each call Cloud AI reviews uses one. `null`: no check. */
  billing?: BillingClient | null;
}) {
  const consent = useModelConsent(modelsMissing);
  const [defaultBilling] = useState(() => (billingProp === undefined ? billing() : null));
  const billingClient = billingProp === undefined ? defaultBilling : billingProp;
  const [states, setStates] = useState<Record<string, LensState>>({});
  const [active, setActive] = useState<ActiveLens | null>(null);

  const deps = useRef({
    workspace,
    createWorker,
    model,
    waitMs,
    billingClient,
    consent,
  });
  deps.current = {
    workspace,
    createWorker,
    model,
    waitMs,
    billingClient,
    consent,
  };

  const queue = useRef<Queued[]>([]);
  /** The run going now: its folder, name and how to stop it. */
  const current = useRef<{
    folderId: string;
    name: string;
    stop: () => void;
  } | null>(null);
  const worker = useRef<WriterWorker | null>(null);

  const setState = useCallback((folderId: string, state: LensState) => setStates((all) => ({ ...all, [folderId]: state })), []);
  const stopWorker = useCallback(() => {
    worker.current?.terminate();
    worker.current = null;
  }, []);

  const pumpRef = useRef<() => void>(() => undefined);

  const runOne = useCallback(
    async ({ folderId, job }: Queued, live: () => boolean, stopped: Promise<void>) => {
      const { workspace: ws, createWorker: makeWorker, model: m, waitMs: wait, billingClient: bill, consent: ask } = deps.current;
      const client = ws.client;
      if (!client) {
        setState(folderId, {
          phase: "error",
          message: "The workspace isn't open yet. Try again in a moment.",
        });
        return;
      }
      const result = await withLensLock(() =>
        Promise.race([
          stopped,
          (async () => {
            try {
              // Each call Cloud AI reviews uses one of the account's calls (free if it already used one).
              const todo = callsForRun(job.brief, job.calls, job.reviews, job.force, job.only).map((c) => c.item.meeting.id);
              const paid = await gateCloudAiCalls(bill, todo);
              if (!live()) return;
              if (!paid.ok) {
                setState(folderId, {
                  phase: "error",
                  message: paid.message,
                  code: paid.code,
                });
                return;
              }
              // Attitude is read here: the emotion model, if it may download.
              const tone = await ask.confirm([EMOTION_MODEL.repo]);
              if (!live()) return;
              const startedAt = Date.now();
              let stepAt = startedAt;
              let lastDone = 0;
              let perCallMs = readPerCallMs();
              const of = todo.length + 1;
              setState(folderId, {
                phase: "running",
                step: "Starting",
                fraction: 0,
                done: 0,
                of,
                startedAt,
                stepAt,
                perCallMs,
              });
              setActive({ folderId, name: job.name, done: 0, of });
              stopWorker();
              if (tone) worker.current = makeWorker();
              const w = worker.current;
              const outcome = await runLensWithCloudAi({
                folderId,
                brief: job.brief,
                calls: job.calls,
                reviews: job.reviews,
                force: job.force,
                only: job.only,
                memberNames: job.memberNames,
                readTranscript: (meetingId: string) => readWholeTranscript(client, meetingId),
                act: ws.act,
                live,
                classify: w ? classifierOn(w) : undefined,
                model: m,
                subscribe: ws.subscribe,
                waitMs: wait,
                onProgress: (p) => {
                  if (!live()) return;
                  const now = Date.now();
                  // A call (or the comparison) finished: time it for this estimate and the next run's.
                  if (p.done > lastDone && p.done < p.of) {
                    perCallMs = recordPerCallMs((now - stepAt) / (p.done - lastDone));
                    lastDone = p.done;
                    stepAt = now;
                  }
                  setState(folderId, {
                    phase: "running",
                    step: p.step,
                    fraction: p.of ? Math.min(1, p.done / p.of) : 0,
                    done: p.done,
                    of: p.of,
                    startedAt,
                    stepAt,
                    perCallMs,
                  });
                  setActive({
                    folderId,
                    name: job.name,
                    done: p.done,
                    of: p.of,
                  });
                },
              });
              if (!live()) return;
              stopWorker();
              setState(folderId, { phase: "done", outcome });
            } catch (e) {
              if (e instanceof LensStopped || !live()) return;
              stopWorker();
              setState(folderId, {
                phase: "error",
                message: explainError(e),
                code: codeOfError(e),
              });
            }
          })(),
        ]),
      );
      if (result === BUSY && live()) {
        setState(folderId, {
          phase: "error",
          message: "Another tab is reviewing calls. Try again when it's done.",
        });
      }
    },
    [setState, stopWorker],
  );

  const pump = useCallback(() => {
    if (current.current) return;
    const next = queue.current.shift();
    if (!next) {
      setActive(null);
      return;
    }
    let live = true;
    let stop: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => {
      stop = () => {
        live = false;
        resolve();
      };
    });
    const mine = { folderId: next.folderId, name: next.job.name, stop };
    current.current = mine;
    setActive({ folderId: next.folderId, name: next.job.name, done: 0, of: 0 });
    for (const q of queue.current) setState(q.folderId, { phase: "queued", behind: next.job.name });
    void runOne(next, () => live, stopped).finally(() => {
      if (current.current !== mine) return;
      current.current = null;
      pumpRef.current();
    });
  }, [runOne, setState]);
  pumpRef.current = pump;

  const start = useCallback(
    (folderId: string, job: LensJob) => {
      if (!CLOUD_AI_READY) {
        setState(folderId, {
          phase: "error",
          message: "Reviewing interviews needs Cloud AI, which is coming soon.",
        });
        return;
      }
      if (current.current?.folderId === folderId || queue.current.some((q) => q.folderId === folderId)) return;
      queue.current.push({ folderId, job });
      if (current.current) setState(folderId, { phase: "queued", behind: current.current.name });
      else pump();
    },
    [pump, setState],
  );

  const cancel = useCallback(
    (folderId: string) => {
      const at = queue.current.findIndex((q) => q.folderId === folderId);
      if (at >= 0) queue.current.splice(at, 1);
      const run = current.current;
      if (run?.folderId === folderId) {
        run.stop();
        stopWorker();
        current.current = null;
      }
      setState(folderId, { phase: "idle" });
      if (!current.current) pump();
    },
    [pump, setState, stopWorker],
  );

  // The workspace closes: every run and the worker stop with it.
  useEffect(
    () => () => {
      queue.current = [];
      current.current?.stop();
      current.current = null;
      worker.current?.terminate();
      worker.current = null;
    },
    [],
  );

  const value = useMemo<LensRunsValue>(() => ({ states, active, start, cancel }), [states, active, start, cancel]);
  return (
    <LensRunsContext.Provider value={value}>
      {children}
      {consent.dialog}
    </LensRunsContext.Provider>
  );
}

const IDLE: LensState = { phase: "idle" };

export function useLensRuns(): LensRunsValue {
  const ctx = useContext(LensRunsContext);
  if (!ctx) throw new Error("useLensRuns needs a LensRunsProvider above it.");
  return ctx;
}

/** One collection's review: what it is doing and how to stop it. */
export function useLensRun(folderId: string): LensRun {
  const { states, cancel } = useLensRuns();
  const stop = useCallback(() => cancel(folderId), [cancel, folderId]);
  return { state: states[folderId] ?? IDLE, cancel: stop };
}

/** "Reviewing ‘Backend Q1’ · 2/5" in the workspace bar while a review runs; it leads back to the collection. */
export function LensRunPill() {
  const { active } = useLensRuns();
  if (!active) return null;
  const calls = Math.max(0, active.of - 1);
  const at = calls ? ` · ${Math.min(calls, active.done + 1)}/${calls}` : "";
  return (
    <a className="lens-pill" href={`#/f/${encodeURIComponent(active.folderId)}/results`} data-testid="lens-pill" title="Open the collection under review">
      <span className="lens-pill-dot" aria-hidden="true" />
      <span className="lens-pill-text">
        Reviewing ‘{active.name}’{at}
      </span>
    </a>
  );
}
