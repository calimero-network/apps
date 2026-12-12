import { useCallback, useEffect, useRef, useState } from "react";
import type { SegmentView } from "./sylenceApi";
import type { Insights } from "./generated/client";
import type { Workspace } from "./useWorkspace";
import type { TalkStats } from "./lib/stats";
import { buildPeople, llmPrompt, parseLlm, toInput, type AnalyzedLine } from "./lib/insights";
import { EMOTION_MODEL, WRITERS, pickWriter, type FromInsightsWorker, type ToInsightsWorker } from "./ai/insightsProtocol";
import { isModelStored } from "./lib/storedModels";
import { countLocalRun } from "./lib/usage";
import { AI_MODEL, CLOUD_AI_READY, NO_ANSWER_CODE, NO_ANSWER_YET, aiFailureOf, codeOfError, explainAiFailure, explainError, isAiAction, isPersonAction, type AnalyzeWith } from "./lib/analyzeWith";
import { CLOUD_AI_DEADLINE_MS, type AiFailure } from "../../extension/src/lib/cloudAi";
import { analyzeSection } from "./lib/scopedAnalyze";
import { billing as defaultBilling, gateCloudAiRun, meetingShape, type BillingClient } from "./lib/billing";

/** How long a Cloud AI run waits for an answer: until Private Inference can no longer send one. */
export const CLOUD_AI_WAIT_MS = CLOUD_AI_DEADLINE_MS;

export type AnalyzePhase = "idle" | "model" | "classifying" | "writing" | "saving" | "done" | "error";

/**
 * What a run writes: `people`, each person's insights (Analyze); `all`, also the
 * summary and action items (Cloud AI on a workspace whose contract predates `only`).
 */
export type AnalyzeSections = "all" | "people";

export interface Analyze {
  phase: AnalyzePhase;
  /** 0–1 of the current phase. */
  fraction: number;
  /** What went wrong, or a note on how it went. */
  message: string | null;
  /** The failure code behind an error `message` from Cloud AI, if it had one. */
  code: string | null;
  /** What the last run saved (`setInsights`'s answer), so the page can show it before any event. */
  saved: Insights | null;
  /** WebGPU is there: the local profiles can be written by a Smart notes model. */
  canWrite: boolean;
  /** Who the last run asked: models on this laptop or Cloud AI. */
  engine: AnalyzeWith;
  /** What the last run writes: only a run of `all` on Cloud AI writes the summary too. */
  sections: AnalyzeSections;
  /** The emotion model was already in this browser: the "model" phase is loading it from disk, not downloading. */
  modelCached?: boolean;
  /** `only: "people"` (Analyze) asks Cloud AI for the people alone; without it Cloud AI writes every section. */
  run: (opts?: { useLlm?: boolean; engine?: AnalyzeWith; only?: "people" }) => Promise<void>;
  cancel: () => void;
}

/** The insights worker as the page starts it; a test passes its own. */
export type WorkerFactory = () => Pick<Worker, "postMessage" | "terminate" | "addEventListener" | "removeEventListener">;

const defaultWorker: WorkerFactory = () => new Worker(new URL("./ai/insights.worker.ts", import.meta.url), { type: "module" });

class Cancelled extends Error {}

const hasWebGpu = () => typeof navigator !== "undefined" && "gpu" in navigator;

/**
 * Works out the people insights for a meeting and saves them. With Cloud AI
 * (`engine: "cloud"`) the contract asks a model there (`analyzeWithAi`). On
 * this laptop (the default):
 * the emotion model scores every line (downloaded once, ~125 MB), the scores
 * become a tone and emotions per person, their sentences give the key points,
 * and, when asked and WebGPU is there, a Smart notes model rewrites each
 * profile and the key points. The worker starts on the first run and stops on
 * cancel or unmount.
 */
