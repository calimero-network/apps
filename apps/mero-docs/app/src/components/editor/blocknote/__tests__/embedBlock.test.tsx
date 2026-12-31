// An embed as a reader meets it: what the other app sent, and each way there is nothing to show.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import type { SubscriptionEventData } from '@/calimero/react';
import { EmbedPagesContext, FilesContext, ShowPlaceContext } from '../filesContext';
import { contractErrorFixture } from '@/lib/__tests__/contractErrorFixture';
import { schema } from '../schema';

const ID = `embed-${'0f'.repeat(24)}`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const h = vi.hoisted(() => ({ hear: null as null | ((event: unknown) => void) }));
const view = vi.fn();
const getEmbedPicture = vi.fn();
const mero = { client: { apps: { view, call: vi.fn() } }, admin: { getEmbedPicture }, isOnline: true };
vi.mock('@/calimero/react', () => ({
  useMero: () => mero,
  useSubscription: (_ids: string[], handler: (event: unknown) => void) => {
    h.hear = handler;
  },
}));

const SHEET = {
  id: ID, state: 'live', kind: 'sheet', source: 'book-1', name: 'Budget', item: 's1:0:0',
  rows: [['Rent', '$1,200.00']], picture: null, updatedAt: String(Date.now()),
};
const answers = (result: unknown) => view.mockResolvedValue({ index: 1, result, events: [] });
const changed = (id: string) =>
  ({ contextId: 'ctx-1', type: 'StateMutation', data: { EmbedChanged: { id } } }) as unknown as SubscriptionEventData;

function Doc({ embed = ID, link = '' }: { embed?: string; link?: string }) {
  const editor = useCreateBlockNote({ schema, initialContent: [{ type: 'embed', props: { embed, link } }] });
  return (
    <FilesContext.Provider value="ctx-1">
      <EmbedPagesContext.Provider value={{ sheet: 'https://sheets.test/', design: 'https://design.test/' }}>
        <BlockNoteView editor={editor} editable={false} />
      </EmbedPagesContext.Provider>
    </FilesContext.Provider>
  );
}

beforeEach(() => {
  view.mockReset();
  getEmbedPicture.mockReset();
  URL.createObjectURL = vi.fn(() => 'blob:board');
  URL.revokeObjectURL = vi.fn();
  document.elementsFromPoint ??= () => [];
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
});

describe('an embed block', () => {
  it('shows a range as the sheet shows it, follows it, and links to it', async () => {
    answers(SHEET);
    render(<Doc />);
    expect(await screen.findByRole('cell', { name: '$1,200.00' })).toBeTruthy();
    expect(screen.getByText(/Hyperfeed Sheets · updated just now/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Budget in Hyperfeed Sheets' }).getAttribute('href')).toBe(
      'https://sheets.test/?open=book-1&item=s1%3A0%3A0',
    );

    answers({ ...SHEET, rows: [['Rent', '$1,300.00']] });
    act(() => h.hear?.(changed('embed-another')));
    expect(view).toHaveBeenCalledTimes(1);
    act(() => h.hear?.(changed(ID)));
    expect(await screen.findByRole('cell', { name: '$1,300.00' })).toBeTruthy();
  });

  it('shows a board as its picture, and only a PNG', async () => {
    answers({ ...SHEET, kind: 'design', source: 'board-1', name: 'Logo', rows: [], picture: 'aa' });
    getEmbedPicture.mockResolvedValue(PNG.buffer);
    render(<Doc />);
    expect((await screen.findByRole('img', { name: 'Logo' })).getAttribute('src')).toBe('blob:board');
    expect(getEmbedPicture).toHaveBeenCalledWith(ID, { contextId: 'ctx-1' });
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://design.test/boards/board-1');
  });

  it('says when the first view has not come, or it was stopped', async () => {
    answers({ ...SHEET, state: 'waiting', kind: '', source: null, name: '', rows: [] });
    const { unmount } = render(<Doc />);
    expect(await screen.findByText(/Waiting for the first view/)).toBeTruthy();
    unmount();
    answers({ ...SHEET, state: 'stopped', rows: [] });
    render(<Doc />);
    expect(await screen.findByText(/Someone stopped it/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('says when it is gone, and asks the node nothing for what is no embed id', async () => {
    view.mockRejectedValue(contractErrorFixture('NotFound', 'embed not found'));
    const { unmount } = render(<Doc />);
    expect(await screen.findByText(/no longer shown here/)).toBeTruthy();
    unmount();
    view.mockClear();
    render(<Doc embed="https://example.com" />);
    expect(await screen.findByText(/no longer shown here/)).toBeTruthy();
    expect(view).not.toHaveBeenCalled();
  });

  it('keeps the address it was pasted as until a view comes, and lets who can edit get it', async () => {
    const link = 'https://sheets.test/mero-sheets/book-1/s1';
    answers({ ...SHEET, state: 'waiting', kind: '', name: '', rows: [] });
    const { unmount } = render(<Doc link={link} />);
    expect(await screen.findByText(/isn't shown live yet/)).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe(link);
    expect(screen.queryByTestId('show-live')).toBeNull();
    unmount();

    const found = { kind: 'sheet' as const, place: { app: 'book-1', item: 's1', range: '' }, href: link };
    const places = { find: () => found, show: vi.fn(async () => ID) };
    render(
      <ShowPlaceContext.Provider value={places}>
        <Doc link={link} />
      </ShowPlaceContext.Provider>,
    );
    fireEvent.click(await screen.findByTestId('show-live'));
    expect(places.show).toHaveBeenCalledExactlyOnceWith(found, { embed: ID });
    answers(SHEET);
    act(() => h.hear?.(changed(ID)));
    expect(await screen.findByRole('cell', { name: '$1,200.00' })).toBeTruthy();
  });

  it('never links to what is not a web address', async () => {
    answers({ ...SHEET, state: 'waiting', kind: '', rows: [] });
    // eslint-disable-next-line no-script-url -- what a hostile document could hold
    render(<Doc link="javascript:alert(1)" />);
    expect(await screen.findByText(/isn't shown live yet/)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
