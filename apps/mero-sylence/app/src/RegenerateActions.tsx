import { useEffect, useRef, useState } from "react";
import type { ActionView, SegmentView } from "./sylenceApi";
import type { Workspace } from "./useWorkspace";
import { AI_MODEL, aiFailureNotice, codeOfError, CLOUD_AI_READY, getAnalyzeWith, PICK_LOCAL_ON_REGENERATE, setAnalyzeWith, type AnalyzeWith } from "./lib/analyzeWith";
import { CLOUD_AI_WAIT_MS } from "./useAnalyze";
import { billing as defaultBilling, gateCloudAiRun, meetingShape, type BillingClient } from "./lib/billing";
import { BuyCreditsLink } from "./PlanCredits";
import { CloudAiCalls, useCloudAiCalls } from "./CloudAiCalls";
import { WRITERS, pickWriter } from "./ai/insightsProtocol";
import { isModelStored } from "./lib/storedModels";
import {
  findActionsByPhrase,
  planRegenerate,
  regenerateWithCloudAi,
  replaceActions,
  writeActionsWithModel,
  writerOn,
  type WriterWorker,
} from "./lib/regenerateActions";
import { Callout, Icon, RefreshIcon } from "./ui";
import { useModelConsent, type MissingModels } from "./useModelConsent";

const defaultWorker = (): WriterWorker => new Worker(new URL("./ai/insights.worker.ts", import.meta.url), { type: "module" });
const hasWebGpu = () => typeof navigator !== "undefined" && "gpu" in navigator;

type State =
  | { phase: "idle" }
  | { phase: "confirm" }
  | { phase: "running"; step: string; fraction: number | null }
  | { phase: "done"; note: string }
  | { phase: "error"; message: string; code?: string };

/**
 * The "Regenerate" control in the action items' header: asks first, then
 * writes the action items again from the transcript with the model picked for
 * Analyze (Local model or Cloud AI), keeping the ones people worked on.
 */
