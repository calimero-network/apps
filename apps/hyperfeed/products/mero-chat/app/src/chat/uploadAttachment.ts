import { shrinkImage } from "@calimero-apps/image-shrink";
import { getContextId } from "../api/calimero";
import { uploadBlobDirect } from "../api/dataSource/groupApiDataSource";
import type { ChatFile, FileObject } from "../types/Common";

/**
 * Upload one composer attachment and describe it the way the composer holds it.
 *
 * Shared by the upload popup and drag-and-drop onto the composer, so both
 * reach the node the same way. Images are shrunk first.
 * Throws with a user-facing message; the caller owns the toast.
 * The returned `previewUrl` is the caller's to revoke.
 */
export async function uploadChatAttachment(file: globalThis.File): Promise<ChatFile> {
  // No context, no upload. A blob announced to nobody is stored on this node
  // and invisible to every other member of the channel, and it looks like it
  // worked because our own node has the bytes. This is the last point where
  // the user can still be told.
  const contextId = getContextId();
  if (!contextId) {
    throw new Error(
      "Open a channel before attaching a file — an attachment is stored against the conversation it belongs to.",
    );
  }

  const upload = await shrinkImage(file);
  const res = await uploadBlobDirect(upload, contextId);
  if (res.error || !res.data?.blobId) {
    throw new Error(res.error?.message || "Failed to upload attachment");
  }

  const fileObject: FileObject = {
    blobId: res.data.blobId,
    name: upload.type === file.type ? file.name : renamedFor(file.name, upload.type),
    size: upload.size,
    type: upload.type,
    uploadedAt: Date.now(),
  };
  return { file: fileObject, previewUrl: URL.createObjectURL(upload) };
}

/** `name` with the extension of `type`, for an image re-encoded on upload. */
function renamedFor(name: string, type: string): string {
  const ext = type === "image/jpeg" ? "jpg" : type.split("/")[1];
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}.${ext}`;
}
