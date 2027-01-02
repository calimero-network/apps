import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';

import { SIGN_IN_ROUTE } from '../config';
import { useSessionApi } from '../sessionContext';
import { clearPersistedSelection } from '../hooks/workspacePersistence';

/**
 * Forget the organization and desk selection, then end the session. In that order, so
 * nothing re-enters the old desk on the way out.
 */
export function signOut(logout: () => void): void {
  clearPersistedSelection();
  logout();
}

/** Sign out (the node revokes the session) and land on the front door. */
export function useSignOut(): () => void {
  const { api } = useSessionApi();
  const navigate = useNavigate();
  return useCallback(() => {
    signOut(() => void api.signOut());
    navigate(SIGN_IN_ROUTE, { replace: true });
  }, [api, navigate]);
}
