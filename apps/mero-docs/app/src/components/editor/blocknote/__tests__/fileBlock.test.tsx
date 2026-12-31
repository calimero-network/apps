// A file block as a reader meets it: what it says, opening a PDF, downloading.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import { HTTPError } from '@/calimero/errors';
import { FilesContext } from '../filesContext';
import { schema } from '../schema';

const getBlob = vi.fn();
const mero = { admin: { getBlob } };
vi.mock('@/calimero/react', () => ({ useMero: () => ({ mero, admin: mero.admin }) }));
vi.mock('@/components/files/PdfDialog', () => ({
  default: ({ name }: { name: string }) => <div role="dialog">{name}</div>,
}));

const URL_OF = `blob:${'0f'.repeat(32)}`;
const bytes = (text: string) => new TextEncoder().encode(text).buffer;

function Doc({ props }: { props: { name: string; url: string; size?: number; caption?: string } }) {
  const editor = useCreateBlockNote({ schema, initialContent: [{ type: 'file', props }] });
  return (
    <FilesContext.Provider value="ctx-1">
      <BlockNoteView editor={editor} editable={false} />
    </FilesContext.Provider>
  );
}

let saved: { name: string; type: string }[];
beforeEach(() => {
  getBlob.mockReset();
  saved = [];
  let last = '';
  URL.createObjectURL = vi.fn((b: Blob) => {
    last = b.type;
    return 'blob:test';
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, type: last });
  });
  document.elementsFromPoint ??= () => []; // jsdom has none; the editor asks where the mouse is
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
});

describe('a file block', () => {
  it('says what the file is and opens a PDF in the page', async () => {
    getBlob.mockResolvedValue(bytes('%PDF-1.7'));
    render(<Doc props={{ name: 'plan.pdf', url: URL_OF, size: 2_500_000 }} />);
    expect(await screen.findByText('PDF · 2.4 MB')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Open plan.pdf' }));
    expect((await screen.findByRole('dialog')).textContent).toBe('plan.pdf');
    expect(getBlob).toHaveBeenCalledWith('0f'.repeat(32), { contextId: 'ctx-1' });
  });

  it('never opens bytes that only call themselves a PDF', async () => {
    getBlob.mockResolvedValue(bytes('<script>alert(1)</script>'));
    render(<Doc props={{ name: 'plan.pdf', url: URL_OF }} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open plan.pdf' }));
    expect((await screen.findByRole('alert')).textContent).toContain("isn't a PDF");
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers any other file as a download only, never as its own type', async () => {
    getBlob.mockResolvedValue(bytes('<html>'));
    render(<Doc props={{ name: 'page.html', url: URL_OF, size: 6 }} />);
    expect(await screen.findByText('HTML file · 6 B')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Open/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Download page.html' }));
    await vi.waitFor(() => expect(saved).toEqual([{ name: 'page.html', type: 'application/octet-stream' }]));
  });

  it('says so when the file cannot be read, and never asks for a url that is an address', async () => {
    getBlob.mockRejectedValue(new HTTPError(403, 'ERROR', ''));
    const { unmount } = render(<Doc props={{ name: 'a.zip', url: URL_OF }} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Download a.zip' }));
    expect((await screen.findByRole('alert')).textContent).toBe("Files can't be opened in this session.");
    unmount();
    getBlob.mockClear();
    render(<Doc props={{ name: 'a.zip', url: 'https://example.com/a.zip' }} />);
    expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Download a.zip' })).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe("This file can't be opened.");
    expect(getBlob).not.toHaveBeenCalled();
  });
});
