// The address of a sheet or a board, pasted alone on an empty line, becomes its
// live view. The link goes in first, as any pasted link does, so undo brings it
// back and a failure leaves it.

import { useMemo } from 'react';
import { toast } from 'sonner';
import type { DriveEditor } from '@/components/editor/blocknote/schema';
import { EMBED_APPS } from '@/lib/embeds';
import type { FoundPlace } from '@/lib/showPlace';
import { resumeTypingAfter } from './useAddFiles';
import type { ShowPlace } from './useShowPlace';

/** Edits closer together than this are one step of the editor's undo (ProseMirror's `newGroupDelay` is 500). */
const OWN_UNDO_STEP_MS = 600;

/** Takes pasted text when it is such an address; false leaves it to the editor. */
export type PasteEmbed = (text: string) => boolean;

type Block = DriveEditor['document'][number];

const isEmptyLine = (block: Block) =>
  block.type === 'paragraph' && Array.isArray(block.content) && block.content.length === 0;

/** Whether `block` still holds the pasted link and nothing else. */
function holdsOnly(block: Block, href: string): boolean {
  if (block.type !== 'paragraph' || !Array.isArray(block.content) || block.content.length !== 1) return false;
  const [only] = block.content;
  return only.type === 'link' && only.href === href;
}

/** Whether a block of the document shows `embed`. */
function shows(editor: DriveEditor, embed: string): boolean {
  let found = false;
  editor.forEachBlock((block) => {
    found ||= block.type === 'embed' && block.props.embed === embed;
    return !found;
  });
  return found;
}

export function usePasteEmbed(editor: DriveEditor | null, places: ShowPlace | undefined): PasteEmbed | undefined {
  return useMemo(() => {
    if (!editor || !places) return undefined;

    const show = async (at: string, found: FoundPlace) => {
      const undoStep = new Promise((done) => setTimeout(done, OWN_UNDO_STEP_MS));
      try {
        const embed = await places.show(found, { still: (id) => shows(editor, id) });
        await undoStep;
        const block = editor.getBlock(at);
        if (!block || !holdsOnly(block, found.href)) return; // they went on typing there: it stays a link
        const here = editor.getTextCursorPosition().block.id === at;
        editor.updateBlock(block, { type: 'embed', props: { embed, link: found.href } });
        if (here) resumeTypingAfter(editor, at);
      } catch (cause) {
        console.warn('[embeds] address not shown', cause);
        toast.error(`Couldn't show this from ${EMBED_APPS[found.kind]}`, {
          description: 'It stays a link. Check your connection and paste it again.',
        });
      }
    };

    return (text) => {
      const { block } = editor.getTextCursorPosition();
      const found = isEmptyLine(block) ? places.find(text) : null;
      if (!found) return false;
      const { href } = found;
      editor.insertInlineContent([{ type: 'link', href, content: href }], { updateSelection: true });
      void show(block.id, found);
      return true;
    };
  }, [editor, places]);
}
