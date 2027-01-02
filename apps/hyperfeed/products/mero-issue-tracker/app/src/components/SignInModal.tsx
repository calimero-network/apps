import { SignInModal as Modal } from '@calimero-apps/workspace';

import { ONBOARDING } from '../session';
import { useSessionApi } from '../sessionContext';

/** The front door's sign-in popup. */
export default function SignInModal({ onClose }: { onClose: () => void }) {
  return <Modal api={useSessionApi().api} onboarding={ONBOARDING} onClose={onClose} />;
}
