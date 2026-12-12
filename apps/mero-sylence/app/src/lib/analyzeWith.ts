/**
 * Which model writes a meeting's people insights, summary and action items:
 *
 * - `local`: models on this laptop (`useAnalyze`), the default. The transcript stays here.
 * - `cloud`: a model on Cloud AI, which the contract asks (`analyzeWithAi`) through the
 *   workspace's Private Inference. The transcript is sent there. A request it refuses
 *   fails with its reason (`ActionFailed`); one that fails after it was taken is told to
 *   whoever asked (`AiFailed`). `explainAiFailure` puts either in words.
 *
 * The choice is kept per cluster and account in this browser.
 */
import { CLOUD_AI_MODEL } from "../../../extension/src/lib/notes";
import { UNKNOWN_FAILURE, explainCode, failureOfError, failureOfReason, type AiFailure } from "../../../extension/src/lib/cloudAi";
import { OUT_OF_CREDITS_CODE, buildFlag } from "./billing";
import { scopedKey } from "./workspaceStore";

export type AnalyzeWith = "local" | "cloud";

/**
 * Whether Cloud AI can be chosen: the build's `VITE_SYLENCE_CLOUD_AI`. Off by default: every
 * choice answers `local` (also for a browser that kept `cloud`), and the pickers show it as coming soon.
 */
export const CLOUD_AI_READY = buildFlag("VITE_SYLENCE_CLOUD_AI");

/** The model Cloud AI is asked for: the build's `VITE_SYLENCE_AI_MODEL`, else the extension's. */
export const AI_MODEL: string = String(import.meta.env.VITE_SYLENCE_AI_MODEL ?? "").trim() || CLOUD_AI_MODEL;

const KEY = "analyze-with";

/**
 * What the choice is for. Each task keeps its own, so picking Cloud AI for a
 * summary doesn't change what Analyze or the action items start on. A task
 * with nothing kept yet starts on the shared choice earlier versions kept.
 */
export type EngineTask = "summary" | "actions" | "analyze";

const keyOf = (task?: EngineTask) => scopedKey(task ? `${KEY}:${task}` : KEY);

/** The choice kept for `task` (else the shared one), whatever the build allows. */
export function storedAnalyzeWith(task?: EngineTask): AnalyzeWith {
  try {
    const own = task ? localStorage.getItem(keyOf(task)) : null;
    // "nearai" is what earlier versions kept for the same choice.
    const v = own ?? localStorage.getItem(keyOf());
    return v === "cloud" || v === "nearai" ? "cloud" : "local";
  } catch {
    return "local";
  }
}

/**
 * The model `task` starts on (no task: the shared choice, for uploads, reviews
 * and the buttons with no choice of their own). Only a default: every picker still offers the other.
 */
export function getAnalyzeWith(task?: EngineTask): AnalyzeWith {
  return CLOUD_AI_READY ? storedAnalyzeWith(task) : "local";
}

/** Keeps `value` as `task`'s choice (no task: the shared one); other tasks keep theirs. */
export function setAnalyzeWith(value: AnalyzeWith, task?: EngineTask): void {
  try {
    localStorage.setItem(keyOf(task), value);
  } catch {
    /* kept for this page only */
  }
}

/** The actions `analyzeWithAi` starts; their failures are the ones Analyze reports. */
export const isAiAction = (method: string) => /^ai_?(person|summary)$/i.test(method);

/** The actions `analyzeWithAi` starts for the people (`only: "people"`). */
export const isPersonAction = (method: string) => /^ai_?person$/i.test(method);

/** The text "No answer from Cloud AI yet" pages show when nothing arrived in time. */
export const NO_ANSWER_YET =
  "No answer from Cloud AI yet. If none arrives, Cloud AI may not be set up or approved for this workspace yet.";

/** The code of the failure for a Cloud AI request nothing came back from in time. */
export const NO_ANSWER_CODE = "no_answer";

/** An Analyze failure in words that keeps its code, so a page can choose its callout by it. */
export class AiError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/** The code of a thrown error: its Cloud AI refusal's, or its own for an {@link AiError}. */
export const codeOfError = (e: unknown): string => (e instanceof AiError ? e.code : failureOfError(e).code);

/** The error a contract call's failure becomes: its words, its code kept. */
export const aiErrorOf = (e: unknown): AiError => new AiError(explainError(e), codeOfError(e));

/**
 * A Cloud AI request's failure, from a workspace event: refused when it was sent
 * (`ActionFailed`, the action's own failure, its reason the node's `{ code, fields }`)
 * or failed after Cloud AI took it (`AiFailed`, with its code). Both name the action that sent it.
 */
export function aiFailureOf(event: { kind: string; data?: unknown }): { method: string; failure: AiFailure } | null {
  if (event.kind !== "ActionFailed" && event.kind !== "AiFailed") return null;
  const data = (event.data ?? {}) as { method?: unknown; reason?: unknown; code?: unknown; fatal?: unknown };
  const method = String(data.method ?? "");
  if (event.kind === "ActionFailed") return { method, failure: failureOfReason(String(data.reason ?? "")) };
  return { method, failure: typeof data.code === "string" ? { code: data.code, fatal: data.fatal === true } : UNKNOWN_FAILURE };
}

/** What a failed Cloud AI request means, in one sentence for its code. */
export function explainAiFailure(failure: AiFailure): string {
  return explainCode(failure.code);
}

/**
 * A thrown error in words: a Cloud AI refusal by its code, another contract refusal
 * (`appCode`) as a sentence of its own words, any other error (offline, signed out) as it says.
 */
export function explainError(e: unknown): string {
  const failure = failureOfError(e);
  if (failure !== UNKNOWN_FAILURE) return explainCode(failure.code);
  const message = e instanceof Error ? e.message : String(e);
  if (typeof (e as { appCode?: unknown } | null)?.appCode !== "string" || !message) return message;
  return `${message.charAt(0).toUpperCase()}${message.slice(1)}${/[.!?]$/.test(message) ? "" : "."}`;
}

/** Where a Regenerate button's model picker is: in the panel it opens. */
export const PICK_LOCAL_ON_REGENERATE = "click Regenerate and pick On this laptop";

/**
 * A title and what to do for the failure `code` of an Analyze message the page shows as a
 * callout rather than a plain error line; `null` for any other code. `pickLocal` says
 * where the page's model picker is.
 */
export function aiFailureNotice(
  code: string | null | undefined,
  pickLocal = "pick Local model above",
): { title: string; hint: string; buyCredits?: true } | null {
  switch (code) {
    case OUT_OF_CREDITS_CODE:
      return {
        title: "Out of Cloud AI calls",
        hint: `Nothing was sent. Buy 10 more calls, or ${pickLocal}: it's free and runs on this computer.`,
        buyCredits: true,
      };
    case NO_ANSWER_CODE:
      return {
        title: "No answer from Cloud AI yet",
        hint: `Meanwhile, ${pickLocal} to analyze on this laptop.`,
      };
    case "not_approved":
    case "awaiting_approval":
      return {
        title: "Use the local model for now",
        hint: `Calimero turns Cloud AI on for workspaces; there is nothing to approve here. Until then, ${pickLocal} to analyze on this laptop.`,
      };
    default:
      return null;
  }
}
