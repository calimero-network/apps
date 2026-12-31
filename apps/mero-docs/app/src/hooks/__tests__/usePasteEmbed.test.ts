// The address of a sheet, pasted on a line of its own: the link, then the live view the other app's page sends.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { BlockNoteEditor } from '@blocknote/core';
import { schema, type DriveEditor } from '@/components/editor/blocknote/schema';
import { ANSWER_MS, useShowing } from '@/lib/showPlace';
import { usePasteEmbed } from '../usePasteEmbed';
import { useShowPlace } from '../useShowPlace';

const SHEETS = 'http://sheets.test';
const LINK = `${SHEETS}/mero-sheets/book-1/s1?range=A1:B2`;
const mero = { session: { status: 'signed-in', target: null } };
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));
vi.mock('@/calimero/react', () => ({ useMero: () => mero }));
vi.mock('sonner', () => ({ toast }));

let minted = 0;
const EMBED = () => `embed-${String(minted).padStart(48, '0')}`; // each test its own, as the page keeps them
const newEmbed = vi.fn();
const client = { newEmbed };
const popup = { closed: false, close: vi.fn(), postMessage: vi.fn() };
const open = vi.fn();

function mount(first = '') {
  const editor = BlockNoteEditor.create({ schema }) as unknown as DriveEditor;
  editor.mount(document.body.appendChild(document.createElement('div')));
  editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: first }, { type: 'paragraph', content: 'End' }]);
  editor.setTextCursorPosition(editor.document[0].id, 'end');
  const { result } = renderHook(() => {
    const places = useShowPlace({ client, docs: 'docs-1', org: 'org-1', title: 'Plan', where: 'document' });
    return { places, paste: usePasteEmbed(editor, places), showing: useShowing(EMBED()) };
  });
  return { editor, result, paste: (text: string) => result.current.paste!(text) };
}
const kinds = (editor: DriveEditor) => editor.document.map((b) => b.type);
/** The address the first line holds, once it holds only a link. */
const linkIn = (editor: DriveEditor) => {
  const content = editor.document[0].content as { type: string; href?: string; content?: { text: string }[] }[];
  return content.length === 1 && content[0].type === 'link' ? [content[0].href, content[0].content![0].text] : null;
};
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** The other app's page says `data`, from `origin`. */
const says = (data: object, origin = SHEETS, source: unknown = popup) =>
  act(async () => void window.dispatchEvent(new MessageEvent('message', { origin, source: source as never, data })));
const done = (said: object) => ({ type: 'calimero:embed-done', ...said });

beforeEach(() => {
  minted++;
  vi.stubEnv('VITE_CALIMERO_APP_ORIGINS', JSON.stringify({ 'com.calimero.mero-sheets': SHEETS }));
  vi.stubGlobal('open', open);
  vi.useFakeTimers();
  newEmbed.mockResolvedValue(EMBED());
  open.mockReturnValue(popup);
  popup.closed = false;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const mock of [toast, toast.error, newEmbed, open, popup.postMessage, popup.close]) mock.mockReset();
});

