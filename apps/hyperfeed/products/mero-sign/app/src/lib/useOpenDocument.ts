/**
 * An open document: its file, checked against the SHA-256 the agreement has for
 * it, and who signed it, drawn on a copy for reading.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ClientApi, Document as DocumentRow } from '../api/clientApi';
import { toBlobIdHex } from './blobIds';
import { integrityWarning, verifyDocumentBytes } from './documentIntegrity';
import type { DocumentSignature, SignerChange } from './meroSign';
import { blobClient } from './node';
import { signedCopy, type RecordDetails } from './signedCopy';

export interface OpenDocument {
  /** The document as it was uploaded; `null` while it loads. */
  original: File | null;
  /** The same with everyone's signatures drawn on it; `null` when nobody signed. */
  signed: File | null;
  signatures: DocumentSignature[];
  changes: SignerChange[];
  /** The file is the one the agreement has the SHA-256 of: it can be signed. */
  verified: boolean;
  /** What the reader has to know about what they see. */
  warning: string | null;
  /** The document could not be loaded. */
  error: string | null;
  /** The signed copy with the record of who signed, to keep. */
  copyToKeep: (details: RecordDetails) => Promise<Blob>;
}

const pdfFile = (bytes: BlobPart, name: string) =>
  new File([bytes], name || 'document.pdf', { type: 'application/pdf' });
const messageOf = (e: unknown, otherwise: string) =>
  e instanceof Error ? e.message : otherwise;

export function useOpenDocument(
  api: Pick<ClientApi, 'getDocumentSignatures' | 'listSignerChanges'>,
  contextId: string,
  doc: DocumentRow,
  nameOf: (account: string) => string,
): OpenDocument {
  const [file, setFile] = useState<{
    bytes: ArrayBuffer;
    original: File;
    warning: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signatures, setSignatures] = useState<DocumentSignature[]>([]);
  const [changes, setChanges] = useState<SignerChange[]>([]);
  const [signed, setSigned] = useState<File | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const images = useRef(new Map<string, Uint8Array>());
  const names = useRef(nameOf);
  names.current = nameOf;
  const { id, name, hash, pdfBlobId } = doc;

  useEffect(() => {
    let live = true;
    setFile(null);
    setError(null);
    void (async () => {
      try {
        const blob = await blobClient.downloadBlob(
          toBlobIdHex(pdfBlobId),
          contextId,
        );
        const bytes = await blob.arrayBuffer();
        const warning = integrityWarning(
          await verifyDocumentBytes(bytes, hash),
        );
        if (live) setFile({ bytes, original: pdfFile(bytes, name), warning });
      } catch (e) {
        if (live) setError(messageOf(e, 'Could not load that document.'));
      }
    })();
    return () => {
      live = false;
    };
  }, [contextId, name, hash, pdfBlobId]);

  // Read again whenever the document's signers, or who has signed, change.
  const people = `${doc.signedBy.join()}|${doc.requiredSigners.join()}`;
  const bytes = file?.bytes;
  useEffect(() => {
    if (!bytes) return undefined;
    let live = true;
    void (async () => {
      try {
        const [read, changed] = await Promise.all([
          api.getDocumentSignatures(contextId, id),
          api.listSignerChanges(contextId, id),
        ]);
        const failed = read.error ?? changed.error;
        if (failed) throw new Error(failed.message);
        const list = read.data ?? [];
        const wanted = new Set(
          list.flatMap((s) => s.marks.map((m) => m.image)),
        );
        await Promise.all(
          [...wanted].map(async (image) => {
            if (images.current.has(image)) return;
            // One that cannot be read is named in the notice below.
            const blob = await blobClient
              .downloadBlob(image, contextId)
              .catch(() => null);
            if (blob)
              images.current.set(
                image,
                new Uint8Array(await blob.arrayBuffer()),
              );
          }),
        );
        const copy =
          list.length > 0
            ? await signedCopy(bytes, list, images.current)
            : null;
        if (!live) return;
        setSignatures(list);
        setChanges(changed.data ?? []);
        setSigned(copy && pdfFile(copy.bytes, name));
        setNotice(
          copy && copy.incomplete.length > 0
            ? `The signature of ${copy.incomplete.map((who) => names.current(who)).join(', ')} could not be drawn on the page. It is in the list of signatures.`
            : null,
        );
      } catch (e) {
        if (live)
          setNotice(
            `The signatures could not be shown. ${messageOf(e, '')}`.trim(),
          );
      }
    })();
    return () => {
      live = false;
    };
  }, [api, contextId, id, name, bytes, people]);

  const copyToKeep = useCallback(
    async (details: RecordDetails) => {
      if (!bytes) throw new Error('The document is still loading.');
      const copy = await signedCopy(bytes, signatures, images.current, details);
      return new Blob([copy.bytes], { type: 'application/pdf' });
    },
    [bytes, signatures],
  );

  return {
    original: file?.original ?? null,
    signed,
    signatures,
    changes,
    verified: file !== null && file.warning === null,
    warning: [file?.warning, notice].filter(Boolean).join(' ') || null,
    error,
    copyToKeep,
  };
}
