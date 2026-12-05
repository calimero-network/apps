import { useMemo } from "react";
import type { CalimeroClient } from "@calimero-network/mero-js";

import { getCachedBlob, setCachedBlob } from "../utils/blobCache";
import { pixartClient, type MeroPixartClient } from "./pixart";
import { useSignedIn } from "./sessionContext";

// ── The app's one way to talk to Calimero ───────────────────────────────────
//
// The screens ask `useApi()` and never the client directly, so they kept the
// shape v1 gave them:
//   * contract calls → `app(contextId)`: the document's `MeroPixartClient`
//                      (src/generated, from the ABI), refusals in v1's words.
//   * blobs          → the document's own files: the contract's `uploadBlob`
//                      (the bytes as the call's body, `client.callWithBody`)
//                      and its `blob` stream view (`client.viewStream`). v1
//                      announced each blob to the context; a file the contract
//                      keeps is the app's already.
//   * identity       → the signed-in account, which is what the contract keys
//                      members, roles, authorship and cursors by.

export interface Api {
  client: CalimeroClient;
  /** The signed-in account. */
  accountId: string;
  /** The contract of the document `contextId`, through its generated client. */
  app(contextId: string): MeroPixartClient;
  /**
   * Upload a blob to the document `contextId` (editors only). `blobId` is the
   * 64-hex id the contract stores (and the base58 form v1 stored is not accepted).
   */
  uploadBlob(data: ArrayBuffer | Uint8Array, contextId: string): Promise<{ blobId: string }>;
  /** Read one of the document's blobs, cached in IndexedDB (blobs never change). */
  getBlob(blobId: string, contextId: string): Promise<ArrayBuffer>;
}

/** The chunks of a stream, joined in an ArrayBuffer of its own. */
async function readAll(stream: AsyncIterable<Uint8Array>): Promise<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    size += chunk.byteLength;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out.buffer;
}

export function useApi(): Api {
  const { client, accountId, after } = useSignedIn();

  return useMemo<Api>(() => {
    const app = (contextId: string) => pixartClient(client, contextId, after);

    async function uploadBlob(data: ArrayBuffer | Uint8Array, contextId: string): Promise<{ blobId: string }> {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      try {
        const { result } = await client.callWithBody(contextId, "uploadBlob", {}, bytes);
        return { blobId: typeof result === "string" ? result : "" };
      } finally {
        after();
      }
    }

    async function getBlob(blobId: string, contextId: string): Promise<ArrayBuffer> {
      const cached = await getCachedBlob(blobId);
      if (cached) return cached;
      try {
        const buf = await readAll(client.viewStream(contextId, "blob", { id: blobId }));
        void setCachedBlob(blobId, buf);
        return buf;
      } finally {
        after();
      }
    }

    return { client, accountId, app, uploadBlob, getBlob };
  }, [client, accountId, after]);
}
