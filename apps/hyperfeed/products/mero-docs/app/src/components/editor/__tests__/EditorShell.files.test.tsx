// Who may add pictures and files: the shell wires the / menu, paste and drop only when
// handed an uploader, and swallows a file drop either way.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { EditorShell } from '../EditorShell';
import type { DriveEditor } from '../blocknote/schema';
import type { PickFiles } from '../blocknote/slashMenu';
import { useAddFiles } from '@/hooks/useAddFiles';

const h = vi.hoisted(() => ({
  pickFiles: undefined as PickFiles | undefined,
  editor: null as DriveEditor | null,
}));
const uploadBlob = vi.fn();
const mero = { admin: { uploadBlob } };

vi.mock('@/calimero/react', () => ({ useMero: () => ({ mero, admin: mero.admin }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() } }));
vi.mock('@blocknote/mantine', () => ({
  BlockNoteView: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="bn-view">{children}</div>
  ),
}));
vi.mock('@blocknote/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@blocknote/react')>()),
  SideMenuController: () => null,
  LinkToolbarController: () => null,
  FormattingToolbarController: () => null,
}));
vi.mock('../blocknote/DocLinkPicker', () => ({ DocLinkPicker: () => null }));
vi.mock('../blocknote/EmojiPicker', () => ({ EmojiPicker: () => null }));
vi.mock('../blocknote/EditorSlashMenu', () => ({
  EditorSlashMenu: ({ pickFiles }: { pickFiles?: PickFiles }) => {
    h.pickFiles = pickFiles;
    return null;
  },
}));
vi.mock('../DocLinkHover', () => ({
  DocLinkHover: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  DocAwareLinkToolbar: () => null,
}));
vi.mock('../blocknote/DocLinkNav', () => ({ DocLinkNav: () => null }));
vi.mock('../EditorHeader', () => ({ EditorHeader: () => null }));
vi.mock('../EditorStatusBar', () => ({ EditorStatusBar: () => null }));
vi.mock('@/components/theme/ThemeProvider', () => ({
  useTheme: () => ({ theme: 'light' }),
}));

const ID = '1a'.repeat(32);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const png = () => new File([PNG], 'shot.png', { type: 'image/png' });

/** The shell as DocumentEditor drives it: the uploader only for someone who may add files. */
function Shell({ canAddFiles }: { canAddFiles: boolean }) {
  const [editor, setEditor] = React.useState<DriveEditor | null>(null);
  const addFiles = useAddFiles(editor, 'ctx-1');
  h.editor = editor;
  return (
    <EditorShell
      documentName="Plan"
      filesContextId="ctx-1"
      onAddFiles={canAddFiles ? addFiles : undefined}
      onEditorReady={setEditor}
    />
  );
}

async function mountShell(canAddFiles: boolean): Promise<DriveEditor> {
  render(
    <MemoryRouter>
      <Shell canAddFiles={canAddFiles} />
    </MemoryRouter>,
  );
  await vi.waitFor(() => expect(h.editor).not.toBeNull());
  const ready = h.editor as DriveEditor;
  ready.mount(document.body.appendChild(document.createElement('div')));
  ready.setTextCursorPosition(ready.document[0].id, 'end');
  return ready;
}

function pasteFile(editor: DriveEditor, file: File) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { types: ['Files'], files: [file], getData: () => '' },
  });
  editor.prosemirrorView!.dom.dispatchEvent(event);
  return event;
}

const pdf = () => new File(['%PDF-1.7'], 'plan.pdf', { type: 'application/pdf' });

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const kinds = (editor: DriveEditor) => editor.document.map((b) => b.type);

afterEach(() => {
  uploadBlob.mockReset();
  h.pickFiles = undefined;
  h.editor = null;
});

describe('EditorShell files', () => {
  it('lets an editor pick, paste and drop pictures and files', async () => {
    uploadBlob.mockResolvedValue({ blobId: ID, size: PNG.length });
    const editor = await mountShell(true);
    expect(h.pickFiles).toBeTypeOf('function');

    pasteFile(editor, png());
    await settle();
    expect(kinds(editor)).toContain('image');

    const drop = fireEvent.drop(screen.getByTestId('bn-view'), {
      dataTransfer: { types: ['Files'], files: [pdf()] },
    });
    await settle();
    expect(drop).toBe(false);
    expect(uploadBlob).toHaveBeenCalledTimes(2);
    expect(kinds(editor)).toContain('file');
    editor.unmount();
  });

  it('offers nothing to someone who may not add files, and uploads nothing', async () => {
    const editor = await mountShell(false);
    expect(h.pickFiles).toBeUndefined();

    pasteFile(editor, png());
    const drop = fireEvent.drop(screen.getByTestId('bn-view'), {
      dataTransfer: { types: ['Files'], files: [png()] },
    });
    await settle();
    expect(drop).toBe(false); // not handed to the browser, which would open the file
    expect(uploadBlob).not.toHaveBeenCalled();
    expect(kinds(editor)).not.toContain('image');
    editor.unmount();
  });
});
