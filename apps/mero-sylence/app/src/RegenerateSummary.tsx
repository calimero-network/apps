import { useEffect, useRef, useState } from "react";
import type { SegmentView } from "./sylenceApi";
import type { Workspace } from "./useWorkspace";
import { AI_MODEL, aiFailureNotice, codeOfError, CLOUD_AI_READY, getAnalyzeWith, PICK_LOCAL_ON_REGENERATE, setAnalyzeWith, type AnalyzeWith } from "./lib/analyzeWith";
import { CLOUD_AI_WAIT_MS } from "./useAnalyze";
import { billing as defaultBilling, gateCloudAiRun, meetingShape, type BillingClient } from "./lib/billing";
import { EngineChoiceDialog } from "./EngineChoiceDialog";
import { BuyCreditsLink } from "./PlanCredits";
import { WRITERS, pickWriter } from "./ai/insightsProtocol";
import { isModelStored, missingModels } from "./lib/storedModels";
import { countLocalRun } from "./lib/usage";
import { AUTO_SUMMARY_MIN_LINES, markTried, wasTried } from "./lib/autoSummary";
import { writerOn, type WriterWorker } from "./lib/regenerateActions";
import { summarizeWithCloudAi, writeSummaryWithModel } from "./lib/regenerateSummary";
import { Callout, Icon, RefreshIcon } from "./ui";
import { useModelConsent, type MissingModels } from "./useModelConsent";

const defaultWorker = (): WriterWorker => new Worker(new URL("./ai/insights.worker.ts", import.meta.url), { type: "module" });
const hasWebGpu = () => typeof navigator !== "undefined" && "gpu" in navigator;

const ENGINE_NAME: Record<AnalyzeWith, string> = { local: "the Smart notes model", cloud: "Cloud AI" };

type State =
  | { phase: "idle" }
  | { phase: "confirm" }
  | { phase: "preparing" }
  | { phase: "running"; step: string; fraction: number | null }
  | { phase: "done"; note: string }
  | { phase: "error"; message: string; code?: string };

/**
 * "Generate summary" (no summary yet) or "Regenerate" (one exists) in the
 * summary's header: opens a dialog to pick the model (on this laptop or
 * Cloud AI, the last one picked first), which also warns before a summary
 * people may have edited is replaced, then writes it from the transcript.
 *
 * With `auto`, an ended call with no summary gets one by itself once, when the
 * summary's remembered model is this laptop's, the notes model is downloaded
 * already and WebGPU is here: no download and no prompt. Otherwise the button
 * waits for the person. Cloud AI's automatic summary is `useAutoSummary`'s.
 */
