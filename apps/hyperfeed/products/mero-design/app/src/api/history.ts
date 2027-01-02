import { addElements, deleteElements, type OnBatchError } from "./elementBatch";
import { uploadBlob } from "./rpc";
import { getCachedBlob } from "../utils/blobCache";
import type { Element } from "../types";
import { useCanvasStore } from "../store/canvasStore";
import { flushPendingWrites, type HistoryPlan } from "../store/history";

/**
 * Undo and redo on the board, not just in this tab.
 *
 * The store works out what the step changes and shows it at once; this writes
 * the same thing to the node so every member — and this tab's next sync — sees
 * it. Restored elements go out whole through `add_elements`, which replaces an
 * existing id and keeps its creator, so one call covers a move, a restyle, a
 * rename and a re-created delete alike.
 */
export async function undoOnBoard(contextId: string, onError: OnBatchError): Promise<void> {
  flushPendingWrites();
  const had = idsOnBoard();
  await writePlan(contextId, useCanvasStore.getState().undo(), had, onError);
}

export async function redoOnBoard(contextId: string, onError: OnBatchError): Promise<void> {
  flushPendingWrites();
  const had = idsOnBoard();
  await writePlan(contextId, useCanvasStore.getState().redo(), had, onError);
}

const idsOnBoard = () => new Set(useCanvasStore.getState().elements.map((e) => e.id));

// The node drops a file a day after no element names it, so a restored element's
// file is put again (identical bytes give the same id). A failure is reported;
// the element is still written, as the local board already shows it.
async function reuploadFiles(contextId: string, restored: Element[], onError: OnBatchError): Promise<void> {
  const fileOf = (e: Element) => (e.data.kind === "image" || e.data.kind === "svg" ? (e.data.blobId ?? "") : "");
  for (const id of new Set(restored.map(fileOf).filter(Boolean))) {
    try {
      const bytes = await getCachedBlob(id);
      if (!bytes) throw new Error("The image is no longer on the board and this device no longer holds a copy, so the undo cannot bring it back.");
      await uploadBlob(bytes, contextId);
    } catch (e) {
      onError("upload_blob", e);
    }
  }
}

async function writePlan(contextId: string, p: HistoryPlan | null, had: Set<string>, onError: OnBatchError): Promise<void> {
  if (!p) return;
  await reuploadFiles(contextId, p.upserts.filter((e) => !had.has(e.id)), onError);
  if (p.upserts.length > 0) await addElements(contextId, p.upserts, onError);
  if (p.deletes.length > 0) {
    // Board size before the delete, as `deleteElements` sizes its chunks from it.
    const boardSize = useCanvasStore.getState().elements.length + p.deletes.length;
    await deleteElements(contextId, p.deletes, boardSize, onError);
  }
}
