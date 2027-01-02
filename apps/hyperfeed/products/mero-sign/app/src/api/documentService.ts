import { ClientApiDataSource } from './dataSource/ClientApiDataSource';
import { DocumentInfo, Document } from './clientApi';
import { blobClient } from '../lib/node';
import { toBlobIdHex } from '../lib/blobIds';
import { toHexId } from '../lib/participants';
import type { Mark } from '../lib/meroSign';
// TODO: Re-enable when AI chatbot is re-implemented
// import { processPDFAndGenerateEmbeddings } from '../services/embeddingService';

/** A mark about to be signed with: its image, and where it goes. */
export type SigningMark = Omit<Mark, 'image'> & { image: Blob };

export class DocumentService {
  private clientApi: ClientApiDataSource;

  constructor() {
    this.clientApi = new ClientApiDataSource();
  }

  async uploadDocument(
    contextId: string,
    name: string,
    file: File,
    signers: string[] | null,
    agreementContextID?: string,
    agreementContextUserID?: string,
    onBlobProgress?: (progress: number) => void,
    onEmbeddingProgress?: (progress: number) => void,
    onStorageProgress?: () => void,
  ): Promise<{ data?: string; error?: any }> {
    try {
      // ⚠️ THE CONTEXT IS NOT OPTIONAL. A blob uploaded without one is
      // stored only on the node that took it and is never announced to the
      // agreement's peers — so the upload succeeds, the document appears in
      // the list for everyone, and every other signer gets nothing when they
      // open it. `''` is not "no context", it is a context id of zero length.
      const blobResponse = await blobClient.uploadBlob(
        file,
        onBlobProgress,
        contextId,
      );

      if (blobResponse.error) {
        console.error(
          `Upload failed for ${file.name}:`,
          blobResponse.error.message,
        );
        return { error: blobResponse.error };
      }

      if (!blobResponse.data?.blobId) {
        console.error(`Failed to get blob ID from upload for ${file.name}`);
        return { error: { message: 'Failed to get blob ID from upload' } };
      }

      // TODO: Re-enable embedding generation when AI chatbot is re-implemented
      // let embeddings: number[] | undefined;
      // let extractedText: string | undefined;
      // let chunks: any[] | undefined;
      // try {
      //   onEmbeddingProgress?.(0);

      //   onEmbeddingProgress?.(20);
      //   const {
      //     text,
      //     fullTextEmbedding,
      //     chunks: documentChunks,
      //   } = await processPDFAndGenerateEmbeddings(file);

      //   onEmbeddingProgress?.(100);

      //   extractedText = text;
      //   embeddings = fullTextEmbedding;
      //   chunks = documentChunks;
      // } catch (embeddingError) {
      //   console.warn(
      //     'Embedding generation failed, proceeding without embeddings:',
      //     embeddingError,
      //   );
      //   onEmbeddingProgress?.(100);
      // }

      // Report start of storage
      onStorageProgress?.();

      // Set embeddings to undefined since AI chatbot is disabled
      const embeddings: number[] | undefined = undefined;
      const extractedText: string | undefined = undefined;
      const chunks: any[] | undefined = undefined;

      // ⚠️ HEX, verbatim from the node. This used to convert to base58,
      // which is what the node later refused to decode. See `lib/blobIds`.
      const blobId = toBlobIdHex(blobResponse.data.blobId);
      if (!blobId) {
        return {
          error: {
            message: `The node returned a blob id this app cannot use: ${blobResponse.data.blobId}`,
          },
        };
      }

      const response = await this.clientApi.uploadDocument(
        contextId,
        name,
        blobId,
        signers,
        embeddings,
        extractedText,
        chunks,
        agreementContextID,
        agreementContextUserID,
      );

      return {
        data: response.data || undefined,
        error: response.error,
      };
    } catch (error) {
      console.error(`Upload error for ${file.name}:`, error);
      return { error: { message: `Upload error: ${error}` } };
    }
  }

