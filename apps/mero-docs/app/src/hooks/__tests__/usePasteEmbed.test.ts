// A link copied in another app, pasted on a line of its own: the link, then the live view.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { BlockNoteEditor } from '@blocknote/core';
import { schema, type DriveEditor } from '@/components/editor/blocknote/schema';
import { usePasteEmbed } from '../usePasteEmbed';

const SHEETS = 'http://sheets.test';
const TICKET = '0f'.repeat(24);
const PLAIN = `${SHEETS}/?open=book-1&item=s1%3A0%3A0`;
const LINK = `${PLAIN}#show-ticket=${TICKET}`;
const EMBED = `embed-${'0a'.repeat(24)}`;
const mero = { session: { status: 'signed-in', target: null } };
const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/calimero/react', () => ({ useMero: () => mero }));
vi.mock('sonner', () => ({ toast: { error: toastError } }));

const embedLink = vi.fn();
const client = { embedLink };

function mount(first = '') {
  const editor = BlockNoteEditor.create({ schema }) as unknown as DriveEditor;
  editor.mount(document.body.appendChild(document.createElement('div')));
  editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: first }, { type: 'paragraph', content: 'End' }]);
  editor.setTextCursorPosition(editor.document[0].id, 'end');
  const { result } = renderHook(() => usePasteEmbed(editor, client, 'Plan'));
  return { editor, paste: result.current! };
}
const kinds = (editor: DriveEditor) => editor.document.map((b) => b.type);
/** The address the first line holds, once it holds only a link. */
const linkIn = (editor: DriveEditor) => {
  const content = editor.document[0].content as { type: string; href?: string; content?: { text: string }[] }[];
  return content.length === 1 && content[0].type === 'link' ? [content[0].href, content[0].content![0].text] : null;
};

beforeEach(() => {
  vi.stubEnv('VITE_CALIMERO_APP_ORIGINS', JSON.stringify({ 'com.calimero.mero-sheets': SHEETS }));
  vi.useFakeTimers();
  embedLink.mockResolvedValue(EMBED);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  toastError.mockReset();
  embedLink.mockReset();
});

describe('usePasteEmbed', () => {
  it('makes the live view at once, and undo turns it back into the plain link', async () => {
    const { editor, paste } = mount();
    expect(paste(` ${LINK}\n`)).toBe(true);
    expect(linkIn(editor)).toEqual([PLAIN, PLAIN]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(embedLink).toHaveBeenCalledExactlyOnceWith({ source: 'book-1', ticket: TICKET, place: 'Plan' });
    expect(kinds(editor)).toEqual(['embed', 'paragraph']);
    expect(editor.document[0].props).toMatchObject({ embed: EMBED, link: PLAIN });
    editor.undo();
    expect(linkIn(editor)).toEqual([PLAIN, PLAIN]);
  });

  it('leaves the cursor on a line of text, not on the view below it', async () => {
    const { editor, paste } = mount();
    editor.replaceBlocks([editor.document[1]], [{ type: 'embed', props: { embed: 'below' } }]);
    editor.setTextCursorPosition(editor.document[0].id, 'end');
    paste(LINK);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(kinds(editor).slice(0, 3)).toEqual(['embed', 'paragraph', 'embed']);
    expect(editor.getTextCursorPosition().block.id).toBe(editor.document[1].id);
  });

  it('leaves what is not one such link on an empty line to the editor', () => {
    for (const [line, text] of [
      ['See ', LINK],
      ['', PLAIN],
      ['', `${LINK} please`],
      ['', LINK.replace(SHEETS, 'http://elsewhere.test')],
    ]) {
      const { editor, paste } = mount(line);
      expect(paste(text)).toBe(false);
      expect(kinds(editor)).toEqual(['paragraph', 'paragraph']);
    }
    expect(embedLink).not.toHaveBeenCalled();
  });

  it('keeps the plain link, and says why, when it can not be shown here', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    embedLink.mockRejectedValue(new Error('that app is not in this organization'));
    const { editor, paste } = mount();
    paste(LINK);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(linkIn(editor)).toEqual([PLAIN, PLAIN]);
    expect(toastError.mock.calls[0][0]).toContain('Hyperfeed Sheets');
  });

  it('leaves a line someone went on typing in as they have it', async () => {
    const { editor, paste } = mount();
    paste(LINK);
    editor.insertInlineContent(' is the budget');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(kinds(editor)).toEqual(['paragraph', 'paragraph']);
  });
});
