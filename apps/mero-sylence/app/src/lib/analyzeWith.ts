/**
 * Which model writes a meeting's people insights, summary and action items:
 *
 * - `local`: models on this laptop (`useAnalyze`), the default. The transcript stays here.
 * - `cloud`: a model on Cloud AI, which the contract asks (`analyzeWithAi`). The
 *   transcript is sent there. The node sends those requests only where the organization
 *   approved the endpoint and the deployment holds a Cloud AI key; otherwise each one
 *   fails with the node's reason (`ActionFailed`), which `explainAiFailure` puts in words.
 *
 * The choice is kept per cluster and account in this browser.
 */
import { OUT_OF_CREDITS } from "./billing";
import { scopedKey } from "./workspaceStore";

export type AnalyzeWith = "local" | "cloud";

/**
 * Whether Cloud AI can be chosen. Off until it is ready: every choice answers
 * `local` (also for a browser that kept `cloud`), and the pickers show it as
 * coming soon.
 */
export const CLOUD_AI_READY = false;

/** The model Cloud AI is asked for, from the build's `VITE_SYLENCE_AI_MODEL`. */
export const DEFAULT_AI_MODEL = "Qwen/Qwen3.6-35B-A3B-FP8";
export const AI_MODEL: string = String(import.meta.env.VITE_SYLENCE_AI_MODEL ?? "").trim() || DEFAULT_AI_MODEL;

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

/**
 * What a failed Cloud AI request means, from the reason the node gave
 * (`ActionFailed.reason`): a missing key, an endpoint the organization has not
 * approved, outbound requests turned off, or the model's own error.
 */
export function explainAiFailure(reason: string): string {
  const r = reason.trim();
  if (/NEAR_AI_API_KEY/.test(r) && /no value/i.test(r)) {
    return "This deployment has no Cloud AI key, so nothing was sent. Whoever runs the deployment sets it.";
  }
  // The server's refusal of an unpaid run (PRICING.md, "Metering a run").
  if (/NoCredits:/.test(r)) {
    return `${OUT_OF_CREDITS}: nothing was sent. Top up, or use the free local model.`;
  }
  if (/NotApproved:/.test(r)) {
    return "Your organization has not approved Cloud AI for Sylence, so nothing was sent. Ask its owner to approve it.";
  }
  if (/AwaitingApproval:/.test(r)) {
    return "This version of Sylence asks to reach Cloud AI, and your organization's owner has not approved it yet, so nothing was sent.";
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
      title: "Out of Cloud AI credits",
      hint: "Nothing was sent. Buy a credit pack, or pick Local model above: it's free and runs on this laptop.",
      buyCredits: true,
    };
  }
  if (/^No answer from Cloud AI/.test(message)) {
    return {
      title: "No answer from Cloud AI yet",
      hint: "Meanwhile, pick Local model above to analyze on this laptop.",
    };
  }
  if (/has not approved (Cloud AI|it yet)/.test(message)) {
    return {
      title: "Cloud AI isn't approved yet",
      hint: "The organization's owner approves it in Calimero Cloud: Apps → Sylence → Settings → Outbound hosts. Until then, pick Local model above to analyze on this laptop.",
    };
  }
  return null;
}