  async listDocuments(
    contextId: string,
    agreementContextID?: string,
    agreementContextUserID?: string,
  ): Promise<{ data?: Document[]; error?: any }> {
    try {
      const response = await this.clientApi.listDocuments(
        contextId,
        agreementContextID,
        agreementContextUserID,
      );

      if (response.error) {
        return { error: response.error };
      }

      const documents: DocumentInfo[] = response.data || [];
      const formattedDocuments: Document[] = documents.map((doc) =>
        this.formatDocument(doc),
      );

      return { data: formattedDocuments };
    } catch (error) {
      console.error('Error listing documents:', error);
      return { error: { message: 'Failed to list documents' } };
    }
  }

  /**
   * Signs a document as the signed-in person: sends the images of their marks,
   * then records the signature on the file whose SHA-256 is `hash`. The
   * contract takes the signer from the session, so none is passed.
   */
  async signDocument(
    contextId: string,
    documentId: string,
    hash: string,
    placed: SigningMark[],
  ): Promise<{ error?: any }> {
    try {
      // Each image once, however often it was put on the document.
      const images = new Map<Blob, string>();
      for (const { image } of placed) {
        if (images.has(image)) continue;
        const sent = await blobClient.uploadBlob(image, undefined, contextId);
        if (sent.error || !sent.data) {
          return { error: sent.error ?? { message: 'Your signature could not be sent.' } };
        }
        images.set(image, toBlobIdHex(sent.data.blobId));
      }
      const response = await this.clientApi.signDocument(
        contextId,
        documentId,
        hash,
        placed.map(({ image, ...where }) => ({
          ...where,
          image: images.get(image)!,
        })),
      );
      return { error: response.error ?? undefined };
    } catch (error) {
      console.error('Error signing document:', error);
      return { error: { message: 'Failed to sign document' } };
    }
  }

  async searchDocumentByEmbedding(
    queryEmbedding: number[],
    documentId: string,
    agreementContextID?: string,
    agreementContextUserID?: string,
  ): Promise<{ data?: string; error?: any }> {
    try {
      const response = await this.clientApi.searchDocumentByEmbedding(
        queryEmbedding,
        documentId,
        agreementContextID,
        agreementContextUserID,
      );

      return {
        data: response.data || undefined,
        error: response.error,
      };
    } catch (error) {
      console.error(
        'DocumentService: Error in searchDocumentsByEmbedding:',
        error,
      );
      return { error: { message: `Search error: ${error}` } };
    }
  }

  private formatDocument(documentInfo: DocumentInfo): Document {
    // Unix milliseconds on Calimero 1.0 (v1 sent nanoseconds).
    const uploadedAtMs = Number(documentInfo.uploaded_at);

    const dateObj = new Date(uploadedAtMs);
    const uploadedAtStr = dateObj.toLocaleString(undefined, {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });

    // ⚠️ HEX, both of them. These were `bs58.encode`, which is the read half
    // of the same defect: the id came back from the contract in the encoding
    // the NODE refuses, so the blob fetch that follows fails with "expected
    // hex". `toBlobIdHex` also accepts a legacy base58 id, so documents
    // recorded by the previous build still open. See `lib/blobIds`.
    const pdfBlobId = toBlobIdHex(
      documentInfo.pdf_blob_id as string | number[],
    );

    // An account id, and hex for the same reason since rc.27 — see the note
    // at the top of `lib/participants`.
    const uploadedBy = toHexId(documentInfo.uploaded_by as string | number[]);

    return {
      id: documentInfo.id,
      name: documentInfo.name,
      size: this.formatFileSize(documentInfo.size),
      uploadedAt: uploadedAtStr,
      status: documentInfo.status,
      uploadedBy: uploadedBy,
      hash: documentInfo.hash,
      pdfBlobId: pdfBlobId,
      requiredSigners: documentInfo.required_signers,
      signedBy: documentInfo.signed_by,
    };
  }

  private formatFileSize(bytes: number): string {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  private sanitizeDocumentId(documentId: string): string {
    return documentId.replace(/[^a-zA-Z0-9_-]/g, '_');
  }
}
