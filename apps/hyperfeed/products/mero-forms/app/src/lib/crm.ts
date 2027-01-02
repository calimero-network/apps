import type { CrmLink, ResponseView } from "../formsApi";

export const isLinked = (link: CrmLink) => link.context_id !== "" && link.stage_id !== "";

export const NO_LINK: CrmLink = {
  context_id: "",
  stage_id: "",
  name_field: "",
  email_field: "",
  phone_field: "",
  organization_field: "",
  title_field: "",
  automatic: false,
  pipeline_name: "",
  stage_name: "",
};

/** The most responses one `sendToCrm` takes. */
export const SEND_AT_ONCE = 50;

/** A pipeline answers in moments; past this, sending again is offered. It never makes a second deal. */
const ANSWER_MS = 60_000;

/** Where a response is on its way to the CRM. */
export type CrmState = "in" | "sending" | "refused" | "out";

export function crmState(r: Pick<ResponseView, "crm_deal" | "crm_asked_at" | "crm_error">, now: number = Date.now()): CrmState {
  if (r.crm_deal) return "in";
  if (r.crm_asked_at > 0 && now - r.crm_asked_at < ANSWER_MS) return "sending";
  return r.crm_error ? "refused" : "out";
}
