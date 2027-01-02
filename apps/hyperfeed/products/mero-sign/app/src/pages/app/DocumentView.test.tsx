// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DocumentStatus,
  PermissionLevel,
  type Document,
} from '../../api/clientApi';
import { sha256Hex } from '../../lib/documentIntegrity';

const files = vi.hoisted(() => new Map<string, Uint8Array<ArrayBuffer>>());
vi.mock('../../lib/node', () => ({
  blobClient: {
    downloadBlob: async (id: string) => {
      const bytes = files.get(id);
      if (!bytes) throw new Error('No file here.');
      return { arrayBuffer: async () => bytes.buffer.slice(0) };
    },
  },
}));
vi.mock('../../services/pdfService', () => ({
  pdfService: { downloadPDF: vi.fn() },
}));
vi.mock('../../components/PDFViewer', () => ({
  default: (p: {
    file: File;
    canSign?: boolean;
    onDownloadSigned?: unknown;
  }) => (
    <p data-testid="viewer">
      {JSON.stringify({
        size: p.file.size,
        canSign: p.canSign,
        signed: !!p.onDownloadSigned,
      })}
    </p>
  ),
}));

import { DocumentView } from './DocumentView';

const FILE = 'ab'.repeat(32);
const roster = [
  { id: 'ann', level: PermissionLevel.Admin, isSelf: false },
  { id: 'bob', level: PermissionLevel.Sign, isSelf: true },
  { id: 'cy', level: PermissionLevel.Sign, isSelf: false },
  { id: 'gus', level: PermissionLevel.Read, isSelf: false },
];
const doc = (over: Partial<Document> = {}): Document => ({
  id: 'doc_1',
  name: 'Lease.pdf',
  size: '1 KB',
  uploadedAt: '',
  status: DocumentStatus.Pending,
  uploadedBy: 'ann',
  hash: '',
  pdfBlobId: FILE,
  requiredSigners: ['ann', 'bob'],
  signedBy: [],
  ...over,
});
const api = {
  getDocumentSignatures: vi.fn(),
  listSignerChanges: vi.fn(),
  addSigner: vi.fn(async () => ({ data: null, error: null })),
  removeSigner: vi.fn(async () => ({ data: null, error: null })),
};
const show = (d: Document, self = 'bob', onChanged = vi.fn()) => {
  render(
    <DocumentView
      api={api as never}
      contextId="agr-1"
      doc={d}
      roster={roster}
      selfAccountId={self}
      nameOf={(id) => ({ ann: 'Ann', cy: 'Cy' })[id]}
      onClose={vi.fn()}
      onChanged={onChanged}
    />,
  );
  return onChanged;
};
const viewer = async () =>
  JSON.parse((await screen.findByTestId('viewer')).textContent!);

let hash = '';
beforeEach(async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const bytes = new Uint8Array(await pdf.save());
  files.set(FILE, bytes);
  hash = await sha256Hex(bytes.buffer);
  api.getDocumentSignatures.mockResolvedValue({ data: [], error: null });
  api.listSignerChanges.mockResolvedValue({ data: [], error: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('an open document', () => {
  it('can be signed by a signer when it is the file the agreement has', async () => {
    show(doc({ hash }));
    expect(await viewer()).toMatchObject({ canSign: true, signed: false });
    expect(screen.getByTestId('signers').textContent).toContain(
      'Signed by 0 of 2',
    );
  });

  it('cannot be signed when it is another file, and says so', async () => {
    show(doc({ hash: '00'.repeat(32) }));
    expect((await viewer()).canSign).toBe(false);
    expect(screen.getByTestId('integrity-warning').textContent).toMatch(
      /do not match/,
    );
  });

  it.each([
    ['a viewer', doc(), 'gus'],
    ['someone who signed', doc({ signedBy: ['bob'] }), 'bob'],
    [
      'anyone, once everyone signed',
      doc({ status: DocumentStatus.FullySigned }),
      'cy',
    ],
  ])('offers no signing to %s', async (_who, d, self) => {
    show({ ...d, hash }, self);
    expect((await viewer()).canSign).toBe(false);
  });

  it('lists each signature by name with when it was made, and one that could not be drawn', async () => {
    api.getDocumentSignatures.mockResolvedValue({
      data: [
        {
          signer: 'cy',
          hash,
          consented_at: 1,
          signed_at: 1_700_000_000_000,
          marks: [{ image: 'gone', page: 1, x: 0, y: 0, width: 9, height: 9 }],
        },
      ],
      error: null,
    });
    show(
      doc({ hash, signedBy: ['cy'], status: DocumentStatus.PartiallySigned }),
    );
    const row = await screen.findByTestId('signature-row');
    expect(row.textContent).toContain('Cy');
    expect(row.textContent).toContain('Not one of the required signers');
    expect(row.textContent).toContain(
      new Date(1_700_000_000_000).toLocaleString(),
    );
    expect(screen.getByTestId('integrity-warning').textContent).toContain(
      'The signature of Cy could not be drawn',
    );
    expect((await viewer()).signed).toBe(true);
  });

  it('lets its uploader and the admins change who signs, and nobody else', async () => {
    show(doc({ hash }));
    await viewer();
    expect(screen.queryByTestId('add-signer')).toBeNull();
    cleanup();

    const changed = show(doc({ hash }), 'ann');
    await viewer();
    const add = screen.getByTestId('add-signer');
    expect(
      [...add.querySelectorAll('option')].map((o) => o.textContent),
    ).toEqual(['Ask someone else to sign…', 'Cy']);
    fireEvent.change(add, { target: { value: 'cy' } });
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(api.addSigner).toHaveBeenCalledWith('agr-1', 'doc_1', 'cy');
  });
});
