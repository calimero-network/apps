import { useEffect, useId, useRef, useState } from 'react';
import {
  FORMS_PACKAGE,
  appOrigins,
  askForForms,
  describeError,
  devOrigins,
  dropFormsConnect,
  formsConnectPending,
  type Asked,
  type FormsOffer,
} from '@calimero-apps/connect';

import { toStages, type StageView } from '../crm';
import { MeroCrmClient } from '../generated/client';
import { useSignedIn } from '../sessionContext';
import { listPipelines, type PipelineEntry } from '../workspaces';

type Step =
  | { at: 'asking' }
  | { at: 'nobody' }
  | { at: 'choose'; asked: Asked<FormsOffer>; pipelines: PipelineEntry[] }
  | { at: 'done'; pipeline: string };

/**
 * CRM's half of connecting a Hyperfeed Forms workspace: shown in a tab that
 * workspace's page opened (`captureFormsConnect`). The person picks a pipeline
 * and the stage new deals start in, and lets the workspace add deals there by
 * itself. Nothing at all in any other tab.
 */
export default function FormsConnect(): React.ReactElement | null {
  const [open, setOpen] = useState(formsConnectPending);
  if (!open) return null;
  return (
    <Dialog
      onClose={() => {
        dropFormsConnect();
        setOpen(false);
      }}
    />
  );
}

function Dialog({ onClose }: { onClose: () => void }) {
  const { client, target, source, after } = useSignedIn();
  const titleId = useId();
  const [step, setStep] = useState<Step>({ at: 'asking' });
  const [pipeline, setPipeline] = useState('');
  const [stages, setStages] = useState<StageView[] | null>(null);
  const [stage, setStage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void (async () => {
      const dev = devOrigins(import.meta.env.VITE_CALIMERO_APP_ORIGINS);
      const got = await askForForms(window.opener as Window | null, appOrigins(FORMS_PACKAGE, window.location.href, target, dev));
      if (!got) return setStep({ at: 'nobody' });
      try {
        const pipelines = await listPipelines(client, source, got.offer.org);
        setPipeline(pipelines[0]?.contextId ?? '');
        setStep({ at: 'choose', asked: got, pipelines });
      } catch (e) {
        setError(describeError(e));
        setStep({ at: 'choose', asked: got, pipelines: [] });
      }
    })();
  }, [client, source, target]);

  useEffect(() => {
    if (!pipeline) return;
    let live = true;
    setStages(null);
    new MeroCrmClient(client, pipeline, { after }).listStages().then(
      (found) => {
        if (!live) return;
        const all = toStages(found);
        setStages(all);
        setStage(all[0]?.id ?? '');
      },
      (e: unknown) => live && setError(describeError(e)),
    );
    return () => {
      live = false;
    };
  }, [client, pipeline, after]);

  useEffect(() => {
    card.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const connect = async ({ offer, done }: Asked<FormsOffer>, pipelines: PipelineEntry[]) => {
    setBusy(true);
    setError(null);
    try {
      await new MeroCrmClient(client, pipeline, { after }).connectForms({ app: offer.app, name: offer.name });
      const pipelineName = pipelines.find((p) => p.contextId === pipeline)?.name ?? '';
      done({ pipeline, pipelineName, stage, stageName: stages?.find((s) => s.id === stage)?.name ?? '' });
      setStep({ at: 'done', pipeline: pipelineName });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const form = step.at === 'choose' ? step.asked.offer.form : '';
  const none = step.at === 'choose' && step.pipelines.length === 0;
  return (
    <div className="cp-consent" data-testid="forms-connect">
      <div ref={card} className="cp-consent__card" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <h2 id={titleId} className="cp-consent__title">
          {step.at === 'done' ? 'Connected to Hyperfeed Forms' : 'Turn form responses into deals'}
        </h2>
        {step.at === 'asking' && <p className="cp-consent__text">Asking Hyperfeed Forms which form this is…</p>}
        {step.at === 'nobody' && (
          <p className="cp-consent__text" role="alert">
            Hyperfeed Forms did not answer. Keep its page open, and choose Connect there again.
          </p>
        )}
        {none && !error && (
          <p className="cp-consent__text">
            You have no pipeline in the organization this form is in. Add one there, then connect again.
          </p>
        )}
        {step.at === 'choose' && !none && (
          <>
            <p className="cp-consent__text">
              Responses to {form ? <strong>{form}</strong> : 'the form'} can become a contact and a deal here, made in your
              name, with this page closed too. This connects the whole forms workspace
              {step.asked.offer.name ? <> <strong>{step.asked.offer.name}</strong></> : null}: whoever edits a form there can have it add
              deals here too. You can stop it in the pipeline&apos;s settings.
            </p>
            <label className="cp-consent__field">
              Pipeline
              <select value={pipeline} onChange={(e) => setPipeline(e.target.value)} disabled={busy}>
                {step.pipelines.map((p) => (
                  <option key={p.contextId} value={p.contextId}>
                    {p.name || 'Pipeline'}
                  </option>
                ))}
              </select>
            </label>
            <label className="cp-consent__field">
              New deals start in
              <select value={stage} onChange={(e) => setStage(e.target.value)} disabled={busy || !stages}>
                {(stages ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {step.at === 'done' && (
          <p className="cp-consent__text">
            Its responses can now become deals in {step.pipeline ? <strong>{step.pipeline}</strong> : 'this pipeline'}. Finish in
            Hyperfeed Forms: check which question fills what.
          </p>
        )}
        {error && (
          <p className="cp-connect__error" role="alert">
            {error}
          </p>
        )}
        <div className="cp-consent__actions">
          {step.at !== 'done' && (
            <button type="button" className="cp-consent__secondary" onClick={onClose} disabled={busy}>
              Not now
            </button>
          )}
          {step.at === 'choose' && !none && (
            <button
              type="button"
              className="cp-consent__primary"
              data-testid="forms-connect-confirm"
              disabled={busy || !stage}
              onClick={() => void connect(step.asked, step.pipelines)}
            >
              {busy ? 'Connecting…' : 'Connect'}
            </button>
          )}
          {step.at === 'done' && (
            <button
              type="button"
              className="cp-consent__primary"
              data-testid="forms-connect-done"
              onClick={() => {
                onClose();
                // Forms opened this tab, so the browser lets it close itself.
                window.close();
              }}
            >
              Back to Hyperfeed Forms
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
