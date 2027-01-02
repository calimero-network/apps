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
  onAdd: (name: string) => Promise<string | null>;
  /** The release is still being read: nothing is created yet. */
  releasePending?: boolean;
  onClose: () => void;
}

/** New desk: another inbox in the same organization, say for a second product or a language. */
export default function AddDeskDialog({ onAdd, releasePending = false, onClose }: Props) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const canSubmit = !!name.trim() && !busy && !releasePending;
  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const id = await onAdd(name.trim());
      if (!id) { setError('Could not create the desk. Try again.'); return; }
      onClose();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay onClick={() => !busy && onClose()}>
      <Dialog onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="desk-add-title">
        <Close onClick={() => !busy && onClose()} aria-label="Close">×</Close>
        <h3 id="desk-add-title">New desk</h3>
        <p className="sub">
          A desk is one inbox with its own widget, knowledge base and settings: say one per product or
          language. Everyone in the organization works it.
        </p>
        <Field>
          <label htmlFor="desk-add-name">Desk name</label>
          <input
            id="desk-add-name"
            data-testid="desk-add-name"
            autoFocus
            value={name}
            onChange={(e) => { setName(e.target.value); setError(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
            placeholder="e.g. Billing"
            disabled={busy}
          />
        </Field>
        {error && <ErrorLine>{error}</ErrorLine>}
        {releasePending && <p className="sub" data-testid="release-checking">{CHECKING_RELEASE}</p>}
        <Actions>
          <SecondaryBtn onClick={onClose} disabled={busy}>Cancel</SecondaryBtn>
          <PrimaryBtn data-testid="desk-add-submit" onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? <Spin /> : 'Create desk'}
          </PrimaryBtn>
        </Actions>
      </Dialog>
    </Overlay>
  );
}
