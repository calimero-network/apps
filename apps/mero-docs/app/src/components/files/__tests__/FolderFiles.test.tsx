// A folder's own files and links as a member meets them, on a fake node that keeps a list.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import type { FolderFileView, MeroDocsClient } from '@/generated/client';
import { useFolderFiles } from '@/hooks/useFolderFiles';
import type { ShowPlace } from '@/hooks/useShowPlace';
import { MAX_FILE_BYTES } from '@/lib/files';
import { FolderFiles } from '../FolderFiles';

const getBlob = vi.fn();
const uploadFolderFile = vi.fn();
const session = { status: 'signed-in', target: null };
const mero = { admin: { getBlob, uploadFolderFile } };
vi.mock('@/calimero/react', () => ({ useMero: () => ({ mero, admin: mero.admin, session }) }));
let deliver: (id?: string, event?: { data: unknown }) => void = () => {};
vi.mock('@/hooks/useContextEvents', () => ({
  useContextEvents: (_id: string, onChange: typeof deliver) => {
    deliver = onChange;
  },
}));
vi.mock('@/components/common/MemberLabel', () => ({
  MemberLabel: ({ memberId }: { memberId: string }) => <span>{memberId}</span>,
}));
const confirm = vi.fn();
vi.mock('@/components/ui/confirm-dialog', () => ({ useConfirm: () => confirm }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), loading: vi.fn(() => 't'), dismiss: vi.fn() } }));
vi.mock('../EmbedDialog', () => ({ default: ({ id, link }: { id: string; link: string }) => <div role="dialog">{`${id} ${link}`}</div> }));
vi.mock('../PdfDialog', () => ({ default: ({ name }: { name: string }) => <div role="dialog">{name}</div> }));

const NOW = 1_800_000_000_000;
let stored: FolderFileView[];
const file = (id: string, name: string, canDelete = true): FolderFileView => ({
  id,
  name,
  file: id.repeat(64).slice(0, 64),
  url: null,
  embed: null,
  shows: '',
  size: '2048',
  addedBy: 'Bob',
  addedAt: String(NOW),
  canDelete,
});
const link = (id: string, name: string, url: string, embed: string | null = null, shows = ''): FolderFileView => ({
  ...file(id, name),
  file: '',
  size: '0',
  url,
  embed,
  shows,
});
const node = {
  addFolderLink: vi.fn(async (args: { url: string; name: string }) => {
    stored = [link('l', args.name || 'Budget', args.url), ...stored];
  }),
  listFolderFiles: vi.fn(async () => [...stored]),
  renameFolderFile: vi.fn(async ({ id, name }: { id: string; name: string }) => {
    stored = stored.map((f) => (f.id === id ? { ...f, name } : f));
  }),
  deleteFolderFile: vi.fn(async ({ id }: { id: string }) => {
    stored = stored.filter((f) => f.id !== id);
  }),
};
const client = node as unknown as MeroDocsClient;

let add: (files: File[]) => Promise<void>;
let addLink: ReturnType<typeof useFolderFiles>['addLink'];
const Where = () => <output>{useLocation().pathname}</output>;
function Folder({ canEdit = true, places }: { canEdit?: boolean; places?: ShowPlace }) {
  const folder = useFolderFiles('ctx-1', client);
  add = folder.add;
  addLink = folder.addLink;
  return (
    <MemoryRouter>
      <FolderFiles folder={folder} contextId="ctx-1" namespaceId="ws" canEdit={canEdit} places={places} now={NOW} />
      <Where />
    </MemoryRouter>
  );
}

const names = () => screen.queryAllByTestId('folder-file-name').map((el) => el.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  stored = [file('a', 'plan.pdf'), file('b', 'budget.xlsx', false)];
  confirm.mockResolvedValue(true);
  uploadFolderFile.mockImplementation(async ({ name }: { name: string }) => {
    stored = [file('c', name), ...stored];
  });
});

