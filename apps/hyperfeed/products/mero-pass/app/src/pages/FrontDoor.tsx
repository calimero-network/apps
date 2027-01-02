import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { HyperfeedDoor, signInAsked } from '@calimero-apps/passkey';

import { useCalimero } from '../calimero';
import SignInDialog from '../components/SignInDialog';
import { PACKAGE } from '../lib/meroPass';

/** Signed out: Hyperfeed's front door, or the passkey sign-in where they came to sign in here. */
export default function FrontDoor() {
  const { status, target, client } = useCalimero();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const [signingIn, setSigningIn] = useState(signInAsked);
  return (
    <>
      <HyperfeedDoor
        name="Pass"
        package={PACKAGE}
        status={status}
        target={target}
        client={client}
        signingIn={signingIn}
        onSignIn={() => setSigningIn(true)}
        at={from}
        env={import.meta.env}
      />
      <SignInDialog open={signingIn} onClose={() => setSigningIn(false)} />
    </>
  );
}