describe('usePasteEmbed', () => {
  it('opens the sheet within the paste, asks its page for that place, and says once who sees it', async () => {
    const { editor, paste, result } = mount();
    expect(paste(` ${LINK}\n`)).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith(`${LINK}#show-in-docs`, '_blank', expect.stringContaining('popup'));
    expect(linkIn(editor)).toEqual([LINK, LINK]);
    await wait(1_000);
    expect(newEmbed).toHaveBeenCalledExactlyOnceWith({ source: 'book-1' });
    expect(kinds(editor)).toEqual(['embed', 'paragraph']);
    expect(editor.document[0].props).toMatchObject({ embed: EMBED(), link: LINK });
    expect(result.current.showing).toEqual({ state: 'asking', app: 'Hyperfeed Sheets' });

    // Only the window it opened, on that app's origin, hears of the place.
    await says({ type: 'calimero:embed-hello' }, 'http://evil.test');
    await says({ type: 'calimero:embed-hello' }, SHEETS, window);
    expect(popup.postMessage).not.toHaveBeenCalled();
    await says({ type: 'calimero:embed-hello' });
    const offer = { docs: 'docs-1', embed: EMBED(), org: 'org-1', document: 'Plan', at: 'book-1/s1/A1:B2' };
    expect(popup.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'calimero:embed-offer', ...offer }, SHEETS);

    await says(done({ name: 'Budget' }));
    await says(done({ name: 'Budget' }));
    await wait(5_000); // while the page reads what was sent
    expect(result.current.showing).toBeUndefined();
    expect(toast).toHaveBeenCalledExactlyOnceWith('Budget is shown live', {
      description: 'Everyone who can open this document sees it.',
    });
  });

  it('is turned back into the plain link by undo, and then says nothing', async () => {
    const { editor, paste } = mount();
    paste(LINK);
    await wait(1_000);
    editor.undo();
    expect(linkIn(editor)).toEqual([LINK, LINK]);
    await says(done({ name: 'Budget' }));
    expect(toast).not.toHaveBeenCalled();
  });

  it('leaves the cursor on a line of text, not on the view below it', async () => {
    const { editor, paste } = mount();
    editor.replaceBlocks([editor.document[1]], [{ type: 'embed', props: { embed: 'below' } }]);
    editor.setTextCursorPosition(editor.document[0].id, 'end');
    paste(LINK);
    await wait(1_000);
    expect(kinds(editor).slice(0, 3)).toEqual(['embed', 'paragraph', 'embed']);
    expect(editor.getTextCursorPosition().block.id).toBe(editor.document[1].id);
  });

  it('leaves what is not one such address on an empty line to the editor', () => {
    for (const [line, text] of [
      ['See ', LINK],
      ['', `${LINK} please`],
      ['', `${SHEETS}/mero-sheets`],
      ['', LINK.replace(SHEETS, 'http://elsewhere.test')],
    ]) {
      const { editor, paste } = mount(line);
      expect(paste(text)).toBe(false);
      expect(kinds(editor)).toEqual(['paragraph', 'paragraph']);
    }
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps why nothing came: refused there, closed, or no answer', async () => {
    const why = (result: ReturnType<typeof mount>['result']) =>
      result.current.showing?.state === 'failed' ? result.current.showing.why : null;
    const refused = mount();
    refused.paste(LINK);
    await wait(1_000);
    await says(done({ failed: 'You can only view this spreadsheet.' }));
    expect(why(refused.result)).toBe('You can only view this spreadsheet.');

    // Asked again, it goes to the same place.
    const { places } = refused.result.current;
    await act(async () => void (await places!.show(places!.find(LINK)!, { embed: EMBED() })));
    expect(newEmbed).toHaveBeenCalledTimes(1);
    popup.closed = true;
    await wait(1_000);
    expect(why(refused.result)).toMatch(/was closed before/);

    popup.closed = false;
    await act(async () => void (await places!.show(places!.find(LINK)!, { embed: EMBED() })));
    await wait(ANSWER_MS);
    expect(why(refused.result)).toMatch(/did not answer/);
    expect(popup.close).toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('offers a click where the browser opens no window', async () => {
    open.mockReturnValue(null);
    const { editor, paste, result } = mount();
    paste(LINK);
    await wait(1_000);
    expect(kinds(editor)).toEqual(['embed', 'paragraph']);
    expect(result.current.showing).toEqual({ state: 'blocked', app: 'Hyperfeed Sheets' });
  });

  it('keeps the plain link, closes the window and says so, when there is no place for it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    newEmbed.mockRejectedValue(new Error('offline'));
    const { editor, paste } = mount();
    paste(LINK);
    await wait(1_000);
    expect(linkIn(editor)).toEqual([LINK, LINK]);
    expect(popup.close).toHaveBeenCalled();
    expect(toast.error.mock.calls[0][0]).toContain('Hyperfeed Sheets');
  });

  it('leaves a line someone went on typing in as they have it', async () => {
    const { editor, paste } = mount();
    paste(LINK);
    editor.insertInlineContent(' is the budget');
    await wait(1_000);
    expect(kinds(editor)).toEqual(['paragraph', 'paragraph']);
  });
});
