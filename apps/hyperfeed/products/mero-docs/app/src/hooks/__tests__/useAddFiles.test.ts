// Adding picked, pasted or dropped files, on a live editor and a fake node.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useCreateBlockNote } from '@blocknote/react';
import { HTTPError } from '@/calimero/errors';
import { toast } from 'sonner';
import { schema, type DriveEditor } from '@/components/editor/blocknote/schema';
import { MAX_IMAGE_BYTES } from '@/lib/images';
import { shrinkImage } from '@calimero-apps/image-shrink';
import { MAX_FILE_BYTES } from '@/lib/files';
import { FILE_EMPTY, FILE_SIZE_REFUSED, FILE_UNREADABLE, useAddFiles } from '../useAddFiles';

const uploadBlob = vi.fn();
const mero = { admin: { uploadBlob } };
vi.mock('@/calimero/react', () => ({ useMero: () => ({ mero, admin: mero.admin }) }));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

vi.mock('@calimero-apps/image-shrink', () => ({ shrinkImage: vi.fn(async (f: Blob) => f) }));

const CTX = 'ctx-1';
const ID = '0f'.repeat(32);
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const png = (name = 'cat.png', size = PNG.length) => {
  const data = new Uint8Array(size);
  data.set(PNG);
  return new File([data], name, { type: 'image/png' });
};
const svg = () =>
  new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'logo.png', { type: 'image/png' });

function setup(blocks: Parameters<DriveEditor['replaceBlocks']>[1]) {
  const editor = renderHook(() => useCreateBlockNote({ schema })).result
    .current as DriveEditor;
  editor.replaceBlocks(editor.document, blocks);
  const add = renderHook(() => useAddFiles(editor, CTX)).result.current;
  return { editor, add };
}

const images = (editor: DriveEditor) =>
  editor.document.filter((b) => b.type === 'image').map((b) => b.props);

const files = (editor: DriveEditor) =>
  editor.document.filter((b) => b.type === 'file').map((b) => b.props);

beforeEach(() => {
  uploadBlob.mockReset().mockResolvedValue({ blobId: ID, size: 12 });
  vi.mocked(toast.error).mockClear();
  vi.mocked(shrinkImage).mockClear();
});

describe('useAddFiles', () => {
  it("uploads to the folder's context and puts the image in the empty line it was asked from", async () => {
    const { editor, add } = setup([{ type: 'paragraph' }]);
    await act(() => add([png()], editor.document[0].id));
    expect(uploadBlob).toHaveBeenCalledWith({ data: expect.any(File), contextId: CTX });
    expect(editor.document[0]).toMatchObject({
      type: 'image',
      props: { url: `blob:${ID}`, name: 'cat.png' },
    });
  });

  it('puts images after a line that has text, in the order given', async () => {
    const { editor, add } = setup([{ type: 'paragraph', content: 'Intro' }]);
    uploadBlob
      .mockResolvedValueOnce({ blobId: ID, size: 12 })
      .mockResolvedValueOnce({ blobId: 'e1'.repeat(32), size: 12 });
    await act(() => add([png('a.png'), png('b.png')], editor.document[0].id));
    expect(editor.document.map((b) => b.type).slice(0, 3)).toEqual([
      'paragraph',
      'image',
      'image',
    ]);
    expect(images(editor).map((p) => p.name)).toEqual(['a.png', 'b.png']);
  });

  it('adds anything that is not a picture it can show as a file, with its name and size', async () => {
    const { editor, add } = setup([{ type: 'paragraph' }]);
    const plan = new File(['%PDF-1.7 …'], 'plan.pdf', { type: 'application/pdf' });
    await act(() => add([plan, svg()], editor.document[0].id));
    expect(uploadBlob).toHaveBeenNthCalledWith(1, { data: plan, contextId: CTX });
    expect(files(editor)).toEqual([
      { name: 'plan.pdf', url: `blob:${ID}`, caption: '', size: plan.size },
      { name: 'logo.png', url: `blob:${ID}`, caption: '', size: svg().size },
    ]);
    expect(images(editor)).toEqual([]);
  });

  it('adds a picture too large to show in the page as a file', async () => {
    const { editor, add } = setup([{ type: 'paragraph' }]);
    await act(() => add([png('huge.png', MAX_IMAGE_BYTES + 1)], editor.document[0].id));
    expect(files(editor).map((p) => p.name)).toEqual(['huge.png']);
  });

  it('refuses what is too large, empty or a folder, and says which', async () => {
    const { editor, add } = setup([{ type: 'paragraph' }]);
    const folder = new File(['x'], 'Photos');
    folder.slice = () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadable')) }) as unknown as Blob;
    const large = new File([new Uint8Array(MAX_FILE_BYTES + 1)], 'film.mov');
    await act(() => add([large, new File([], 'blank.txt'), folder], editor.document[0].id));
    expect(uploadBlob).not.toHaveBeenCalled();
    expect(files(editor)).toEqual([]);
    expect(vi.mocked(toast.error).mock.calls).toEqual([
      ["Couldn't add film.mov", { description: FILE_SIZE_REFUSED }],
      ["Couldn't add blank.txt", { description: FILE_EMPTY }],
      ["Couldn't add Photos", { description: FILE_UNREADABLE }],
    ]);
    expect(FILE_SIZE_REFUSED).toBe('Files can be up to 16 MB.');
  });

  it('says so when this session may not upload, and adds no block', async () => {
    const { editor, add } = setup([{ type: 'paragraph' }]);
    uploadBlob.mockRejectedValue(
      new HTTPError(403, 'ERROR', ''),
    );
    await act(() => add([png()], editor.document[0].id));
    expect(images(editor)).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't add cat.png",
      expect.objectContaining({ description: "This session can't upload files." }),
    );
  });

  it('adds the image at the end when the line it was asked from is gone', async () => {
    const { editor, add } = setup([{ type: 'paragraph', content: 'Only' }]);
    await act(() => add([png()], 'gone'));
    expect(editor.document.map((b) => b.type)).toContain('image');
  });

  it('leaves the cursor in a line after the last image so typing carries on', async () => {
    const { editor, add } = setup([{ type: 'paragraph' }]);
    await act(() => add([png('a.png'), png('b.png')], editor.document[0].id));
    const [last] = editor.document.filter((b) => b.type === 'image').reverse();
    const after = editor.getNextBlock(last)!;
    expect(after.type).toBe('paragraph');
    expect(editor.getTextCursorPosition().block.id).toBe(after.id);
  });

  it('uploads the shrunk bytes, and judges the size limit after shrinking', async () => {
    const { editor, add } = setup([{ type: 'paragraph' }]);
    const small = png('small.png', 20);
    vi.mocked(shrinkImage).mockResolvedValueOnce(small);
    await act(() => add([png('big.png', MAX_IMAGE_BYTES + 1)], editor.document[0].id));
    expect(uploadBlob).toHaveBeenCalledWith({ data: small, contextId: CTX });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('sends the original untouched when asked to keep it', async () => {
    const { editor, add } = setup([{ type: 'paragraph' }]);
    const file = png();
    await act(() => add([file], editor.document[0].id, { keepOriginal: true }));
    expect(shrinkImage).not.toHaveBeenCalled();
    expect(uploadBlob).toHaveBeenCalledWith({ data: file, contextId: CTX });
  });
});
