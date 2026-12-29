import { useEffect, useState } from "react";
import { type LinkFormView, toLinkForm, fromAnswers, formsClient, type MeroFormsClient } from "./formsApi";
import { FieldInput } from "./FormFill";
import { missingRequired, toAnswers, type Draft } from "./lib/fields";
import { visitorSeed } from "./lib/coreLinks";
import { NEEDS_CAPTCHA, parsePublicLink, publicRefusal } from "./lib/publicLink";
import { useSessionApi } from "./sessionContext";

/**
 * A form opened from its public link: no sign-in, no account of the
 * visitor's own.
 *
 * The link's fragment names the workspace (an app instance) and a public
 * link's token (see `lib/publicLink.ts`). This page makes a client of its
 * own, never the page's signed-in one, that calls as the link's anonymous
 * visitor with this browser's own key (`lib/coreLinks.ts`), and calls the
 * workspace's two public methods: `linkForm` to show the questions of the
 * form the link is bound to and `submitViaLink` to send the answers. Core
 * lets a visitor call nothing else, and the contract takes a response only
 * while the form is public and under the link's hourly cap. A form that asks
 * for a captcha takes none from this page, which says so.
 */
export function PublicForm() {
  // Read once, on the first render: the fragment is the whole input.
  const [target] = useState(() => parsePublicLink(window.location.hash));
  const { api, deps } = useSessionApi();
  // The cluster this frontend talks to.
  const where =
    api.session.status === "signed-out" || api.session.status === "signed-in" ? api.session.target : null;
  const unconfigured =
    api.session.status === "unconfigured" || api.session.status === "listing" ? api.session.message : null;
  const [forms, setForms] = useState<MeroFormsClient | null>(null);
  const [form, setForm] = useState<LinkFormView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (!target || !where) return;
    let live = true;
    (async () => {
      const client = await deps.makeClient(where);
      // mero-js signs a fresh visitor credential on every request.
      await client.useVisitor({ link: target.token, seed: visitorSeed() });
      const f = formsClient(client, target.app);
      const view = toLinkForm(await f.linkForm());
      if (!live) return;
      setForms(f);
      setForm(view);
      document.title = `${view.title} · Hyperfeed Forms`;
    })().catch((e: unknown) => live && setLoadError(publicRefusal(e)));
    return () => {
      live = false;
    };
  }, [target, where, deps]);

  async function submit() {
    if (!target || !form || !forms) return;
    const missing = missingRequired(form, draft);
    if (missing.length) {
      setError(`Still needed: ${missing.join(", ")}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await forms.submitViaLink({
        answers: fromAnswers(toAnswers(form, draft)),
        captcha: null,
        captchaToken: null,
      });
      setSent(true);
      setDraft({});
    } catch (e) {
      setError(publicRefusal(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wrap public-form">
      <div className="fill">
        {!target && (
          <section className="card">
            <h2>This link is incomplete</h2>
            <p className="empty">
              The part after <code>#</code> is missing or was cut off. Copy the whole link again from
              whoever shared it.
            </p>
          </section>
        )}
        {target && unconfigured && (
          <section className="card">
            <h2>This form could not be opened</h2>
            <p className="empty">{unconfigured}</p>
          </section>
        )}
        {target && !form && !loadError && !unconfigured && (
          <section className="card">
            <p className="empty">Opening the form…</p>
          </section>
        )}
        {loadError && (
          <section className="card">
            <h2>This form could not be opened</h2>
            <p className="empty">{loadError}</p>
          </section>
        )}

        {form && sent && (
          <section className="card fill-head" data-testid="public-sent">
            <h2 className="fill-title">{form.title}</h2>
            <p className="fill-description">Your response has been recorded.</p>
            <div className="row">
              <button className="ghost" onClick={() => setSent(false)}>
                Submit another response
              </button>
            </div>
          </section>
        )}

        {form && !sent && (
          <>
            <section className="card fill-head">
              <h2 className="fill-title">{form.title}</h2>
              {form.description && <p className="fill-description">{form.description}</p>}
              {!form.accepting && <p className="note">This form is not taking responses right now.</p>}
              {form.accepting && form.captcha && <p className="note">{NEEDS_CAPTCHA}</p>}
              <p className="meta">
                <span className="req">*</span> Required
              </p>
            </section>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              {form.fields.map((f) => (
                <section className="card question" key={f.id}>
                  <FieldInput field={f} values={draft[f.id] ?? []} onChange={(v) => setDraft((d) => ({ ...d, [f.id]: v }))} />
                </section>
              ))}
              <section className="card question">
                {error && <pre className="err">{error}</pre>}
                <div className="row">
                  <button type="submit" disabled={busy || !form.accepting || form.captcha || form.fields.length === 0}>
                    {busy ? "Sending…" : "Submit"}
                  </button>
                  <button type="button" className="ghost" onClick={() => setDraft({})}>
                    Clear form
                  </button>
                </div>
              </section>
            </form>
          </>
        )}
        <p className="public-foot">
          <img src="./favicon.svg" alt="" width={16} height={16} /> Made with Hyperfeed Forms
        </p>
      </div>
    </div>
  );
}