export function RegenerateSummary({
  workspace,
  meetingId,
  summary,
  segments,
  canSave,
  busy = false,
  writing = false,
  createWorker = defaultWorker,
  webgpu = hasWebGpu,
  model = AI_MODEL,
  waitMs = CLOUD_AI_WAIT_MS,
  modelsMissing,
  billing = defaultBilling(),
  auto = false,
}: {
  workspace: Pick<Workspace, "act"> & Partial<Pick<Workspace, "subscribe">>;
  meetingId: string;
  summary: string;
  segments: readonly SegmentView[];
  /** The signed-in account may save a summary itself (`setSummary`: the recorder); Cloud AI saves its own. */
  canSave: boolean;
  /** Something else is writing the summary already (Analyze, the automatic summary). */
  busy?: boolean;
  /** That is Cloud AI writing this summary now: say so in the button's place. */
  writing?: boolean;
  createWorker?: () => WriterWorker;
  webgpu?: () => boolean;
  model?: string;
  waitMs?: number;
  /** Which models still need downloading (lib/storedModels.ts); a test passes its own. */
  modelsMissing?: MissingModels;
  /** Cloud AI credits (`VITE_SYLENCE_BILLING`); `null` when billing is off: no check. */
  billing?: BillingClient | null;
  /** The call has ended with its whole transcript: write a missing summary on this laptop by itself (see above). */
  auto?: boolean;
}) {
  const consent = useModelConsent(modelsMissing);
  const [state, setState] = useState<State>({ phase: "idle" });
  const [engine, setEngine] = useState<AnalyzeWith>(() => getAnalyzeWith("summary"));
  const worker = useRef<WriterWorker | null>(null);
  const runId = useRef(0);
  useEffect(
    () => () => {
      runId.current += 1;
      worker.current?.terminate();
    },
    [],
  );
  const has = !!summary.trim();
  // The summary as it is now, for a run that started before someone wrote one.
  const current = useRef(summary);
  current.current = summary;
  const missing = modelsMissing ?? missingModels;

  const stopWorker = () => {
    worker.current?.terminate();
    worker.current = null;
  };

  const cancel = () => {
    runId.current += 1;
    stopWorker();
    setState({ phase: "idle" });
  };

  const start = async (using: AnalyzeWith, byItself = false) => {
    const id = ++runId.current;
    const live = () => id === runId.current;
    setEngine(using);
    if (!byItself) setAnalyzeWith(using, "summary");
    setState({ phase: "preparing" });
    try {
      if (using === "cloud" && CLOUD_AI_READY) {
        if (billing) {
          // For the person only: the server refuses an unpaid run itself.
          const check = await gateCloudAiRun(billing, meetingShape(segments), meetingId);
          if (!live()) return;
          if (!check.ok) {
            setState({ phase: "error", message: check.message, code: check.code });
            return;
          }
        }
        setState({ phase: "running", step: "Cloud AI is writing the summary", fraction: null });
        await summarizeWithCloudAi({ act: workspace.act, subscribe: workspace.subscribe, meetingId, model, waitMs });
        if (!live()) return;
        setState({ phase: "done", note: "Summary written with Cloud AI." });
        return;
      }
      if (!canSave) {
        setState({
          phase: "error",
          message: "Only the person who recorded the call can save a summary written on this laptop. Pick Cloud AI instead.",
        });
        return;
      }
      if (!webgpu()) {
        setState({
          phase: "error",
          message: "This browser has no WebGPU for the notes model, so it can't write a summary here. Pick Cloud AI instead.",
        });
        return;
      }
      const writer = pickWriter((navigator as { deviceMemory?: number }).deviceMemory);
      // The notes model downloads only once approved; Cancel leaves the summary as it is.
      // By itself it never asks: a model that isn't here leaves it to the button.
      const approved = byItself
        ? (await missing([WRITERS[writer].repo]).catch(() => [WRITERS[writer].repo])).length === 0
        : await consent.confirm([WRITERS[writer].repo]);
      if (!live()) return;
      if (!approved) {
        setState({ phase: "idle" });
        return;
      }
      const cached = await isModelStored(WRITERS[writer].repo).catch(() => false);
      if (!live()) return;
      const loading = cached ? "Loading the notes model" : `Downloading the notes model (${WRITERS[writer].sizeMb} MB, once)`;
      setState({ phase: "running", step: loading, fraction: 0 });
      stopWorker();
      worker.current = createWorker();
      const generate = writerOn(worker.current, writer, (f) => live() && setState({ phase: "running", step: loading, fraction: f }));
      const text = await writeSummaryWithModel(segments, generate, (done, of) => {
        if (live()) setState({ phase: "running", step: "Reading the transcript", fraction: done / of });
      });
      stopWorker();
      if (!live()) return;
      if (!text) {
        setState({ phase: "error", message: "The notes model didn't write a summary for this transcript. Try again, or write one yourself." });
        return;
      }
      // Written by itself while someone wrote one: theirs stays.
      if (byItself && current.current.trim()) {
        setState({ phase: "idle" });
        return;
      }
      setState({ phase: "running", step: "Saving the summary", fraction: null });
      await workspace.act((c) => c.setSummary({ meetingId, summary: text }));
      countLocalRun("summary");
      if (!live()) return;
      setState({ phase: "done", note: `Summary written with ${ENGINE_NAME.local}.` });
    } catch (e) {
      if (!live()) return;
      stopWorker();
      setState({ phase: "error", message: e instanceof Error ? e.message : String(e), code: codeOfError(e) });
    }
  };

  // After the call, once: on this laptop, only with the notes model here already.
  const autoLocal =
    auto && !has && canSave && !busy && !writing && segments.length >= AUTO_SUMMARY_MIN_LINES && state.phase === "idle" && getAnalyzeWith("summary") === "local";
  useEffect(() => {
    if (!autoLocal || wasTried(meetingId) || !webgpu()) return;
    let cancelled = false;
    const repo = WRITERS[pickWriter((navigator as { deviceMemory?: number }).deviceMemory)].repo;
    void missing([repo])
      .catch(() => [repo])
      .then((need) => {
        if (cancelled || need.length || wasTried(meetingId)) return;
        markTried(meetingId);
        void start("local", true);
      });
    return () => {
      cancelled = true;
    };
    // `start` is this render's; the run checks the summary again before it saves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLocal, meetingId]);

  if (writing && state.phase !== "running" && state.phase !== "confirm" && state.phase !== "preparing") {
    return (
      <span className="regen-step dim" role="status" aria-live="polite" data-testid="summary-writing">
        <span className="btn-spinner" aria-hidden="true" /> Cloud AI is writing the summary…
      </span>
    );
  }

  if (state.phase !== "running") {
    const notice = state.phase === "error" ? aiFailureNotice(state.code, PICK_LOCAL_ON_REGENERATE) : null;
    const picked = getAnalyzeWith("summary");
    const writer = WRITERS[pickWriter((navigator as { deviceMemory?: number }).deviceMemory)];
    return (
      <>
        <button
          type="button"
          className="btn small ghost summary-regenerate"
          onClick={() => {
            setEngine(picked);
            setState({ phase: "confirm" });
          }}
          disabled={busy || !segments.length || state.phase === "preparing"}
          aria-haspopup="dialog"
          title={has ? "Write the summary again from the transcript" : `Write the summary from the transcript with ${ENGINE_NAME[picked]}`}
          data-testid="regenerate-summary"
        >
          {has ? <RefreshIcon /> : <Icon name="sparkle" size={14} />} {has ? "Regenerate" : "Generate summary"}
        </button>
        {state.phase === "done" && (
          <p className="regen-note dim" role="status">
            <Icon name="check" size={14} /> {state.note}
          </p>
        )}
        {state.phase === "error" &&
          (notice ? (
            <div className="regen-callout">
              <Callout
                title={notice.title}
                hint={
                  <>
                    {notice.hint} {notice.buyCredits && <BuyCreditsLink />}
                  </>
                }
                role="alert"
              >
                {state.message}
              </Callout>
            </div>
          ) : (
            <p className="regen-note err" role="alert">
              {state.message}
            </p>
          ))}
        {state.phase === "confirm" && (
          <EngineChoiceDialog
            title={has ? "Replace the current summary?" : "Write a summary?"}
            warning={has ? "A new summary is written from the transcript. Any changes made to the current one by hand are lost." : undefined}
            confirmLabel="Write summary"
            value={engine}
            onChange={setEngine}
            onCancel={() => setState({ phase: "idle" })}
            onConfirm={() => void start(engine)}
            cloudNote="The transcript is sent to Cloud AI. It also writes the people notes again and adds action items it finds."
            localModel={writer}
            modelsMissing={modelsMissing}
            billing={billing}
            cloudCost={billing?.estimate(meetingShape(segments)) ?? 1}
            testId="regenerate-summary-confirm"
          />
        )}
        {consent.dialog}
      </>
    );
  }

  // running
  const pct = state.fraction === null ? null : Math.round(state.fraction * 100);
  return (
    <div className="regen-panel" role="status" aria-live="polite" data-testid="regenerate-summary-running">
      <div className="regen-progress-row">
        <span className="regen-step">
          <span className="btn-spinner" aria-hidden="true" /> {state.step}
          {pct !== null ? ` · ${pct}%` : "…"}
        </span>
        {engine === "local" && pct !== null && (
          <button type="button" className="btn small ghost" onClick={cancel}>
            Cancel
          </button>
        )}
      </div>
      <div
        className={`analyze-bar${pct === null ? " indeterminate" : ""}`}
        role="progressbar"
        aria-label={state.step}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
      >
        <span style={{ width: `${pct ?? 35}%` }} />
      </div>
    </div>
  );
}
