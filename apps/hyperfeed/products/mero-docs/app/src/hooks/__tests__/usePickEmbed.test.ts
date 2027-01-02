// Picking something of another app for the document, up to the block going in.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { BlockNoteEditor } from '@blocknote/core';
import { schema } from '@/components/editor/blocknote/schema';
import { usePickEmbed } from '../usePickEmbed';

const SHEETS = 'http://sheets.test';
const EMBED = `embed-${'0f'.repeat(24)}`;
const mero = { session: { status: 'signed-in', target: null } };
const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/calimero/react', () => ({ useMero: () => mero }));
vi.mock('sonner', () => ({ toast: { error: toastError } }));

const PAGES = { sheet: `${SHEETS}/` };
const newEmbed = vi.fn();
const client = { newEmbed };
let popup: { closed: boolean; close: () => void; postMessage: ReturnType<typeof vi.fn> };

function mount() {
  const editor = BlockNoteEditor.create({ schema });
  editor.mount(document.body.appendChild(document.createElement('div')));
  editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'Costs' }, { type: 'paragraph', content: 'End' }]);
  editor.setTextCursorPosition(editor.document[0].id, 'end');
  const { result } = renderHook(() =>
    usePickEmbed({ editor, client, docs: 'docs-1', org: 'org-1', title: 'Plan', pages: PAGES }),
  );
  return { editor, picker: result.current! };
}
const says = (data: object, origin = SHEETS) =>
  window.dispatchEvent(new MessageEvent('message', { origin, source: popup as never, data }));
const kinds = (editor: ReturnType<typeof mount>['editor']) => editor.document.map((b) => b.type);

beforeEach(() => {
  vi.stubEnv('VITE_CALIMERO_APP_ORIGINS', JSON.stringify({ 'com.calimero.mero-sheets': SHEETS }));
  popup = { closed: false, close: vi.fn(), postMessage: vi.fn() };
  vi.spyOn(window, 'open').mockImplementation(() => popup as never);
  newEmbed.mockResolvedValue(EMBED);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  toastError.mockReset();
  newEmbed.mockReset();
});

describe('usePickEmbed', () => {
  it('offers only the apps this cluster has, and puts the block where it was asked for', async () => {
    const { editor, picker } = mount();
    expect(picker.kinds).toEqual(['sheet']);
    picker.pick('sheet');
    expect(window.open).toHaveBeenCalledWith(`${SHEETS}/#show-in-docs`, '_blank');
    editor.setTextCursorPosition(editor.document[1].id, 'end');
    await vi.waitFor(() => {
      says({ type: 'calimero:embed-hello' });
      expect(popup.postMessage).toHaveBeenCalledWith(
        { type: 'calimero:embed-offer', docs: 'docs-1', embed: EMBED, org: 'org-1', document: 'Plan' },
        SHEETS,
      );
    });
    expect(kinds(editor)).toEqual(['paragraph', 'paragraph']);
    says({ type: 'calimero:embed-done', name: 'Budget' }, 'http://elsewhere.test');
    expect(kinds(editor)).toEqual(['paragraph', 'paragraph']);
    says({ type: 'calimero:embed-done', name: 'Budget' });
    expect(kinds(editor)).toEqual(['paragraph', 'embed', 'paragraph']);
    expect(editor.document[1].props).toMatchObject({ embed: EMBED });
  });

  it('leaves the document alone once the page was closed with nothing picked', async () => {
    vi.useFakeTimers();
    const { editor, picker } = mount();
    picker.pick('sheet');
    await vi.advanceTimersByTimeAsync(0);
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(1_000);
    says({ type: 'calimero:embed-done', name: 'Budget' });
    expect(kinds(editor)).toEqual(['paragraph', 'paragraph']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('says when the browser blocked the page, and closes it when there is no place for one', async () => {
    const { picker } = mount();
    vi.mocked(window.open).mockReturnValueOnce(null);
    picker.pick('sheet');
    expect(toastError.mock.calls[0][0]).toContain('blocked Hyperfeed Sheets');
    expect(newEmbed).not.toHaveBeenCalled();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    newEmbed.mockRejectedValue(new Error('down'));
    picker.pick('sheet');
    await vi.waitFor(() => expect(popup.close).toHaveBeenCalled());
  });
});
