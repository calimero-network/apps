/**
 * Connecting a Hyperfeed Forms workspace to a Hyperfeed CRM pipeline, in the
 * browser. Forms opens CRM's page; there the person picks a pipeline of
 * theirs and the stage new deals start in, and lets the workspace add deals
 * to it (the CRM contract's `connectForms`). CRM's page answers with where
 * the deals go, and the two contracts do the rest by themselves.
 */
import { askOpener, capturePageMark, dropPageMark, offerTo, pageMarked, type Asked, type Peer, type Win } from "./pageLink";

export const FORMS_PACKAGE = "com.calimero.mero-forms";
export const CRM_PACKAGE = "com.calimero.mero-crm";

/** What Forms adds to CRM's address to start connecting. */
export const CONNECT_FORMS_HASH = "#connect-forms";
/** The `sessionStorage` key of a CRM tab opened to connect a workspace. */
export const FORMS_CONNECT_KEY = "calimero:connect-forms";
const KIND = "forms";

/** The workspace, as its page introduces it. */
export interface FormsOffer {
  app: string;
  name: string;
  /** Its organization: only a pipeline in the same one can hear it. */
  org: string;
  /** The form being connected, to show. */
  form: string;
}

/** Where its deals go. */
export interface PipelineChoice {
  pipeline: string;
  pipelineName: string;
  stage: string;
  stageName: string;
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Forms' page: offers the workspace to CRM's page in `popup`, and hears which pipeline it was given. */
export function offerForms(
  popup: Peer,
  origins: readonly string[],
  offer: FormsOffer,
  onChosen: (choice: PipelineChoice) => void,
  signal: AbortSignal,
  win?: Win,
): void {
  const chosen = (d: Record<string, unknown>) => {
    if (!text(d.pipeline) || !text(d.stage)) return;
    onChosen({ pipeline: text(d.pipeline), pipelineName: text(d.pipelineName), stage: text(d.stage), stageName: text(d.stageName) });
  };
  offerTo(KIND, popup, origins, offer, chosen, signal, win);
}

/** CRM's page: the workspace its opener offers, or `null` when no page of Forms' answers. */
export function askForForms(opener: Peer, origins: readonly string[], waitMs?: number, win?: Win): Promise<Asked<FormsOffer> | null> {
  const read = (d: Record<string, unknown>) =>
    text(d.app) && text(d.org) ? { app: text(d.app), name: text(d.name), org: text(d.org), form: text(d.form) } : null;
  return askOpener(KIND, opener, origins, read, waitMs, win);
}

export const captureFormsConnect = () => capturePageMark(CONNECT_FORMS_HASH, FORMS_CONNECT_KEY);
export const formsConnectPending = () => pageMarked(FORMS_CONNECT_KEY);
export const dropFormsConnect = () => dropPageMark(FORMS_CONNECT_KEY);
