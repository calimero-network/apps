import { HyperfeedDoor } from '@calimero-apps/passkey';
import { PACKAGE_NAME } from '../constants/config';
import { useCalimero } from '../lib/useCalimero';
import { useSessionApi } from '../sessionContext';

/**
 * What a signed-out visitor sees on any app route: Hyperfeed's front door, or
 * the passkey sign-in where they came to sign in here. Rendered in place of
 * the page, so the address stays the one they asked for (see `src/routes.ts`).
 */
export default function ConnectGate() {
  const { login } = useCalimero();
  const { api, signInOpen } = useSessionApi();
  const { session } = api;
  return (
    <HyperfeedDoor
      name="Sign"
      package={PACKAGE_NAME}
      status={session.status}
      target={session.status === 'signed-out' ? session.target : null}
      client={session.status === 'signed-out' ? session.client : null}
      signingIn={signInOpen}
      onSignIn={login}
      env={import.meta.env}
    />
  );
}
