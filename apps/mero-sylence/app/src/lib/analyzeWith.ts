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
import { OUT_OF_CREDITS, buildFlag } from "./billing";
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

export function getAnalyzeWith(): AnalyzeWith {
  if (!CLOUD_AI_READY) return "local";
  try {
    // "nearai" is what earlier versions kept for the same choice.
    const v = localStorage.getItem(scopedKey(KEY));
    return v === "cloud" || v === "nearai" ? "cloud" : "local";
  } catch {
    return "local";
  }
}

export function setAnalyzeWith(value: AnalyzeWith): void {
  try {
    localStorage.setItem(scopedKey(KEY), value);
  } catch {
    /* kept for this page only */
  }
}

/** The actions `analyzeWithAi` starts; their failures are the ones Analyze reports. */
export const isAiAction = (method: string) => /^ai_?(person|summary)$/i.test(method);

/** The text "No answer from Cloud AI yet" pages show when nothing arrived in time. */
export const NO_ANSWER_YET =
  "No answer from Cloud AI yet. If none arrives, Cloud AI may not be set up or approved for this workspace yet.";

/**
 * A Cloud AI request's failure, from a workspace event: refused when it was sent
 * (`ActionFailed`, the action's own failure) or failed after Cloud AI took it
 * (`AiFailed`, told to whoever asked). Both name the action that sent it.
 */
export function aiFailureOf(event: { kind: string; data?: unknown }): { method: string; reason: string } | null {
  if (event.kind !== "ActionFailed" && event.kind !== "AiFailed") return null;
  const data = (event.data ?? {}) as { method?: unknown; reason?: unknown };
  return { method: String(data.method ?? ""), reason: String(data.reason ?? "") };
}

/**
 * What a failed Cloud AI request means, from its reason (`ActionFailed.reason` or
 * `AiFailed.reason`): the workspace's Cloud AI endpoint missing, refusing Sylence or
 * out of allowance, a missing key, an endpoint the organization has not approved,
 * outbound requests turned off, or the model's own error.
 */
/** The start of the message for a workspace whose organization has not approved Cloud AI; {@link aiFailureNotice} knows it. */
export const CLOUD_AI_OFF = "Cloud AI isn't turned on for this workspace";

export function explainAiFailure(reason: string): string {
  const r = reason.trim();
  if (/\bNotLinked\b/.test(r)) {
    return "This workspace isn't connected to Cloud AI yet, so nothing was sent. Updating the workspace to the latest Sylence connects it.";
  }
  if (/\bNoAccess\b/.test(r)) {
    return "This workspace's Cloud AI doesn't let Sylence ask it, so nothing was sent. The workspace's owner can allow it.";
  }
  if (/\b(OverMonthlyLimit|RequestOverLimit)\b/.test(r)) {
    return "This workspace has used its Cloud AI allowance for the month, so nothing was sent. Use the free local models meanwhile.";
  }
  if (/\b(ModelNotAllowed|ModelNotOffered|NotUnitAdmin)\b/.test(r)) {
    return "This workspace's Cloud AI doesn't offer the model Sylence asked for, so nothing was sent.";
  }
  if (/\bTooLarge\b/.test(r)) {
    return "This meeting is too long to send to Cloud AI in one request.";
  }
  if (/expired before an answer/i.test(r)) {
    return "Cloud AI didn't answer within a day, so nothing was saved. Try again.";
  }
  if (/_API_KEY\b/.test(r) && /no value/i.test(r)) {
    return "Cloud AI has no key on this deployment, so nothing was sent. Whoever runs the deployment sets it.";
  }
  // The contract's own monthly limit on an account's Cloud AI requests.
  if (/Cloud AI requests/.test(r)) {
    return "You have used this month's Cloud AI requests, so nothing was sent. The local models still work.";
  }
  // The server's refusal of an unpaid run.
  if (/NoCredits:/.test(r)) {
    return `${OUT_OF_CREDITS}: nothing was sent. Buy more calls, or use the free local models.`;
  }
  // The node's reasons (a request Private Inference refused) and Private Inference's own words for them.
  if (/NotApproved:|^not approved:/i.test(r)) {
    return `${CLOUD_AI_OFF}, so nothing was sent.`;
  }
  if (/AwaitingApproval:|^awaiting approval:/i.test(r)) {
    return `${CLOUD_AI_OFF} for this version of Sylence yet, so nothing was sent.`;
  }
  if (/EgressOff:/.test(r)) {
    return "Your organization turned off requests outside the workspace, so nothing was sent to Cloud AI.";
  }
  if (/operator has not turned on outbound/i.test(r)) {
    return "This node does not send requests outside, so nothing was sent to Cloud AI.";
  }
  if (/no signed release|declares no outbound/i.test(r)) {
    return "This copy of Sylence is not a signed release that may reach Cloud AI, so nothing was sent.";
  }
  const cut = r.length > 200 ? `${r.slice(0, 200)}…` : r;
  return `Cloud AI did not answer: ${cut || "no reason given"}`;
}

/**
 * A title and what to do for an Analyze message the page shows as a callout
 * rather than a plain error line; `null` for any other message.
 */
export function aiFailureNotice(message: string): { title: string; hint: string; buyCredits?: true } | null {
  if (message.startsWith(OUT_OF_CREDITS)) {
    return {
      title: "Out of Cloud AI calls",
      hint: "Nothing was sent. Buy 10 more calls, or pick Local model above: it's free and runs on this computer.",
      buyCredits: true,
    };
  }
  if (/^No answer from Cloud AI/.test(message)) {
    return {
      title: "No answer from Cloud AI yet",
      hint: "Meanwhile, pick Local model above to analyze on this laptop.",
    };
  }
  if (message.startsWith(CLOUD_AI_OFF)) {
    return {
      title: "Cloud AI isn't on for this workspace yet",
      hint: "Calimero turns Cloud AI on for workspaces; there is nothing to approve here. Until then, pick Local model above to analyze on this laptop.",
    };
  }
  return null;
}
