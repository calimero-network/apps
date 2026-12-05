import { MAX_BLOB_BYTES, MAX_PART_BYTES } from "./model";

/**
 * Files: where meshes and textures actually live.
 *
 * Each is the scene's own: its bytes go up as the byte body of the contract's
 * `putPart` (at most {@link MAX_PART_BYTES}, 16 MiB, a call), which answers the
 * part's id, the SHA-256 of its bytes (64 lowercase hex digits). A larger file
 * goes up in parts, in order, and is named by their ids joined by `+`;
 * `readBlob` streams it back whole. Either way an id names exactly one content,
 * so a downloaded file never changes: it is cached by id in IndexedDB (and in
 * memory for the session) and never fetched twice. The contract stores each
 * part as a typed reference, which is what keeps it for as long as a mesh, a
 * texture or a history row names it.
 *
 * One file is at most {@link MAX_BLOB_BYTES} (47.25 MiB). A larger one is
 * refused here, before the upload, with the reason; see the README ("Large
 * models").
 */

export interface BlobTransport {
  upload(data: Uint8Array, appId: string): Promise<{ blobId: string; size: number }>;
  download(blobId: string, appId: string): Promise<ArrayBuffer>;
}

/** Why a file is not uploaded: larger than a mesh or texture may be. */
export function tooLarge(bytes: number): string | null {
  if (bytes <= MAX_BLOB_BYTES) return null;
  const mib = (n: number) => (n / (1024 * 1024)).toFixed(2);
  return `This is ${mib(bytes)} MiB once encoded; one mesh or texture is at most ${mib(MAX_BLOB_BYTES)} MiB. Decimate it, split it into several objects, or use a smaller image.`;
}

/** What the transport uses of the generated client: the body and stream methods. */
export interface FileMethods {
  putPart(data: Uint8Array): Promise<string>;
  readBlob(args: { blobId: string }): AsyncIterable<Uint8Array>;
}

/** The scene's files through its generated client (bound to the scene already). */
export function clientTransport(files: FileMethods): BlobTransport {
  return {
    async upload(data) {
      const refusal = tooLarge(data.byteLength);
      if (refusal) throw new Error(refusal);
      const ids: string[] = [];
      // In order, one call per part: the file id is the parts' ids in this order.
      for (let at = 0; at < data.byteLength || at === 0; at += MAX_PART_BYTES) {
        const id = await files.putPart(data.subarray(at, at + MAX_PART_BYTES));
        if (!id) throw new Error("the node accepted the part but returned no id");
        ids.push(id.toLowerCase());
      }
      return { blobId: ids.join("+"), size: data.byteLength };
    },
    async download(blobId) {
      const chunks: Uint8Array[] = [];
      let length = 0;
      for await (const chunk of files.readBlob({ blobId })) {
        chunks.push(chunk);
        length += chunk.byteLength;
      }
      const out = new Uint8Array(length);
      let at = 0;
      for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.byteLength;
      }
      return out.buffer;
    },
  };
}

const DB_NAME = "mero-models-blobs";
const STORE = "blobs";
/** In-memory entries kept for the session, by count; the rest stay in IndexedDB. */
const MEMORY_ENTRIES = 64;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === "undefined") return null;
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

async function idbGet(id: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openDb();
    if (!db) return null;
    return await new Promise((resolve, reject) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).get(id);
      req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbPut(id: string, data: ArrayBuffer): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(STORE, "readwrite").objectStore(STORE).put(data, id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // A full or blocked cache only costs a re-download.
  }
}

export class BlobStore {
  private memory = new Map<string, ArrayBuffer>();
  private inflight = new Map<string, Promise<ArrayBuffer>>();

  constructor(
    private transport: BlobTransport,
    private appId: string,
    private persistent = true,
  ) {}

  async put(data: Uint8Array): Promise<{ blobId: string; size: number }> {
    const res = await this.transport.upload(data, this.appId);
    // The bytes are already here; no reason to download them again.
    const copy = data.slice().buffer as ArrayBuffer;
    this.remember(res.blobId, copy);
    if (this.persistent) void idbPut(res.blobId, copy);
    return res;
  }

  get(blobId: string): Promise<ArrayBuffer> {
    const hit = this.memory.get(blobId);
    if (hit) {
      this.remember(blobId, hit);
      return Promise.resolve(hit);
    }
    const pending = this.inflight.get(blobId);
    if (pending) return pending;
    const p = (async () => {
      const cached = this.persistent ? await idbGet(blobId) : null;
      const data = cached ?? (await this.transport.download(blobId, this.appId));
      if (!cached && this.persistent) void idbPut(blobId, data);
      this.remember(blobId, data);
      return data;
    })().finally(() => this.inflight.delete(blobId));
    this.inflight.set(blobId, p);
    return p;
  }

  private remember(blobId: string, data: ArrayBuffer): void {
    this.memory.delete(blobId);
    this.memory.set(blobId, data);
    while (this.memory.size > MEMORY_ENTRIES) this.memory.delete(this.memory.keys().next().value!);
  }
}
