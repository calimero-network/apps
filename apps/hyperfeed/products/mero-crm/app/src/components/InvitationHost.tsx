import type { ReactNode } from 'react';
import { InvitationHost as Host } from '@calimero-apps/workspace';

import { PRODUCT_NAME } from '../config';
import { announceJoined } from '../hooks/workspacePersistence';
import { ONBOARDING, takeJoinedLanding } from '../session';
import { useSessionApi } from '../sessionContext';
import { inviteRoute, invites } from '../workspaces';
import AliasGate from './AliasGate';

/** The invitation screens, in place of the routes while an invitation is pending. */
export default function InvitationHost({ children }: { children: ReactNode }) {
  const { api, deps } = useSessionApi();
  return (
    <Host
      productName={PRODUCT_NAME}
      api={api}
      passkey={deps.passkey}
      onboarding={ONBOARDING}
      invites={invites}
      inviteRoute={inviteRoute}
      announceJoined={announceJoined}
      takeJoinedLanding={takeJoinedLanding}
      NameGate={AliasGate}
    >
      {children}
    </Host>
  );
}
