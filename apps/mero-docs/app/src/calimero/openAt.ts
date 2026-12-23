/**
 * Opens the place Hyperfeed pointed at (`openAt` in `@calimero-apps/connect`):
 * a folder's instance, and in it the document whose comment was alerted, with
 * its comments showing.
 */
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { openAtPending, takeOpenAt, type OpenAt } from '@calimero-apps/connect';

import { foldersOf } from '@/lib/coreFolders';
import { appPath } from '@/lib/routes';
import { classifyError } from './errors';
import { REGISTRY_APP_KEY } from './orgs';
import { useLive, type Live } from './react';

const GONE = "Couldn't open that document. It may be gone, or you may not have access to it.";
const UNREACHABLE = "Couldn't open that document. Check your connection and try again.";

/** The page of `at`, or `null` when this account has no such folder. */
async function pathOf({ client, admin }: Live, at: OpenAt): Promise<string | null> {
  const { org } = (await client.apps.get({ app: at.app })) as { org?: string | null };
  if (!org) return null;
  const view = await admin.org(org);
  if (view.metadata[REGISTRY_APP_KEY] === at.app) return appPath({ ws: org });
  const folder = foldersOf(view).find((f) => f.context_id === at.app);
  if (!folder) return null;
  return appPath({ ws: org, folder: folder.id, ...(at.item ? { doc: at.item, comments: true } : {}) });
}

/** Once signed in, goes there; when it cannot, says so and stays. */
export function useOpenAt(): void {
  const live = useLive();
  const navigate = useNavigate();
  const started = useRef(false);
  useEffect(() => {
    const at = live && !started.current ? openAtPending() : null;
    if (!live || !at) return;
    started.current = true;
    // Taken only once it is settled: this page may reload meanwhile, onto another release.
    pathOf(live, at)
      .then(
        (path) => {
          takeOpenAt();
          if (path) navigate(path, { replace: true });
          else toast.error(GONE);
        },
        (cause: unknown) => {
          takeOpenAt();
          console.warn('[useOpenAt] could not open', cause);
          const { kind } = classifyError(cause);
          toast.error(kind === 'unreachable' || kind === 'unavailable' ? UNREACHABLE : GONE);
        },
      );
  }, [live, navigate]);
}