describe("a folder's files", () => {
  it('are listed with what they are and who added them, and shown again when someone changes them', async () => {
    render(<Folder />);
    await screen.findByText('budget.xlsx');
    expect(names()).toEqual(['plan.pdf', 'budget.xlsx']);
    expect(screen.getByText(/^PDF · 2 KB/).textContent).toBe('PDF · 2 KB · Bob');

    stored = [file('d', 'new.zip')];
    await act(async () => deliver('ctx-1', { data: { events: [{ kind: 'TextChanged', data: { doc: 'x', block: 'y' } }] } }));
    expect(names()).toEqual(['plan.pdf', 'budget.xlsx']); // typing in a document re-reads nothing
    await act(async () => deliver('ctx-1', { data: { FolderFilesChanged: { id: 'd' } } }));
    expect(names()).toEqual(['new.zip']);
  });

  it('open in the page when it can show them, and only then', async () => {
    getBlob.mockResolvedValue(new TextEncoder().encode('%PDF-1.7').buffer);
    render(<Folder />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open plan.pdf' }));
    expect((await screen.findByRole('dialog')).textContent).toBe('plan.pdf');
    expect(getBlob).toHaveBeenCalledWith('a'.repeat(64), { contextId: 'ctx-1' });
    expect(screen.queryByRole('button', { name: 'Open budget.xlsx' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Download budget.xlsx' })).toBeTruthy();
  });

  it('are added one by one, and a refused one does not stop the rest', async () => {
    render(<Folder />);
    await screen.findByText('plan.pdf');
    const big = new File(['x'], 'film.mov');
    Object.defineProperty(big, 'size', { value: MAX_FILE_BYTES + 1 });
    await act(() => add([big, new File([], 'blank.txt'), new File(['PK'], 'assets.zip')]));
    expect(vi.mocked(toast.error).mock.calls.map(([title]) => title)).toEqual([
      "Couldn't add film.mov",
      "Couldn't add blank.txt",
    ]);
    expect(uploadFolderFile).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(['assets.zip', 'plan.pdf', 'budget.xlsx']);
  });

  it('are renamed and deleted from their menu; one that is not yours to delete does not offer it', async () => {
    render(<Folder />);
    await userEvent.click(await screen.findByRole('button', { name: 'More for plan.pdf' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const field = await screen.findByLabelText('Name');
    await userEvent.clear(field);
    await userEvent.type(field, 'Plan 2027.pdf{Enter}');
    await screen.findByText('Plan 2027.pdf');

    await userEvent.click(screen.getByRole('button', { name: 'More for budget.xlsx' }));
    await screen.findByRole('menuitem', { name: 'Rename' });
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
    await userEvent.keyboard('{Escape}');

    await userEvent.click(screen.getByRole('button', { name: 'More for Plan 2027.pdf' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await vi.waitFor(() => expect(names()).toEqual(['budget.xlsx']));
  });

  it('offer no changes to someone who can only read', async () => {
    render(<Folder canEdit={false} />);
    await screen.findByText('plan.pdf');
    expect(screen.queryByRole('button', { name: /^More for/ })).toBeNull();
  });

  it('say when they could not be read, and try again', async () => {
    node.listFolderFiles.mockRejectedValueOnce(new Error('offline'));
    render(<Folder />);
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText('plan.pdf');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe("a folder's links", () => {
  const SHEETS = 'http://sheets.test';
  const nameOf = async (name: string) => screen.findByText(name);

  it('open in a new tab that learns nothing of this one', async () => {
    stored = [link('l', 'Venue', 'https://example.com/hall')];
    render(<Folder />);
    const venue = await nameOf('Venue');
    expect(venue.getAttribute('href')).toBe('https://example.com/hall');
    expect([venue.getAttribute('target'), venue.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer']);
    expect(screen.getByText(/^example\.com ·/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download Venue' })).toBeNull();
  });

  it('open in the page when they go to a document or a folder here', async () => {
    stored = [link('l', 'Notes', `${window.location.origin}/app/ws/f/f2/d/d9`)];
    render(<Folder />);
    await userEvent.click(await nameOf('Notes'));
    expect(screen.getByRole('status').textContent).toBe('/app/ws/f/f2/d/d9');
  });

  it('are never followed when they are not a web address', async () => {
    // eslint-disable-next-line no-script-url -- what a hostile contract could answer
    stored = [link('l', 'Bad', 'javascript:alert(1)')];
    render(<Folder />);
    expect((await nameOf('Bad')).tagName).toBe('P');
  });

  it('show a sheet live, take its name, and are renamed and deleted as files are', async () => {
    const embed = `embed-${'0f'.repeat(24)}`;
    stored = [link('l', 'sheets.test', `${SHEETS}/?open=b1`, embed)];
    render(<Folder />);
    await nameOf('sheets.test');
    stored = [link('l', 'Budget', `${SHEETS}/?open=b1`, embed, 'sheet')];
    await act(async () => deliver('ctx-1', { data: { EmbedChanged: { id: embed } } }));
    await userEvent.click(await nameOf('Budget'));
    expect((await screen.findByRole('dialog')).textContent).toBe(`${embed} ${SHEETS}/?open=b1`);
    expect(screen.getByText(/^Hyperfeed Sheets ·/)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'More for Budget' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await vi.waitFor(() => expect(names()).toEqual([]));
    expect(confirm.mock.calls[0][0].title).toBe('Delete link?');
  });

  it('are added with the place for what they show, or without one', async () => {
    render(<Folder />);
    await screen.findByText('plan.pdf');
    const venue = { url: 'https://example.com/', name: 'Venue', embed: null };
    await act(() => addLink(venue));
    expect(node.addFolderLink).toHaveBeenLastCalledWith(venue);
    expect(names()[0]).toBe('Venue');
  });

  it('stay ordinary links until a view came, and offer to get it to who can add here', async () => {
    const url = `${SHEETS}/mero-sheets/b1/s1`;
    const embed = `embed-${'0e'.repeat(24)}`;
    const found = { kind: 'sheet' as const, place: { app: 'b1', item: 's1', range: '' }, href: url };
    const places = { find: vi.fn(() => found), show: vi.fn(async () => embed) };
    stored = [link('l', 'sheets.test', url, embed)];
    const { rerender } = render(<Folder />);
    expect((await nameOf('sheets.test')).getAttribute('href')).toBe(url);
    expect(screen.queryByTestId('show-live')).toBeNull();
    rerender(<Folder places={places} />);
    await userEvent.click(screen.getByTestId('show-live'));
    expect(places.show).toHaveBeenCalledExactlyOnceWith(found, { embed });
  });
});
