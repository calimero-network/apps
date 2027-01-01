import React, { useEffect } from 'react';
import { SignInPanel, type SessionApi } from '@calimero-apps/passkey';
import '@calimero-apps/passkey/passkey.css';

import { Overlay, Dialog, Close } from './modalKit';

/** An app's words and classes for the shared sign-in and invitation screens. */
export type Onboarding = Omit<React.ComponentProps<typeof SignInPanel>, 'api' | 'titleId'>;

/** The front door's sign-in popup. Its body is `SignInPanel`, shared with the invitation page. */
export function SignInModal({ api, onboarding, onClose }: {
  api: SessionApi;
  onboarding: Onboarding;
  onClose: () => void;
}): React.ReactElement {
  useEffect(() => {
    if (api.session.status === 'signed-in') onClose();
  }, [api.session.status, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !api.busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [api.busy, onClose]);

  return (
    <Overlay onClick={() => !api.busy && onClose()}>
      <Dialog onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="signin-title">
        <Close onClick={() => !api.busy && onClose()} aria-label="Close">×</Close>
        <SignInPanel {...onboarding} api={api} titleId="signin-title" />
      </Dialog>
    </Overlay>
  );
}
