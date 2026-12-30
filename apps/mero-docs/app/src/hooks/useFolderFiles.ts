// The files and links kept in a folder itself, beside its documents, and what
// can be done with them. The list is read again whenever anyone in the folder changes it.

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { classifyError } from '@/calimero/errors';
import { useMero } from '@/calimero/react';
import type { FolderFileView, MeroDocsClient } from '@/generated/client';
import { plainLink, readShownLink } from '@/lib/embeds';
import { MAX_FILE_BYTES } from '@/lib/files';
import { changesEmbed, changesFolderFiles } from '@/lib/rich/events';
import {
  FILE_EMPTY,
  FILE_SIZE_REFUSED,
  FILE_UNREADABLE,
  UPLOAD_DENIED,
  UPLOAD_FAILED,
} from './useAddFiles';
import { useContextEvents } from './useContextEvents';

export type FolderFile = FolderFileView;

export interface FolderFiles {
  files: FolderFile[];
  /** The list could not be read, and `files` may be out of date. */
  failed: boolean;
  refetch: () => Promise<void>;
  add: (picked: File[]) => Promise<void>;
  /** Adds `url`; a link copied in Hyperfeed Sheets or Design is shown to whoever opens the folder, named `place` there. */
  addLink: (link: { url: string; name: string; place: string }) => Promise<void>;
  rename: (id: string, name: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

/** Why `file` can't be stored, or null when it can. */
async function refusal(file: File): Promise<string | null> {
  if (file.size > MAX_FILE_BYTES) return FILE_SIZE_REFUSED;
  try {
    await file.slice(0, 1).arrayBuffer(); // a dropped folder looks like a file until it is read
  } catch {
    return FILE_UNREADABLE;
  }
  return file.size === 0 ? FILE_EMPTY : null;
}

export function useFolderFiles(
  contextId: string | null,
  client: MeroDocsClient | null,
): FolderFiles {
  const { admin, session } = useMero();
  const target = session.status === 'signed-in' ? session.target : null;
  const [files, setFiles] = useState<FolderFile[]>([]);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0); // only the newest read's answer is shown

  const refetch = useCallback(async () => {
    if (!client) return;
    const mine = ++asked.current;
    try {
      const listed = await client.listFolderFiles();
      if (mine !== asked.current) return;
      setFiles(listed);
      setFailed(false);
    } catch (cause) {
      if (mine !== asked.current) return;
      console.warn('[files] folder list failed', cause);
      setFailed(true);
    }
  }, [client]);

  useEffect(() => {
    setFiles([]);
    setFailed(false);
    void refetch();
    return () => {
      asked.current += 1;
    };
  }, [refetch]);

  useContextEvents(
    contextId,
    (_id, event) => {
      // No event: the stream was reconnected, and a change may have been missed.
      if (!event || changesFolderFiles(event.data)) return void refetch();
      // A link nobody named has the name of what it shows.
      if (files.some((f) => f.embed && changesEmbed(event.data, f.embed))) void refetch();
    },
    { strict: true },
  );

  const add = useCallback(
    async (picked: File[]) => {
      for (const file of picked) {
        const title = `Couldn't add ${file.name}`;
        const refused = await refusal(file);
        if (refused) {
          toast.error(title, { description: refused });
          continue;
        }
        const id = toast.loading(`Adding ${file.name}…`);
        try {
          if (!admin || !contextId) throw new Error('not connected to the folder yet');
          await admin.uploadFolderFile({ data: file, name: file.name, contextId });
          toast.dismiss(id);
        } catch (cause) {
          console.warn('[files] upload failed', cause);
          const denied = classifyError(cause).kind === 'forbidden';
          toast.error(title, { id, description: denied ? UPLOAD_DENIED : UPLOAD_FAILED });
        }
        await refetch();
      }
    },
    [admin, contextId, refetch],
  );

  const change = useCallback(
    async (write: (c: MeroDocsClient) => Promise<unknown>) => {
      if (!client) throw new Error('not connected to the folder yet');
      await write(client);
      await refetch();
    },
    [client, refetch],
  );
  const addLink = useCallback<FolderFiles['addLink']>(
    ({ url, name, place }) => {
      const shown = readShownLink(url, target)?.link;
      return change((c) =>
        c.addFolderLink({
          url: plainLink(url),
          name,
          source: shown?.app ?? null,
          ticket: shown?.ticket ?? null,
          place: shown ? place : null,
        }),
      );
    },
    [change, target],
  );
  const rename = useCallback(
    (id: string, name: string) => change((c) => c.renameFolderFile({ id, name })),
    [change],
  );
  const remove = useCallback(
    (id: string) => change((c) => c.deleteFolderFile({ id })),
    [change],
  );

  return { files, failed, refetch, add, addLink, rename, remove };
}
