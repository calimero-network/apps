import { type ReactNode } from 'react';
import { FeedConnect } from '@calimero-apps/passkey';
import '@calimero-apps/passkey/passkey.css';

import { useCalimero } from '../calimero';
import { useFeedApp } from '../lib/feed';

/** In a tab Hyperfeed opened, connects your vaults to your feed; `children` in any. */
export default function FeedLink({ children }: { children: ReactNode }) {
  const { target } = useCalimero();
  const feed = useFeedApp();
  return (
    <>
      {feed && (
        <FeedConnect
          {...feed}
          target={target}
          env={import.meta.env}
        />
      )}
      {children}
    </>
  );
}
