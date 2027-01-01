import { createSessionContext } from '@calimero-apps/passkey';

import { APP_PACKAGE } from './config';
import { defaultDeps, useSession } from './session';

export type { SignedIn } from '@calimero-apps/passkey';

/** One connection (merod local in dev, the Cloud cluster in production), shared with every screen. */
export const { SessionProvider, useSessionApi, useMaybeSignedIn, useSignedIn } = createSessionContext({
  appPackage: APP_PACKAGE,
  defaultDeps,
  useSession,
});
