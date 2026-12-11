/**
 * Why a Cloud AI request failed, as the contract says it: a stable `code` and
 * whether it is `fatal` (every later request fails the same way until someone
 * changes the setup). The contract decides both; the pages only read them, and
 * say one sentence per code. Pinned by `cloudAi.test.ts`.
 */
import inference from "../../../logic/calimero/abi/inference.json";

/** Time past Private Inference's own deadline for its next dispatch tick and the answer's read. */
const ANSWER_SLACK_MS = 30_000;

/** How long a Cloud AI request may take before it can no longer be answered: Private Inference's send action's wall clock, from the ABI Sylence vendors. */
export const CLOUD_AI_DEADLINE_MS = inference.methods.send.action.wallSecs * 1_000 + ANSWER_SLACK_MS;

export interface AiFailure {
  code: string;
  fatal: boolean;
}

/** A failure that names no code: worth a retry. */
export const UNKNOWN_FAILURE: AiFailure = { code: "failed", fatal: false };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** A `CloudAi` error's fields as a failure, or null for any other error. */
function cloudAiFields(appCode: unknown, fields: unknown): AiFailure | null {
  if (appCode !== "CloudAi" || !isObject(fields) || typeof fields.code !== "string") return null;
  return { code: fields.code, fatal: fields.fatal === true };
}

/** The failure in an error a contract call threw (mero-js's `AppError`: `appCode`, `fields`), else {@link UNKNOWN_FAILURE}. */
export function failureOfError(e: unknown): AiFailure {
  return (isObject(e) && cloudAiFields(e.appCode, e.fields)) || UNKNOWN_FAILURE;
}

/** The failure in an `ActionFailed` reason: the node writes an app error as `{"code":...,"fields":{...}}`. */
export function failureOfReason(reason: string): AiFailure {
  try {
    const v: unknown = JSON.parse(reason);
    return (isObject(v) && cloudAiFields(v.code, v.fields)) || UNKNOWN_FAILURE;
  } catch {
    return UNKNOWN_FAILURE;
  }
}

/** A `transcribePiece` refusal of a piece already out (`sent`), `done`, or out of tries (`failed`), with the action that sent it last. */
export function pieceTaken(e: unknown): { status: string; actionId: string } | null {
  if (!isObject(e) || e.appCode !== "PieceTaken" || !isObject(e.fields)) return null;
  const { status, actionId } = e.fields;
  return typeof status === "string" && typeof actionId === "string" ? { status, actionId } : null;
}

const ALLOWANCE = "This workspace has used its Cloud AI allowance for the month, so nothing was sent. Use the free local models meanwhile.";
const MODEL = "This workspace's Cloud AI doesn't offer the model Sylence asked for, so nothing was sent.";
const NODE_OFF = "This node doesn't send requests to Cloud AI, so nothing was sent.";
const RETRY = "Cloud AI couldn't answer this time, so nothing was saved. Try again.";

/** One sentence per code; an unknown code gets {@link GENERIC}. */
const MESSAGES: Record<string, string> = {
  not_linked: "This workspace isn't connected to Cloud AI yet, so nothing was sent. Updating the workspace to the latest Sylence connects it.",
  no_access: "This workspace's Cloud AI doesn't let Sylence ask it, so nothing was sent. The workspace's owner can allow it.",
  over_monthly_limit: ALLOWANCE,
  request_over_limit: ALLOWANCE,
  model_not_allowed: MODEL,
  model_not_offered: MODEL,
  not_unit_admin: MODEL,
  request_too_large: "This meeting is too long to send to Cloud AI in one request.",
  out_of_requests: "You have used this month's Cloud AI requests, so nothing was sent. The local models still work.",
  no_credits: "This workspace has no Cloud AI calls left, so nothing was sent. Buy more on the Billing page; the local models still work.",
  not_set_up: "Cloud AI has no key on this deployment, so nothing was sent. Whoever runs the deployment sets it.",
  not_approved: "Cloud AI isn't turned on for this workspace, so nothing was sent.",
  awaiting_approval: "Cloud AI isn't approved for this version of Sylence in this workspace yet, so nothing was sent.",
  egress_off: "Your organization turned off requests outside the workspace, so nothing was sent to Cloud AI.",
  outbound_off: NODE_OFF,
  host_not_allowed: NODE_OFF,
  not_declared: "This workspace's Cloud AI release can't reach its model service, so nothing was sent.",
  limit_reached: "This node has used its Cloud AI allowance for the month, so nothing was sent.",
  busy: "Cloud AI is busy on this node, so nothing was sent. Try again in an hour.",
  timed_out: "Cloud AI took too long to answer, so nothing was saved. Try again.",
  expired: "Cloud AI didn't answer within a day, so nothing was saved. Try again.",
  too_large: "Cloud AI's answer was too large to keep, so nothing was saved.",
  cut_off: "Cloud AI's answer was cut off before it finished, so nothing was saved. Try again.",
  bad_answer: "Cloud AI's answer couldn't be read, so nothing was saved. Try again.",
  provider_error: RETRY,
  unreachable: RETRY,
};

/** What a code with no sentence of its own says. */
export const GENERIC = "Cloud AI couldn't finish this request. Try again, or use the local models.";

/** The sentence for a failure's code. */
export function explainCode(code: string): string {
  return MESSAGES[code] ?? GENERIC;
}
