import { useMemo } from 'react';
import { useSignedIn } from '../sessionContext';
import { MeroBoardClient } from '../generated/client';

/** The typed client for a folder (an app instance id), null when none is open. */
export function useBoardClient(appId: string | null): MeroBoardClient | null {
  const { client, after } = useSignedIn();
  return useMemo(() => (appId ? new MeroBoardClient(client, appId, { after }) : null), [client, appId, after]);
}
