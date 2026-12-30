// Picked, pasted or dropped files become blocks: a picture an image block, any
// other file a file block. Each is stored as a file of the folder's docs
// instance (`addFile`), then placed. A refused file is a toast and leaves the
// document alone.

import { useCallback } from 'react';
import { useMero } from '@/calimero/react';
import { classifyError } from '@/calimero/errors';
import { toast } from 'sonner';
import { shrinkImage } from '@calimero-apps/image-shrink';
import type { DriveEditor } from '@/components/editor/blocknote/schema';
import { MAX_FILE_BYTES } from '@/lib/files';
import { blobRef, checkImageFile, parseBlobRef } from '@/lib/images';

export const FILE_SIZE_REFUSED = `Files can be up to ${MAX_FILE_BYTES / (1024 * 1024)} MB.`;
export const FILE_EMPTY = 'It has nothing in it.';
export const FILE_UNREADABLE = "It can't be read. A folder can't be added, only the files in it.";
export const UPLOAD_DENIED = "This session can't upload files.";
export const UPLOAD_FAILED = 'Check your connection and try again.';

type Block = DriveEditor['document'][number];
type NewBlock = Parameters<DriveEditor['insertBlocks']>[0][number];

/** Adds `files` as blocks at `near`, the id of the block they were asked from; `keepOriginal` skips shrinking a picture. */
export type AddFiles = (
  files: File[],
  near: string,
  opts?: { keepOriginal?: boolean },
) => Promise<void>;

/** Puts `block` in place of an empty line at `near`, else after it, else at the end. */
export function placeBlock(editor: DriveEditor, near: string, block: NewBlock): string {
  const at: Block | undefined = editor.getBlock(near);
  if (!at) return editor.insertBlocks([block], editor.document[editor.document.length - 1], 'after')[0].id;
  const emptyLine = at.type === 'paragraph' && Array.isArray(at.content) && at.content.length === 0;
  return emptyLine ? editor.updateBlock(at, block).id : editor.insertBlocks([block], at, 'after')[0].id;
}

/** Moves the cursor to the line after `addedId`, adding one when no line of text follows. */
export function resumeTypingAfter(editor: DriveEditor, addedId: string): void {
  const added = editor.getBlock(addedId);
  if (!added) return;
  const below = editor.getNextBlock(added);
  // On a block without text, typing or pasting would replace it.
  const next = Array.isArray(below?.content)
    ? below
    : editor.insertBlocks([{ type: 'paragraph' }], added, 'after')[0];
  editor.setTextCursorPosition(next, 'start');
}

/** What to upload for `file`: a picture the page shows (shrunk unless asked not to), else the file as it is. */
async function prepare(
  file: File,
  keepOriginal: boolean,
): Promise<{ type: 'image' | 'file'; bytes: Blob } | { refused: string }> {
  try {
    const picture = keepOriginal ? file : await shrinkImage(file);
    if ('type' in (await checkImageFile(picture))) return { type: 'image', bytes: picture };
  } catch {
    return { refused: FILE_UNREADABLE };
  }
  if (file.size === 0) return { refused: FILE_EMPTY };
  if (file.size > MAX_FILE_BYTES) return { refused: FILE_SIZE_REFUSED };
  return { type: 'file', bytes: file };
}

export function useAddFiles(editor: DriveEditor | null, contextId: string | null): AddFiles {
  const { admin } = useMero();
  return useCallback(
    async (files, near, { keepOriginal = false } = {}) => {
      if (!editor) return;
      let anchor = near;
      let placed = false;
      for (const file of files) {
        const title = `Couldn't add ${file.name}`;
        const ready = await prepare(file, keepOriginal);
        if ('refused' in ready) {
          toast.error(title, { description: ready.refused });
          continue;
        }
        const id = toast.loading(`Adding ${file.name}…`);
        try {
          if (!admin || !contextId) throw new Error('not connected to the folder yet');
          const { blobId } = await admin.uploadBlob({ data: ready.bytes, contextId });
          const url = blobRef(blobId);
          if (!parseBlobRef(url)) throw new Error(`unusable blob id ${blobId}`);
          anchor = placeBlock(
            editor,
            anchor,
            ready.type === 'image'
              ? { type: 'image', props: { name: file.name, url } }
              : { type: 'file', props: { name: file.name, url, size: file.size } },
          );
          placed = true;
          toast.dismiss(id);
        } catch (cause) {
          console.warn('[files] upload failed', cause);
          const denied = classifyError(cause).kind === 'forbidden';
          toast.error(title, { id, description: denied ? UPLOAD_DENIED : UPLOAD_FAILED });
        }
      }
      if (placed) resumeTypingAfter(editor, anchor);
    },
    [editor, admin, contextId],
  );
}
