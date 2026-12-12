/**
 * "Regenerate" on a meeting's action items: write them again from the
 * transcript, with the model the person picked for Analyze (`analyzeWith.ts`).
 *
 * - Items people worked on stay: ticked off, edited or reassigned since they
 *   were added (`updatedAt` moved), or added by a teammate other than the
 *   accounts that write generated items (the recorder, whose extension writes
 *   them, and whoever regenerates).
 * - The rest (open, untouched, from those accounts) are the generated ones:
 *   they are replaced by the new ones, each once, never repeating a kept one.
 *
 * Local model: the Smart notes writer (Qwen2.5 on WebGPU, run by the insights
 * worker) reads the transcript with the extension's notes prompt
 * (`extension/src/lib/notes.ts`); without WebGPU, phrase matching
 * (`findActions`) does. Cloud AI: the contract's `analyzeWithAi` for the action
 * items alone, which adds the ones it finds that the meeting doesn't have and
 * leaves the summary as it is.
 */
import type { ActionView, SegmentView } from "../sylenceApi";
import type { Workspace } from "../useWorkspace";
import { analyzeSection } from "./scopedAnalyze";
import { actionsToAdd, writeNotes, type ChatMessage } from "../../../extension/src/lib/notes";
import { findActions } from "../../../extension/src/lib/actionItems";
import type { FromInsightsWorker, ToInsightsWorker, WriterId } from "../ai/insightsProtocol";
import { AiError, NO_ANSWER_CODE, NO_ANSWER_YET, aiErrorOf, aiFailureOf, explainAiFailure } from "./analyzeWith";
import type { AiFailure } from "../../../extension/src/lib/cloudAi";

/** An action item to add: its words, who does it, and the line it came from (if known). */
export interface NewAction {
  text: string;
  assignee: string;
  sourceSeq: number | null;
}

/** What a regenerate keeps and what it replaces. */
export interface RegeneratePlan {
  keep: ActionView[];
  replace: ActionView[];
}

/**
 * Splits a meeting's action items: `replace` holds the generated ones (open,
 * never changed since they were added, added by one of `writers`); everything
 * else is kept.
 */
export function planRegenerate(actions: readonly ActionView[], writers: readonly string[]): RegeneratePlan {
  const keep: ActionView[] = [];
  const replace: ActionView[] = [];
  const by = new Set(writers.filter(Boolean));
  for (const a of actions) {
    const generated = !a.done && a.updatedAt === a.createdAt && by.has(a.createdBy);
    (generated ? replace : keep).push(a);
  }
  return { keep, replace };
}

const lineOf = (s: Pick<SegmentView, "seq" | "speaker" | "name" | "text" | "startMs" | "endMs">) => ({
  seq: s.seq,
  speaker: s.speaker,
  name: s.name,
  text: s.text,
  startMs: s.startMs,
  endMs: s.endMs,
});

/** The new items a model's notes give: each once, not repeating `kept`, at most the extension's cap. */
export async function writeActionsWithModel(
  segments: readonly SegmentView[],
  generate: (messages: ChatMessage[]) => Promise<string>,
  kept: readonly string[],
  onPart?: (done: number, of: number) => void,
): Promise<NewAction[]> {
  const notes = await writeNotes(segments.map(lineOf), { generate }, onPart);
  return actionsToAdd(notes.actions, kept).map((a) => ({ ...a, sourceSeq: null }));
}

/** The new items phrase matching finds ("I'll…", "can you…"), not repeating `kept`. */
export function findActionsByPhrase(segments: readonly SegmentView[], kept: readonly string[]): NewAction[] {
  return findActions(segments.map(lineOf), [...kept]).map((a) => ({ text: a.text, assignee: a.assignee, sourceSeq: a.sourceSeq }));
}

/** Removes `remove`, then adds `add`. Answers how many were added. */
export async function replaceActions(
  act: Workspace["act"],
  meetingId: string,
  remove: readonly ActionView[],
  add: readonly NewAction[],
): Promise<number> {
  for (const a of remove) await act((c) => c.removeAction({ actionId: a.id }));
  for (const a of add) await act((c) => c.addAction({ meetingId, text: a.text, assignee: a.assignee, sourceSeq: a.sourceSeq }));
  return add.length;
}

