// The files and links kept in a folder itself, beside its documents, and what
// can be done with them. The list is read again whenever anyone in the folder changes it.

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { classifyError } from '@/calimero/errors';
import { useMero } from '@/calimero/react';
import type { FolderFileView, MeroDocsClient } from '@/generated/client';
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
  /** Adds `url`; `embed` is the place for the sheet or the board it goes to. */
  addLink: (link: { url: string; name: string; embed: string | null }) => Promise<void>;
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

/** Whether `data` says that what one of `files` shows changed. */
const showsChanged = (files: FolderFile[], data: unknown) =>
  files.some((f) => f.embed && changesEmbed(data, f.embed));

export function useFolderFiles(
  contextId: string | null,
  client: MeroDocsClient | null,
): FolderFiles {
  const { admin } = useMero();
  const [files, setFiles] = useState<FolderFile[]>([]);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0); // only the newest read's answer is shown
  const listing = useRef<FolderFile[]>([]);
  // What was said while the list was being read: it may be of a link only that answer has.
  const heard = useRef<unknown[] | null>(null);

  const refetch = useCallback(async () => {
    if (!client) return;
    const mine = ++asked.current;
    try {
      for (let stale = true; stale; ) {
        const during: unknown[] = (heard.current = []);
        const listed = await client.listFolderFiles();
        if (mine !== asked.current) return;
        listing.current = listed;
        setFiles(listed);
        stale = during.some((data) => showsChanged(listed, data));
      }
      heard.current = null;
      setFailed(false);
    } catch (cause) {
      if (mine !== asked.current) return;
      heard.current = null;
      console.warn('[files] folder list failed', cause);
      setFailed(true);
    }
  }, [client]);

  useEffect(() => {
    listing.current = [];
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
      if (showsChanged(listing.current, event.data)) void refetch();
      else heard.current?.push(event.data);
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
    (link) => change((c) => c.addFolderLink(link)),
    [change],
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
