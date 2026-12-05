import * as api from "../api/kvStore";
import type { RpcEnvelope } from "../api/rpc";

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// A file belongs to an app instance: its bytes are the byte body of the
// contract's `uploadBlob` (at most 16 MiB), which keeps them as one of the
// app's files and answers its id, and the `blob` view streams them back. The
// contract keeps the record (`upload_file`) with that id.

/** The envelope's value, or its error thrown with `what` in front. */
function unwrap<T>(env: RpcEnvelope<T>, what: string): T {
  if (env.error !== undefined || env.result?.output === undefined) {
    const message = (env.error as { message?: string } | undefined)?.message ?? "no answer";
    throw new Error(`${what}: ${message}`);
  }
  return env.result.output;
}

/** Sends `file` as the byte body of `uploadBlob` and returns the file's id (64 hex). */
export async function uploadBlobToNode(file: File): Promise<string> {
  return unwrap(await api.uploadBlob(file), "Upload failed");
}

/** Reads file `blobId` of the open instance through the `blob` view and saves it as `filename`. */
export async function downloadBlobFrom(_nodeUrl: string, blobId: string, filename: string, mimeType: string) {
  const bytes = unwrap(await api.blob(blobId), "Download failed");
  const file = new Blob([bytes as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
