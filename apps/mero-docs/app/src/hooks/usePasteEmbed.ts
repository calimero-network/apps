// A link copied in Hyperfeed Sheets or Design, pasted alone on an empty line,
// becomes the live view of what it links to. The link goes in first, as any
// pasted link does, so undo brings it back and a failure leaves it.

import { useMemo } from 'react';
import { toast } from 'sonner';
import { useMero } from '@/calimero/react';
import type { DriveEditor } from '@/components/editor/blocknote/schema';
import type { MeroDocsClient } from '@/lib/docsApi';
import { EMBED_APPS, plainLink, readShownLink } from '@/lib/embeds';
import { resumeTypingAfter } from './useAddFiles';

/** Edits closer together than this are one step of the editor's undo (ProseMirror's `newGroupDelay` is 500). */
const OWN_UNDO_STEP_MS = 600;

/** Takes pasted text when it is such a link; false leaves it to the editor. */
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

export function usePasteEmbed(
  editor: DriveEditor | null,
  client: Pick<MeroDocsClient, 'embedLink'> | null,
  title: string,
): PasteEmbed | undefined {
  const { session } = useMero();
  const target = session.status === 'signed-in' ? session.target : null;
  return useMemo(() => {
    if (!editor || !client) return undefined;

    const show = async (at: string, href: string, found: NonNullable<ReturnType<typeof readShownLink>>) => {
      const undoStep = new Promise((done) => setTimeout(done, OWN_UNDO_STEP_MS));
      try {
        const embed = await client.embedLink({ source: found.link.app, ticket: found.link.ticket, place: title });
        await undoStep;
        const block = editor.getBlock(at);
        if (!block || !holdsOnly(block, href)) return; // they went on typing there: it stays a link
        const here = editor.getTextCursorPosition().block.id === at;
        editor.updateBlock(block, { type: 'embed', props: { embed, link: href } });
        if (here) resumeTypingAfter(editor, at);
      } catch (cause) {
        console.warn('[embeds] link not shown', cause);
        toast.error(`Couldn't show this from ${EMBED_APPS[found.kind]}`, {
          description: 'It stays a link. It can be shown only in the organization it was copied in.',
        });
      }
    };

    return (text) => {
      const found = readShownLink(text, target);
      const { block } = editor.getTextCursorPosition();
      if (!found || !isEmptyLine(block)) return false;
      const href = plainLink(text.trim());
      editor.insertInlineContent([{ type: 'link', href, content: href }], { updateSelection: true });
      void show(block.id, href, found);
      return true;
    };
  }, [editor, client, target, title]);
}