export function useAnalyze({
  workspace,
  meetingId,
  segments,
  labelOf,
  stats,
  createWorker = defaultWorker,
  subscribe,
  model = AI_MODEL,
  waitMs = CLOUD_AI_WAIT_MS,
  billing = defaultBilling(),
}: {
  workspace: Pick<Workspace, "act">;
  meetingId: string;
  segments: readonly SegmentView[];
  labelOf: (s: SegmentView) => string;
  stats: TalkStats;
  createWorker?: WorkerFactory;
  /** The workspace's events: a Cloud AI run ends on the meeting's `InsightsChanged`, or on its requests' `ActionFailed` / `AiFailed`. */
  subscribe?: Workspace["subscribe"];
  /** The model Cloud AI is asked for. */
  model?: string;
  /** How long a Cloud AI run waits for the first answer. */
  waitMs?: number;
  /** Cloud AI credits (`VITE_SYLENCE_BILLING`); `null` when billing is off: no check. */
  billing?: BillingClient | null;
}): Analyze {
  const [phase, setPhase] = useState<AnalyzePhase>("idle");
  const [fraction, setFraction] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [saved, setSaved] = useState<Insights | null>(null);
  const [engine, setEngine] = useState<AnalyzeWith>("local");
  const [sections, setSections] = useState<AnalyzeSections>("people");
  /** The emotion model's weights were already in this browser when the run started: loading, not downloading. */
  const [modelCached, setModelCached] = useState(false);
  /** The worker holds the emotion model loaded: the next run skips loading it. */
  const modelLoaded = useRef(false);
  const worker = useRef<ReturnType<WorkerFactory> | null>(null);
  const runId = useRef(0);
  const reject = useRef<((e: Error) => void) | null>(null);
  // The latest inputs, read when a run starts.
  const latest = useRef({ workspace, meetingId, segments, labelOf, stats });
  latest.current = { workspace, meetingId, segments, labelOf, stats };

  const stop = useCallback(() => {
    worker.current?.terminate();
    worker.current = null;
    modelLoaded.current = false;
    reject.current?.(new Cancelled());
    reject.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  const cancel = useCallback(() => {
    runId.current += 1;
    stop();
    setPhase("idle");
    setFraction(0);
    setMessage(null);
    setCode(null);
  }, [stop]);

  /** One request to the worker, answered by `pick`; progress drives the phase. */
  const ask = useCallback(
    <T,>(message: ToInsightsWorker, pick: (m: FromInsightsWorker) => T | undefined): Promise<T> => {
      worker.current ??= createWorker();
      const w = worker.current;
      return new Promise<T>((resolve, rejectFn) => {
        const onMessage = (event: Event) => {
          const m = (event as MessageEvent<FromInsightsWorker>).data;
          if (m.type === "progress") {
            setPhase(m.step === "model" ? "model" : m.step === "classify" ? "classifying" : "writing");
            setFraction(m.fraction);
            return;
          }
          if (m.type === "error" && (m.id === undefined || ("id" in message && m.id === message.id))) {
            done();
            rejectFn(new Error(m.error));
            return;
          }
          const value = pick(m);
          if (value !== undefined) {
            done();
            resolve(value);
          }
        };
        const done = () => {
          w.removeEventListener("message", onMessage);
          if (reject.current === fail) reject.current = null;
        };
        const fail = (e: Error) => {
          done();
          rejectFn(e);
        };
        reject.current = fail;
        w.addEventListener("message", onMessage);
        w.postMessage(message);
      });
    },
    [createWorker],
  );

  /**
   * Cloud AI: the contract asks the model (`analyzeWithAi`), one request per person and, unless
   * `only` is `people`, one for the summary and action items; each answer is saved as it arrives. The run ends on
   * the meeting's first `InsightsChanged`; or, when every request failed (`ActionFailed`, `AiFailed`),
   * with the node's reason in words; or says it heard nothing after `waitMs`.
   */
  const runWithCloudAi = useCallback(
    async (live: () => boolean, ws: Pick<Workspace, "act">, mid: string, only: "people" | undefined) => {
      if (!model) {
        setPhase("error");
        setMessage("No Cloud AI model is set (VITE_SYLENCE_AI_MODEL).");
        return;
      }
      setPhase("writing");
      setFraction(0);
      if (billing) {
        // For the person only: the server refuses an unpaid run itself.
        const { segments: segs, labelOf: label } = latest.current;
        const check = await gateCloudAiRun(billing, meetingShape(segs, label), mid);
        if (!live()) return;
        if (!check.ok) {
          setPhase("error");
          setMessage(check.message);
          setCode(check.code);
          return;
        }
      }
      let unsubscribe: (() => void) | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const failures: AiFailure[] = [];
        let queued: number | null = null;
        // `people` alone, unless the workspace's contract predates `only` and ran every section.
        let peopleOnly = !!only;
        let settle: (outcome: "answered" | "failed" | "silent") => void = () => undefined;
        const outcome = new Promise<"answered" | "failed" | "silent">((resolve) => {
          settle = resolve;
          unsubscribe = subscribe?.((event) => {
            if (event.kind === "InsightsChanged" && event.data.meetingId === mid) resolve("answered");
            const failed = aiFailureOf(event);
            if (failed && (peopleOnly ? isPersonAction(failed.method) : isAiAction(failed.method))) {
              failures.push(failed.failure);
              if (queued !== null && failures.length >= queued) resolve("failed");
            }
          });
          timer = setTimeout(() => resolve("silent"), waitMs);
        });
        // Cancel stops waiting.
        reject.current = () => settle("silent");
        if (only) {
          const ran = await analyzeSection(ws.act, { meetingId: mid, model, only });
          queued = ran.queued;
          peopleOnly = ran.scoped;
          // An older contract wrote the summary and action items too: say so on their cards.
          if (!ran.scoped && live()) setSections("all");
        } else {
          queued = await ws.act((c) => c.analyzeWithAi({ meetingId: mid, model }));
        }
        if (!live()) return;
        if (failures.length >= queued) settle("failed");
        setMessage(`Cloud AI is reading the meeting (${queued} requests). Each answer is saved as it arrives.`);
        const how = await outcome;
        if (!live()) return;
        if (how === "answered") {
          setPhase("done");
          setFraction(1);
          setMessage(null);
        } else {
          setPhase("error");
          setMessage(failures.length ? explainAiFailure(failures[0]!) : NO_ANSWER_YET);
          setCode(failures.length ? failures[0]!.code : NO_ANSWER_CODE);
        }
      } catch (e) {
        if (!live()) return;
        setPhase("error");
        setMessage(explainError(e));
        setCode(codeOfError(e));
      } finally {
        unsubscribe?.();
        if (timer) clearTimeout(timer);
        if (live()) reject.current = null;
      }
    },
    [model, subscribe, waitMs, billing],
  );

  const run = useCallback(
    async (opts: { useLlm?: boolean; engine?: AnalyzeWith; only?: "people" } = {}) => {
      const id = ++runId.current;
      const live = () => id === runId.current;
      const { workspace: ws, meetingId: mid, segments: segs, labelOf: label, stats: st } = latest.current;
      setMessage(null);
      setFraction(0);
      // While Cloud AI is coming soon, every run is on this laptop.
      const using: AnalyzeWith = CLOUD_AI_READY && opts.engine === "cloud" ? "cloud" : "local";
      setEngine(using);
      // On this laptop a run writes the people only.
      setSections(using === "cloud" && !opts.only ? "all" : "people");
      if (!segs.length || !st.speakers.length) {
        setPhase("error");
        setMessage("There is no transcript to analyze yet.");
        return;
      }
      if (using === "cloud") {
        await runWithCloudAi(live, ws, mid, opts.only);
        return;
      }
      try {
        if (modelLoaded.current) {
          setPhase("classifying");
        } else {
          setModelCached(await isModelStored(EMOTION_MODEL.repo));
          if (!live()) return;
          setPhase("model");
        }
        setFraction(0);
        const texts = segs.map((s) => s.text);
        const scores = await ask({ type: "classify", id, texts }, (m) => (m.type === "scores" && m.id === id ? m.scores : undefined));
        modelLoaded.current = true;
        if (!live()) return;
        const lines: AnalyzedLine[] = segs.map((s, i) => ({
          label: label(s),
          startMs: s.startMs,
          text: s.text,
          words: s.text.split(/\s+/).filter(Boolean).length,
          scores: scores[i] ?? {},
        }));
        const people = buildPeople(lines, st);
        let model: string = EMOTION_MODEL.name;

        if (opts.useLlm && hasWebGpu()) {
          const writerId = pickWriter();
          setPhase("writing");
          setFraction(0);
          try {
            // Loads in the background; a load error answers the first generate.
            worker.current ??= createWorker();
            worker.current.postMessage({ type: "loadWriter", model: writerId } satisfies ToInsightsWorker);
            let wrote = 0;
            for (let i = 0; i < people.length; i++) {
              const p = people[i]!;
              const mine = lines.filter((l) => l.label === p.label);
              const speaker = st.speakers.find((s) => s.label === p.label);
              const text = await ask(
                { type: "generate", id: id * 1000 + i, messages: llmPrompt(p.label, mine, { tone: p.tone as never, share: speaker?.share ?? 0 }) },
                (m) => (m.type === "text" && m.id === id * 1000 + i ? m.text : undefined),
              );
              if (!live()) return;
              const parsed = parseLlm(text, mine);
              if (parsed) {
                p.profile = parsed.profile;
                if (parsed.keyPoints.length) p.keyPoints = parsed.keyPoints;
                wrote += 1;
              }
              setFraction((i + 1) / people.length);
            }
            if (wrote) model = `${EMOTION_MODEL.name} + ${WRITERS[writerId].name}`;
          } catch (e) {
            if (e instanceof Cancelled) throw e;
            if (!live()) return;
            setMessage(`The writing model did not run (${e instanceof Error ? e.message : String(e)}); profiles are from the emotion model and stats.`);
          }
        }

        if (!live()) return;
        setPhase("saving");
        const result = await ws.act((c) => c.setInsights({ meetingId: mid, insights: toInput(people, model) }));
        if (!live()) return;
        setSaved(result);
        countLocalRun("analyze");
        setPhase("done");
        setFraction(1);
      } catch (e) {
        if (e instanceof Cancelled || !live()) return;
        setPhase("error");
        setMessage(e instanceof Error ? e.message : String(e));
      } finally {
        // The models (up to about 1.3 GB with the writer) are not kept between runs; the next run reads them from the browser cache.
        if (live()) {
          worker.current?.terminate();
          worker.current = null;
          reject.current = null;
        }
      }
    },
    [ask, createWorker, runWithCloudAi],
  );

  return { phase, fraction, message, code, saved, canWrite: hasWebGpu(), engine, sections, modelCached, run, cancel };
}
