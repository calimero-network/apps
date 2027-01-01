import { useEffect, useState } from 'react';

import { Overlay, Dialog, Close, Field, Actions, SecondaryBtn, PrimaryBtn, ErrorLine, Spin } from './modalKit';

interface SetAliasModalProps {
  /** True for the first-join nudge (softer copy, "Skip" instead of "Cancel"). */
  firstJoin?: boolean;
  onSave: (alias: string) => Promise<void>;
  onClose: () => void;
}

export function SetAliasModal({ firstJoin, onSave, onClose }: SetAliasModalProps) {
  const [alias, setAlias] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !saving) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, onClose]);

  const handleSave = async () => {
    const next = alias.trim();
    if (!next || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(next);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to set alias.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Overlay onClick={() => !saving && onClose()}>
      <Dialog onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="alias-title">
        <Close onClick={() => !saving && onClose()} aria-label="Close">×</Close>

        <h3 id="alias-title">{firstJoin ? 'Welcome - set your alias' : 'Set my alias'}</h3>
        <p className="sub">
          {firstJoin
            ? 'Give teammates a name to see instead of your public key.'
            : 'Choose a name teammates will see instead of your public key.'}
        </p>

        <Field>
          <label htmlFor="alias-input">Alias</label>
          <input
            id="alias-input"
            data-testid="alias-input"
            autoFocus
            value={alias}
            onChange={(e) => { setAlias(e.target.value); setError(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') handleSave(); }}
            placeholder="e.g. ronit"
            disabled={saving}
          />
        </Field>

        {error && <ErrorLine>{error}</ErrorLine>}

        <Actions>
          <SecondaryBtn onClick={onClose} disabled={saving}>{firstJoin ? 'Skip' : 'Cancel'}</SecondaryBtn>
          <PrimaryBtn data-testid="alias-save-btn" onClick={handleSave} disabled={!alias.trim() || saving}>
            {saving ? <Spin /> : 'Save alias'}
          </PrimaryBtn>
        </Actions>
      </Dialog>
    </Overlay>
  );
}
