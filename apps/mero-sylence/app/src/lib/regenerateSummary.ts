/**
 * "Generate summary" / "Regenerate" on a meeting's summary: write it from the
 * transcript with the model the person picked for Analyze (`analyzeWith.ts`).
 *
 * Local model: the Smart notes writer (run by the insights worker, see
 * `regenerateActions.ts`) reads the transcript with the extension's notes
 * prompt, and the page saves its summary (`setSummary`). Cloud AI: the
 * contract's `analyzeWithAi`, whose summary request saves the summary itself
 * (`MeetingChanged`).
 */
import type { SegmentView } from "../sylenceApi";
import type { Workspace } from "../useWorkspace";
import { analyzeSection } from "./scopedAnalyze";
import { writeNotes, type ChatMessage } from "../../../extension/src/lib/notes";
import { AiError, NO_ANSWER_CODE, NO_ANSWER_YET, aiErrorOf, aiFailureOf, explainAiFailure } from "./analyzeWith";
import type { AiFailure } from "../../../extension/src/lib/cloudAi";

/** Lines a call needs before "Generate summary" is offered for it. */
export const SUMMARY_MIN_LINES = 3;

const lineOf = (s: Pick<SegmentView, "seq" | "speaker" | "name" | "text" | "startMs" | "endMs">) => ({
  seq: s.seq,
  speaker: s.speaker,
  name: s.name,
  text: s.text,
  startMs: s.startMs,
  endMs: s.endMs,
});

/** The summary a model's notes give for the transcript; empty when it wrote none. */
export async function writeSummaryWithModel(
  segments: readonly SegmentView[],
  generate: (messages: ChatMessage[]) => Promise<string>,
  onPart?: (done: number, of: number) => void,
): Promise<string> {
  const notes = await writeNotes(segments.map(lineOf), { generate }, onPart);
  return notes.summary.trim();
}

/** The Cloud AI request that writes the summary (`aiSummary`). */
const isSummaryAction = (method: string) => /^ai_?summary$/i.test(method);

/**
 * Cloud AI: asks the contract (`analyzeWithAi`, the summary only) and waits for the summary
 * request's answer, the meeting's `MeetingChanged`. When the request fails
 * (`ActionFailed`, `AiFailed`) or nothing arrives in `waitMs`, it throws with
 * the reason in words.
 */
export async function summarizeWithCloudAi({
  act,
  subscribe,
  meetingId,
  model,
  waitMs,
}: {
  act: Workspace["act"];
  subscribe: Workspace["subscribe"] | undefined;
  meetingId: string;
  model: string;
  waitMs: number;
}): Promise<void> {
  if (!model) throw new Error("No Cloud AI model is set (VITE_SYLENCE_AI_MODEL).");
  if (!subscribe) throw new Error("This page can't hear the workspace's events, so it can't wait for Cloud AI.");
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = new Promise<{ how: "answered" } | { how: "failed"; failure: AiFailure } | { how: "silent" }>((resolve) => {
    unsubscribe = subscribe((event) => {
      if (event.kind === "MeetingChanged" && event.data.id === meetingId) resolve({ how: "answered" });
      const failed = aiFailureOf(event);
      if (failed && isSummaryAction(failed.method)) resolve({ how: "failed", failure: failed.failure });
    });
  });
  try {
    try {
      // An older contract writes every section; its summary still ends on `MeetingChanged`.
      await analyzeSection(act, { meetingId, model, only: "summary" });
    } catch (e) {
      throw aiErrorOf(e);
    }
    const silent = new Promise<{ how: "silent" }>((resolve) => {
      timer = setTimeout(() => resolve({ how: "silent" }), waitMs);
    });
    const result = await Promise.race([outcome, silent]);
    if (result.how === "answered") return;
    throw result.how === "failed" ? new AiError(explainAiFailure(result.failure), result.failure.code) : new AiError(NO_ANSWER_YET, NO_ANSWER_CODE);
  } finally {
    unsubscribe?.();
    if (timer) clearTimeout(timer);
  }
}
