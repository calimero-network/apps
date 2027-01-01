import {
  Overlay,
  Dialog,
  Close,
  Field,
  Actions,
  SecondaryBtn,
  PrimaryBtn,
  ErrorLine,
  Spin,
} from '@calimero-apps/workspace';
import { useEffect, useState } from 'react';
import { describeError } from '@calimero-apps/connect';
import { CHECKING_RELEASE } from '@calimero-apps/passkey';

interface Props {
  onAdd: (name: string, link: string) => Promise<string | null>;
  /** The release is still being read: nothing is created yet. */
  releasePending?: boolean;
  onClose: () => void;
}

/** Adds a project to the open workspace: a name, and a link when it has one. */
export default function AddProjectDialog({ onAdd, releasePending = false, onClose }: Props) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const trimmedUrl = url.trim();
  const urlValid = !trimmedUrl || /^https?:\/\/[^\s/]/.test(trimmedUrl);
  const canSubmit = !!name.trim() && !busy && !releasePending;

  const submit = async () => {
    if (!canSubmit) return;
    if (!urlValid) {
      setError('Start the link with https://');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const ctxId = await onAdd(name.trim(), trimmedUrl);
      if (!ctxId) { setError('Could not add the project. Try again.'); return; }
      onClose();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay onClick={() => !busy && onClose()}>
      <Dialog onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="project-add-title">
        <Close onClick={() => !busy && onClose()} aria-label="Close">×</Close>
        <h3 id="project-add-title">Add a project</h3>
        <p className="sub">Each project keeps its own issues and board.</p>
        <Field>
          <label htmlFor="project-add-name">Name</label>
          <input
            id="project-add-name"
            data-testid="project-add-name"
            autoFocus
            value={name}
            onChange={(e) => { setName(e.target.value); setError(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            placeholder="Website"
            disabled={busy}
          />
        </Field>
        <Field>
          <label htmlFor="project-add-url">Link (optional)</label>
          <input
            id="project-add-url"
            data-testid="project-add-url"
            value={url}
            onChange={(e) => { setUrl(e.target.value); setError(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            placeholder="https://"
            disabled={busy}
          />
        </Field>
        {error && <ErrorLine>{error}</ErrorLine>}
        {releasePending && <p className="sub" data-testid="release-checking">{CHECKING_RELEASE}</p>}
        <Actions>
          <SecondaryBtn onClick={onClose} disabled={busy}>Cancel</SecondaryBtn>
          <PrimaryBtn data-testid="project-add-submit" onClick={submit} disabled={!canSubmit}>
            {busy ? <Spin /> : 'Add project'}
          </PrimaryBtn>
        </Actions>
      </Dialog>
    </Overlay>
  );
}
