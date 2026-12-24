import { type ReactNode } from 'react';
import {
  FeedConnect,
  FeedConnectSignIn,
  useFeedConnectPending,
} from '@calimero-apps/passkey';
import '@calimero-apps/passkey/passkey.css';

import { useCalimero } from '../calimero';
import { useFeedApp } from '../lib/feed';
import SignInPanel from './SignInPanel';

/** In a tab Hyperfeed opened: sign in, then connect your vaults to your feed. Any other tab is just `children`. */
export default function FeedLink({ children }: { children: ReactNode }) {
  const { target, isAuthenticated, isLoading } = useCalimero();
  const [pending, notNow] = useFeedConnectPending();
  const feed = useFeedApp();
  if (pending && !isLoading && !isAuthenticated) {
    return (
      <FeedConnectSignIn appName="Pass" onNotNow={notNow}>
        <SignInPanel />
      </FeedConnectSignIn>
    );
  }
  return (
    <>
      {feed && (
        <FeedConnect
          {...feed}
          target={target}
          appName="Pass"
          noun={['vault', 'vaults']}
          env={import.meta.env}
        />
      )}
      {children}
    </>
  );
}