export function RegenerateActions({
  workspace,
  meetingId,
  actions,
  segments,
  writers,
  createWorker = defaultWorker,
  webgpu = hasWebGpu,
  model = AI_MODEL,
  waitMs = CLOUD_AI_WAIT_MS,
  modelsMissing,
  billing = defaultBilling(),
}: {
  workspace: Pick<Workspace, "act"> & Partial<Pick<Workspace, "subscribe">>;
  meetingId: string;
  actions: readonly ActionView[];
  segments: readonly SegmentView[];
  /** The accounts generated items are added as: the recorder and the signed-in account. */
  writers: readonly string[];
  createWorker?: () => WriterWorker;
  webgpu?: () => boolean;
  model?: string;
  waitMs?: number;
  /** Which models still need downloading (lib/storedModels.ts); a test passes its own. */
  modelsMissing?: MissingModels;
  /** Cloud AI credits (`VITE_SYLENCE_BILLING`); `null` when billing is off: no check. */
  billing?: BillingClient | null;
}) {
  const consent = useModelConsent(modelsMissing);
  const [state, setState] = useState<State>({ phase: "idle" });
  const [engine, setEngine] = useState<AnalyzeWith>(getAnalyzeWith);
  // The workspace's Cloud AI calls, read while Cloud AI is picked here.
  const calls = useCloudAiCalls(billing, meetingId, state.phase === "confirm" && engine === "cloud" && CLOUD_AI_READY);
  const locked = engine === "cloud" && calls.kind === "out";
  const worker = useRef<WriterWorker | null>(null);
  const runId = useRef(0);
  useEffect(
    () => () => {
      runId.current += 1;
      worker.current?.terminate();
    },
    [],
  );
  const plan = planRegenerate(actions, writers);

  const choose = (next: AnalyzeWith) => {
    setEngine(next);
    setAnalyzeWith(next);
  };

  const stopWorker = () => {
    worker.current?.terminate();
    worker.current = null;
  };

  const cancel = () => {
    runId.current += 1;
    stopWorker();
    setState({ phase: "idle" });
  };

  const start = async () => {
    const id = ++runId.current;
    const live = () => id === runId.current;
    const { keep, replace } = plan;
    const kept = keep.map((a) => a.text);
    try {
      if (engine === "cloud" && CLOUD_AI_READY) {
        if (billing) {
          // For the person only: the server refuses an unpaid run itself.
          const check = await gateCloudAiRun(billing, meetingShape(segments), meetingId);
          if (!live()) return;
          if (!check.ok) {
            setState({ phase: "error", message: check.message, code: check.code });
            return;
          }
        }
        setState({ phase: "running", step: "Cloud AI is writing the action items", fraction: null });
        await regenerateWithCloudAi({ act: workspace.act, subscribe: workspace.subscribe, meetingId, model, remove: replace, waitMs });
        if (!live()) return;
        setState({ phase: "done", note: "Cloud AI wrote them again. New items appear as they're saved." });
        return;
      }
      let add;
      let how = "the Smart notes model";
      if (webgpu()) {
        const writer = pickWriter((navigator as { deviceMemory?: number }).deviceMemory);
        // The notes model downloads only once approved; Cancel leaves the action items as they are.
        const approved = await consent.confirm([WRITERS[writer].repo]);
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
        add = await writeActionsWithModel(segments, generate, kept, (done, of) => {
          if (live()) setState({ phase: "running", step: "Reading the transcript", fraction: done / of });
        });
        stopWorker();
      } else {
        // No WebGPU, no notes model: phrase matching still finds what people said they'd do.
        how = "phrase matching (this browser has no WebGPU for the notes model)";
        add = findActionsByPhrase(segments, kept);
      }
      if (!live()) return;
      setState({ phase: "running", step: "Saving the action items", fraction: null });
      const added = await replaceActions(workspace.act, meetingId, replace, add);
      if (!live()) return;
      setState({
        phase: "done",
        note: added ? `Wrote ${added} with ${how}.` : `No new action items found with ${how}.`,
      });
    } catch (e) {
      if (!live()) return;
      stopWorker();
      setState({ phase: "error", message: e instanceof Error ? e.message : String(e), code: codeOfError(e) });
    }
  };

  if (state.phase === "idle" || state.phase === "done" || state.phase === "error") {
    const notice = state.phase === "error" ? aiFailureNotice(state.code, PICK_LOCAL_ON_REGENERATE) : null;
    return (
      <>
        <button
          type="button"
          className="btn small ghost actions-regenerate"
          onClick={() => setState({ phase: "confirm" })}
          disabled={!segments.length}
          title="Write the action items again from the transcript"
          data-testid="regenerate-actions"
        >
          <RefreshIcon /> Regenerate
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
        {consent.dialog}
      </>
    );
  }

  if (state.phase === "running") {
    const pct = state.fraction === null ? null : Math.round(state.fraction * 100);
    return (
      <div className="regen-panel" role="status" aria-live="polite" data-testid="regenerate-running">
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

  // confirm
  const { keep, replace } = plan;
  return (
    <div className="regen-panel" role="group" aria-label="Regenerate action items" data-testid="regenerate-confirm">
      <p className="regen-title">Write the action items again?</p>
      <p className="dim regen-text">
        {replace.length
          ? `${replace.length} open ${replace.length === 1 ? "item" : "items"} written earlier will be replaced.`
          : "Nothing written earlier to replace; new items are added."}{" "}
        {keep.length
          ? `${keep.length} ${keep.length === 1 ? "item" : "items"} people ticked off, edited or added stay.`
          : ""}
      </p>
      <div className="segmented regen-engine" role="radiogroup" aria-label="Model">
        {(["local", "cloud"] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={engine === v}
            className={engine === v ? "active" : ""}
            disabled={v === "cloud" && !CLOUD_AI_READY}
            title={v === "cloud" && !CLOUD_AI_READY ? "Cloud AI is coming soon" : undefined}
            onClick={() => choose(v)}
          >
            <Icon name={v === "local" ? "monitor" : "sparkle"} size={12} /> {v === "local" ? "Local model" : "Cloud AI"}
            {v === "cloud" && !CLOUD_AI_READY && <span className="soon-tag">Coming soon</span>}
          </button>
        ))}
      </div>
      {engine === "cloud" && (
        <p className="dim small regen-text">The transcript is sent to Cloud AI. It also writes the summary and people notes again.</p>
      )}
      {engine === "cloud" && CLOUD_AI_READY && <CloudAiCalls state={calls} pickLocal="pick Local model above" />}
      <div className="regen-actions">
        <button type="button" className="btn small ghost" onClick={() => setState({ phase: "idle" })}>
          Cancel
        </button>
        <button type="button" className="btn small primary" onClick={() => void start()} disabled={locked}>
          <RefreshIcon /> Replace action items
        </button>
      </div>
      {consent.dialog}
    </div>
  );
}
