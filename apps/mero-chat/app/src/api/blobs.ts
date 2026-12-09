// Attachments, inline images and avatars, as files of the conversation's app
// instance.
//
// Since Calimero 1.0.0-rc.41 an app keeps its own files: the bytes go up as
// the byte body of the contract's `uploadFile` (at most 16 MiB), which keeps a
// reference in state and answers the file's id (64 lowercase hex characters,
// the SHA-256); `downloadFile` answers them back as a verified stream to anyone
// who reaches the conversation. The contract's attachments keep only the id,
// as v1 did.
import { getClient, after, getContextId } from "./calimero";
import { MeroChatClient, type AppBytesTransport } from "../generated/client";

function files(app: string): MeroChatClient<AppBytesTransport> {
  return new MeroChatClient<AppBytesTransport>(getClient(), app);
}

const HEX_32 = /^[0-9a-f]{64}$/;

/**
 * The hex id of a blob, or "" when `value` is not one. Accepts `0x`-prefixed
 * and upper-case hex; byte arrays of 32.
 */
export function toBlobIdHex(value: string | number[] | Uint8Array): string {
  if (Array.isArray(value) || value instanceof Uint8Array) {
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
    if (bytes.length !== 32) return "";
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  if (typeof value !== "string") return "";
  const trimmed = value.trim().toLowerCase();
  const unprefixed = trimmed.startsWith("0x") ? trimmed.slice(2) : trimmed;
  return HEX_32.test(unprefixed) ? unprefixed : "";
}

/** True when `value` names a blob that could be fetched. */
export function isUsableBlobId(value: string | number[] | Uint8Array): boolean {
  return toBlobIdHex(value).length === 64;
}

function requireApp(contextId: string | undefined, operation: string): string {
  const id = (contextId ?? "").trim();
  if (!id) throw new Error(`${operation} needs the conversation's app id.`);
  return id;
}

export interface BlobUploadResult {
  blobId: string;
  size: number;
}

/** Stores `data` as a file of the app instance `contextId` (`uploadFile`). */
export async function uploadBlob(
  data: Blob | ArrayBuffer | Uint8Array,
  contextId: string,
): Promise<BlobUploadResult> {
  const app = requireApp(contextId, "uploadBlob");
  const bytes =
    data instanceof Uint8Array
      ? data
      : data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(await data.arrayBuffer());
  try {
    const res = await files(app).uploadFile(bytes);
    const blobId = toBlobIdHex(res?.blobId ?? "");
    if (!blobId) throw new Error(`The node returned a file id this app cannot use: ${String(res?.blobId)}`);
    return { blobId, size: Number(res?.size ?? bytes.length) };
  } finally {
    after();
  }
}

/** A file of the app instance `contextId` (`downloadFile`), as a `Blob` (for object URLs). */
export async function downloadBlob(blobId: string, contextId: string, signal?: AbortSignal): Promise<Blob> {
  const app = requireApp(contextId, "downloadBlob");
  const id = toBlobIdHex(blobId);
  if (!id) throw new Error(`Not a usable blob id: ${blobId}`);
  try {
    const parts: BlobPart[] = [];
    for await (const chunk of files(app).downloadFile({ blobId: id }, signal ? { signal } : {})) parts.push(chunk as BlobPart);
    return new Blob(parts);
  } finally {
    after();
  }
}

/** The public route a `getShared` token is read on: the token travels in the query string. */
export function shareUrl(nodeUrl: string, app: string, token: string): string {
  const args = encodeURIComponent(JSON.stringify({ token }));
  return `${nodeUrl.replace(/\/+$/, "")}/apps/${encodeURIComponent(app)}/public/getShared?args=${args}`;
}

/** A short-lived public link to a file of `contextId` (`shareLink`); `expiresAt` is in seconds. */
export async function shareFile(blobId: string, contextId: string): Promise<{ url: string; expiresAt: number }> {
  const app = requireApp(contextId, "shareFile");
  const id = toBlobIdHex(blobId);
  if (!id) throw new Error(`Not a usable blob id: ${blobId}`);
  try {
    const link = await files(app).shareLink({ blobId: id });
    return { url: shareUrl(getClient().nodeUrl, app, link.token), expiresAt: Number(link.expiresAt) };
  } finally {
    after();
  }
}

/** Withdraws the caller's links to a file of `contextId`, or every link of it for an admin (`revokeShares`). */
export async function revokeFileShares(blobId: string, contextId: string): Promise<void> {
  const app = requireApp(contextId, "revokeFileShares");
  const id = toBlobIdHex(blobId);
  if (!id) throw new Error(`Not a usable blob id: ${blobId}`);
  try {
    await files(app).revokeShares({ blobId: id });
  } finally {
    after();
  }
}

/** Withdraws every share link of the conversation `contextId` (`revokeShares` with no file); admins only. */
export async function revokeAllShares(contextId: string): Promise<void> {
  const app = requireApp(contextId, "revokeAllShares");
  try {
    await files(app).revokeShares({ blobId: null });
  } finally {
    after();
  }
}

/**
 * Forgets a file of the conversation on screen (or `contextId`) that you
 * uploaded and no message or profile names yet (`discardUpload`): an
 * attachment taken off before sending. Anything else is kept; a caller treats
 * this as best-effort cleanup.
 */
export async function deleteBlob(blobId: string, contextId?: string): Promise<void> {
  const id = toBlobIdHex(blobId);
  const app = (contextId ?? getContextId() ?? "").trim();
  if (!id || !app) return;
  try {
    await files(app).discardUpload({ blobId: id });
  } finally {
    after();
  }
}

/** A 404 (or a `NotFound` from `downloadFile`), however the transport surfaced it. */
export function isNotFound(e: unknown): boolean {
  const status = (e as { status?: number })?.status;
  if (status === 404) return true;
  const message = e instanceof Error ? e.message : String(e ?? "");
  return /\b404\b|not found/i.test(message);
}
