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

// The node drops a file once no element names it, so an element that comes back
// after a delete needs its file put again; identical bytes give the same id.
async function reuploadFiles(contextId: string, restored: Element[]): Promise<void> {
  const blobIds = new Set<string>();
  for (const e of restored) {
    if ((e.data.kind === "image" || e.data.kind === "svg") && e.data.blobId) blobIds.add(e.data.blobId);
  }
  for (const id of blobIds) {
    const bytes = await getCachedBlob(id);
    if (bytes) await uploadBlob(bytes, contextId).catch(() => {});
  }
}

async function writePlan(contextId: string, p: HistoryPlan | null, had: Set<string>, onError: OnBatchError): Promise<void> {
  if (!p) return;
  await reuploadFiles(contextId, p.upserts.filter((e) => !had.has(e.id)));
  if (p.upserts.length > 0) await addElements(contextId, p.upserts, onError);
  if (p.deletes.length > 0) {
    // Board size before the delete, as `deleteElements` sizes its chunks from it.
    const boardSize = useCanvasStore.getState().elements.length + p.deletes.length;
    await deleteElements(contextId, p.deletes, boardSize, onError);
  }
}