/** The insights worker, as far as writing goes. */
export type WriterWorker = Pick<Worker, "postMessage" | "terminate" | "addEventListener" | "removeEventListener">;

/**
 * A `generate` over the insights worker's Smart notes writer: loads `model`
 * once, then answers each prompt. `onLoad(fraction)` follows the download/load.
 */
export function writerOn(worker: WriterWorker, model: WriterId, onLoad?: (fraction: number) => void, maxNewTokens?: number) {
  let next = 1;
  const generate = (messages: ChatMessage[]) =>
    new Promise<string>((resolve, reject) => {
      const id = next++;
      const onMessage = (event: Event) => {
        const m = (event as MessageEvent<FromInsightsWorker>).data;
        if (m.type === "progress" && m.step === "writer") onLoad?.(m.fraction);
        else if (m.type === "text" && m.id === id) done(() => resolve(m.text));
        else if (m.type === "error" && (m.id === undefined || m.id === id)) done(() => reject(new Error(m.error)));
      };
      const done = (fn: () => void) => {
        worker.removeEventListener("message", onMessage);
        fn();
      };
      worker.addEventListener("message", onMessage);
      // The first prompt loads the writer; the worker keeps it for the rest.
      if (id === 1) worker.postMessage({ type: "loadWriter", model } satisfies ToInsightsWorker);
      worker.postMessage({ type: "generate", id, messages, ...(maxNewTokens ? { maxNewTokens } : {}) } satisfies ToInsightsWorker);
    });
  return generate;
}

/** The Cloud AI request that finds the action items (`aiSummary`). */
const isSummaryAction = (method: string) => /^ai_?summary$/i.test(method);

/**
 * Cloud AI: asks the contract (`analyzeWithAi`, the action items only: the summary stays)
 * to replace the generated items with what its request finds, and waits for that answer:
 * an `ActionChanged` of an item it doesn't replace (the contract tells one with an empty
 * id when the answer changed nothing). The contract swaps them when
 * the answer is saved, keeping any item changed meanwhile, so a failure or a late
 * answer leaves every item as it was, ids and all. When the request fails
 * (`ActionFailed`, `AiFailed`) or nothing arrives in `waitMs`, it throws with the
 * reason in words. A workspace still on a contract from before `only` runs every
 * section (`analyzeSection`); its answer is the meeting's `MeetingChanged`, as before.
 */
export async function regenerateWithCloudAi({
  act,
  subscribe,
  meetingId,
  model,
  remove,
  waitMs,
}: {
  act: Workspace["act"];
  subscribe: Workspace["subscribe"] | undefined;
  meetingId: string;
  model: string;
  remove: readonly ActionView[];
  waitMs: number;
}): Promise<void> {
  if (!model) throw new Error("No Cloud AI model is set (VITE_SYLENCE_AI_MODEL).");
  if (!subscribe) throw new Error("This page can't hear the workspace's events, so it can't wait for Cloud AI.");
  const replaced = new Set(remove.map((a) => a.id));
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Set once the contract says it ran every section (no `only`); a `MeetingChanged` before that is kept.
  let everySection = false;
  let meetingSaved = false;
  let answered: () => void = () => undefined;
  const outcome = new Promise<{ how: "answered" } | { how: "failed"; failure: AiFailure } | { how: "silent" }>((resolve) => {
    answered = () => resolve({ how: "answered" });
    unsubscribe = subscribe((event) => {
      if (event.kind === "ActionChanged" && event.data.meetingId === meetingId && !replaced.has(event.data.id)) resolve({ how: "answered" });
      // An older contract (no `only`) tells no empty `ActionChanged`: its summary request's answer is the meeting's `MeetingChanged`.
      if (event.kind === "MeetingChanged" && event.data.id === meetingId) {
        if (everySection) resolve({ how: "answered" });
        else meetingSaved = true;
      }
      const failed = aiFailureOf(event);
      if (failed && isSummaryAction(failed.method)) resolve({ how: "failed", failure: failed.failure });
    });
  });
  try {
    try {
      const { scoped } = await analyzeSection(act, { meetingId, model, replace: [...replaced], only: "actions" });
      everySection = !scoped;
      if (everySection && meetingSaved) answered();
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
