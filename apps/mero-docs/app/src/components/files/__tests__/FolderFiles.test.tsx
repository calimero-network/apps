// A folder's own files as a member meets them, on a fake node that keeps a list.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import type { FolderFileView, MeroDocsClient } from '@/generated/client';
import { useFolderFiles } from '@/hooks/useFolderFiles';
import { MAX_FILE_BYTES } from '@/lib/files';
import { FolderFiles } from '../FolderFiles';

const getBlob = vi.fn();
const uploadFolderFile = vi.fn();
const mero = { admin: { getBlob, uploadFolderFile } };
vi.mock('@/calimero/react', () => ({ useMero: () => ({ mero, admin: mero.admin }) }));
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
vi.mock('../PdfDialog', () => ({ default: ({ name }: { name: string }) => <div role="dialog">{name}</div> }));

const NOW = 1_800_000_000_000;
let stored: FolderFileView[];
const file = (id: string, name: string, canDelete = true): FolderFileView => ({
  id,
  name,
  file: id.repeat(64).slice(0, 64),
  size: '2048',
  addedBy: 'Bob',
  addedAt: String(NOW),
  canDelete,
});
const node = {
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
function Folder({ canEdit = true }: { canEdit?: boolean }) {
  const folder = useFolderFiles('ctx-1', client);
  add = folder.add;
  return <FolderFiles folder={folder} contextId="ctx-1" namespaceId="ws" canEdit={canEdit} now={NOW} />;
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
