import { useEffect, useRef, useState } from "react";
import { CONNECT_FORMS_HASH, CRM_PACKAGE, appOrigins, devOrigins, findPage, offerForms, type PipelineChoice } from "@calimero-apps/connect";
import { type CrmLink, type Field, type FormView, fromCrmLink, toForm } from "./formsApi";
import { NO_LINK, isLinked } from "./lib/crm";
import { useSignedIn } from "./sessionContext";
import type { Workspace } from "./useWorkspace";

type Mapping = Pick<CrmLink, "name_field" | "email_field" | "phone_field" | "organization_field" | "title_field">;

/** A first guess at which question fills which CRM field, by kind and id. */
export function guessMapping(fields: Field[]): Mapping {
  const by = (test: (f: Field) => boolean) => fields.find(test)?.id ?? "";
  return {
    name_field: by((f) => /name/.test(f.id) && f.kind === "text") || by((f) => f.kind === "text"),
    email_field: by((f) => f.kind === "email"),
    phone_field: by((f) => f.kind === "phone"),
    organization_field: by((f) => /compan|organi[sz]ation|org\b|business/.test(f.id) && f.kind === "text"),
    title_field: "",
  };
}

/** `form`'s link once it was given `choice`: what was mapped stays; new links send by themselves. */
export function linkTo(form: Pick<FormView, "crm" | "fields">, choice: PipelineChoice): CrmLink {
  const kept = isLinked(form.crm) ? form.crm : { ...NO_LINK, ...guessMapping(form.fields), automatic: true };
  return {
    ...kept,
    context_id: choice.pipeline,
    pipeline_name: choice.pipelineName,
    stage_id: choice.stage,
    stage_name: choice.stageName,
  };
}

const MAPPED: [keyof Mapping, string, string][] = [
  ["name_field", "Contact name", "Required"],
  ["email_field", "Email", "Reuses the CRM contact with this email"],
  ["phone_field", "Phone", ""],
  ["organization_field", "Organization", ""],
  ["title_field", "Deal title", "Nothing: the contact's name and organization"],
];

/**
 * Link a form to a Hyperfeed CRM pipeline. CRM's own page opens to pick the
 * pipeline and the stage, since a page reaches only its own app; here is which
 * question fills which CRM field, and whether responses go by themselves.
 * Stored on the form, so the whole team sends to the same place.
 */
export function CrmSettings({ form, workspace, appId, org }: { form: FormView; workspace: Workspace; appId: string; org: string | null }) {
  const { client, target } = useSignedIn();
  // `undefined` until known. Before the click, which must open the window itself.
  const [page, setPage] = useState<string | null>();
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<CrmLink>(form.crm);
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const offering = useRef<AbortController | null>(null);
  const formRef = useRef(form);
  formRef.current = form;

  useEffect(() => setDraft(form.crm), [form.crm]);
  useEffect(() => () => offering.current?.abort(), []);
  useEffect(() => {
    let live = true;
    const dev = devOrigins(import.meta.env.VITE_CALIMERO_APP_ORIGINS);
    void findPage(client, target, CRM_PACKAGE, dev).then((url) => live && setPage(url));
    workspace.client?.workspaceName().then(
      (n) => live && setName(n),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [client, target, workspace.client]);

  const linked = isLinked(form.crm);
  const dirty = JSON.stringify(draft) !== JSON.stringify(form.crm);

  function save(link: CrmLink) {
    setBusy(true);
    setError(null);
    setSaved(false);
    workspace
      .act((c) => c.setCrmLink({ formId: form.id, link: fromCrmLink(link) }).then(toForm))
      .then(() => setSaved(true))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  }

  function choose() {
    if (!page || !org) return;
    offering.current?.abort();
    const stop = (offering.current = new AbortController());
    setError(null);
    const crm = window.open(page + CONNECT_FORMS_HASH, "_blank");
    if (!crm) {
      setError("Your browser blocked Hyperfeed CRM's page. Allow windows from Hyperfeed Forms and try again.");
      return;
    }
    setWaiting(true);
    const origins = appOrigins(CRM_PACKAGE, window.location.href, target, devOrigins(import.meta.env.VITE_CALIMERO_APP_ORIGINS));
    offerForms(
      crm,
      origins,
      { app: appId, name, org, form: form.title },
      (choice) => {
        setWaiting(false);
        const link = linkTo(formRef.current, choice);
        setDraft(link);
        // With no question to name the contact, the person picks one first.
        if (link.name_field) save(link);
      },
      stop.signal,
    );
  }

  const chosen = isLinked(draft);
  return (
    <section className="card" data-testid="crm-settings">
      <h2>Turn responses into deals</h2>
      <p className="empty">
        Each response becomes a contact and a deal in a Hyperfeed CRM pipeline, with every answer in a note on the deal. You pick
        the pipeline on Hyperfeed CRM&apos;s own page, from the organization this workspace is in.
      </p>

      {page === null && <p className="note">Hyperfeed CRM is not on this cluster yet. Add it in Calimero Home, then come back.</p>}
      {!org && <p className="note">This workspace is in no organization, so no pipeline can be connected to it.</p>}

      {chosen && (
        <>
          <p className="meta" data-testid="crm-pipeline">
            Deals go to <strong>{draft.pipeline_name || "your pipeline"}</strong>
            {draft.stage_name && (
              <>
                , starting in <strong>{draft.stage_name}</strong>
              </>
            )}
            .
          </p>
          <label className="switch">
            <input
              type="checkbox"
              checked={draft.automatic}
              onChange={(e) => setDraft((d) => ({ ...d, automatic: e.target.checked }))}
            />
            <span>Make a deal from every new response as it arrives</span>
          </label>
          <div className="crm-grid">
            {MAPPED.map(([key, label, hint]) => (
              <label className="field" key={key}>
                <span className="label">{label}</span>
                <select
                  aria-label={`crm ${label.toLowerCase()}`}
                  value={draft[key]}
                  onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
                >
                  <option value="">{key === "name_field" ? "Choose a question" : "Nothing"}</option>
                  {form.fields.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
                {hint && <span className="hint-plain">{hint}</span>}
              </label>
            ))}
          </div>
        </>
      )}

      {waiting && (
        <p className="empty" role="status">
          Waiting for Hyperfeed CRM. Pick a pipeline in the tab that opened.
        </p>
      )}
      {error && <pre className="err">{error}</pre>}
      <div className="row">
        {chosen && (
          <button disabled={busy || !dirty || !draft.name_field} onClick={() => save(draft)}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        )}
        {page && org && (
          <button className={chosen ? "ghost" : undefined} disabled={busy} onClick={choose}>
            {chosen ? "Change pipeline" : "Choose a pipeline"}
          </button>
        )}
        {linked && (
          <button className="ghost" disabled={busy} onClick={() => save(NO_LINK)}>
            Disconnect
          </button>
        )}
        {saved && !dirty && <span className="ok">Saved</span>}
        {linked && !dirty && !saved && (
          <span className="ok" data-testid="crm-linked">
            Connected
          </span>
        )}
      </div>
    </section>
  );
}
