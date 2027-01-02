import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@calimero-network/mero-design';

import {
  Actions,
  Close,
  Dialog,
  ErrorLine,
  Field,
  Overlay,
  PrimaryBtn,
  SecondaryBtn,
} from '@calimero-apps/workspace';
import { APP_ROUTE } from '../../config';
import { useDesk } from '../../desk/DeskProvider';
import { IconX } from '../../components/icons';

/** New ticket: for a customer who reached you another way (phone, email). It lands in the inbox like any other. */
export default function NewTicketModal({ onClose }: { onClose: () => void }): React.ReactElement {
  const { be, refresh } = useDesk();
  const toast = useToast();
  const navigate = useNavigate();
  const [f, setF] = useState({ name: '', email: '', subject: '', body: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const id = await be.call<string>('createTicket', f);
      refresh();
      onClose();
      toast.show({ variant: 'success', description: `Ticket #${id} created` });
      navigate(`${APP_ROUTE}/inbox/open/${id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay onClick={onClose}>
      <Dialog role="dialog" aria-modal="true" aria-labelledby="new-ticket-title" onClick={(e) => e.stopPropagation()} as="form" onSubmit={submit} data-testid="new-ticket">
        <Close type="button" aria-label="Close" onClick={onClose}>
          <IconX />
        </Close>
        <h3 id="new-ticket-title">New ticket</h3>
        <p className="sub">For a customer who reached you by phone or email. It lands in the inbox like any other conversation.</p>
        <Field>
          <label htmlFor="nt-name">Customer name</label>
          <input id="nt-name" ref={first} name="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Jane Doe" />
        </Field>
        <Field>
          <label htmlFor="nt-email">Email</label>
          <input id="nt-email" name="email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="jane@example.com" />
        </Field>
        <Field>
          <label htmlFor="nt-subject">Subject</label>
          <input id="nt-subject" name="subject" required value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder="Can't sign in" />
        </Field>
        <Field>
          <label htmlFor="nt-body">What they said</label>
          <textarea id="nt-body" name="body" required rows={5} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
        </Field>
        {error && <ErrorLine>{error}</ErrorLine>}
        <Actions>
          <SecondaryBtn type="button" onClick={onClose}>
            Cancel
          </SecondaryBtn>
          <PrimaryBtn type="submit" disabled={busy}>
            {busy ? 'Creating…' : 'Create ticket'}
          </PrimaryBtn>
        </Actions>
      </Dialog>
    </Overlay>
  );
}
