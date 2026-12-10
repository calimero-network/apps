import { beforeEach, describe, expect, it, vi } from "vitest";

const addElements = vi.fn(async () => {});
const deleteElements = vi.fn(async () => {});
vi.mock("./elementBatch", () => ({
  addElements: (...a: unknown[]) => addElements(...(a as [])),
  deleteElements: (...a: unknown[]) => deleteElements(...(a as [])),
}));

const uploadBlob = vi.fn(async () => ({ blobId: "" }));
vi.mock("./rpc", () => ({ uploadBlob: (...a: unknown[]) => uploadBlob(...(a as [])) }));
const cached = new Map<string, ArrayBuffer>();
vi.mock("../utils/blobCache", () => ({ getCachedBlob: async (id: string) => cached.get(id) ?? null }));

import { redoOnBoard, undoOnBoard } from "./history";
import { useCanvasStore } from "../store/canvasStore";
import { registerPendingWrite } from "../store/history";
import type { Element } from "../types";

const rect = (id: string, x = 0): Element => ({
  id, data: { kind: "rect" }, x, y: 0, width: 10, height: 10, rotation: 0,
  fill: "#fff", stroke: "#000", strokeWidth: 1, opacity: 100, layerIndex: 0,
  createdBy: "", createdAt: 0, updatedAt: 0,
});

describe("undo / redo on the board", () => {
  const onError = vi.fn();

  beforeEach(() => {
    addElements.mockClear();
    deleteElements.mockClear();
    uploadBlob.mockReset();
    onError.mockClear();
    cached.clear();
    useCanvasStore.setState({ elements: [], undoStack: [], redoStack: [], historyOpen: false, elementLabels: {} });
  });

  // The bug: undo only changed this tab's store, so the node — and every
  // teammate, and this tab's next sync — kept the edit.
  it("writes the undone move to the node", async () => {
    const s = useCanvasStore.getState();
    s.setElements([rect("a", 0)]);
    s.snapshot();
    s.upsertElement(rect("a", 50));
    await undoOnBoard("ctx", onError);
    expect(addElements).toHaveBeenCalledTimes(1);
    const [ctx, written] = addElements.mock.calls[0] as unknown as [string, Element[]];
    expect(ctx).toBe("ctx");
    expect(written.map((e) => [e.id, e.x])).toEqual([["a", 0]]);
    expect(deleteElements).not.toHaveBeenCalled();
  });

  it("deletes an undone create from the node, and redo writes it back", async () => {
    const s = useCanvasStore.getState();
    s.snapshot();
    s.upsertElement(rect("b"));
    await undoOnBoard("ctx", onError);
    expect(deleteElements).toHaveBeenCalledWith("ctx", ["b"], 1, onError);
    await redoOnBoard("ctx", onError);
    const [, written] = addElements.mock.calls[0] as unknown as [string, Element[]];
    expect(written.map((e) => e.id)).toEqual(["b"]);
  });

  it("puts the file back before an undone delete re-adds an image element", async () => {
    const img: Element = { ...rect("i"), data: { kind: "image", naturalWidth: 1, naturalHeight: 1, blobId: "f1" } };
    cached.set("f1", new ArrayBuffer(3));
    const s = useCanvasStore.getState();
    s.setElements([img]);
    s.snapshot();
    s.removeElement("i");
    await undoOnBoard("ctx", onError);
    expect(uploadBlob).toHaveBeenCalledTimes(1);
    expect(uploadBlob.mock.calls[0]).toEqual([cached.get("f1"), "ctx"]);
    expect(uploadBlob.mock.invocationCallOrder[0]).toBeLessThan(addElements.mock.invocationCallOrder[0]);
  });

  it("reports a missing local copy and still writes the element", async () => {
    const img: Element = { ...rect("i"), data: { kind: "image", naturalWidth: 1, naturalHeight: 1, blobId: "gone" } };
    const s = useCanvasStore.getState();
    s.setElements([img]);
    s.snapshot();
    s.removeElement("i");
    await undoOnBoard("ctx", onError);
    expect(onError).toHaveBeenCalledWith("upload_blob", expect.any(Error));
    expect(uploadBlob).not.toHaveBeenCalled();
    const [, written] = addElements.mock.calls[0] as unknown as [string, Element[]];
    expect(written.map((e) => e.id)).toEqual(["i"]);
  });

  it("reports a failed re-upload and still writes every restored element", async () => {
    const img: Element = { ...rect("i"), data: { kind: "image", naturalWidth: 1, naturalHeight: 1, blobId: "f1" } };
    cached.set("f1", new ArrayBuffer(3));
    uploadBlob.mockRejectedValueOnce(new Error("offline"));
    const s = useCanvasStore.getState();
    s.setElements([img, rect("r")]);
    s.snapshot();
    s.removeElement("i");
    s.removeElement("r");
    await undoOnBoard("ctx", onError);
    expect(onError).toHaveBeenCalledWith("upload_blob", expect.objectContaining({ message: "offline" }));
    const [, written] = addElements.mock.calls[0] as unknown as [string, Element[]];
    expect(written.map((e) => e.id).sort()).toEqual(["i", "r"]);
  });

  it("does not re-upload for an undone edit of an element still on the board", async () => {
    const img: Element = { ...rect("i"), data: { kind: "image", naturalWidth: 1, naturalHeight: 1, blobId: "f1" } };
    cached.set("f1", new ArrayBuffer(3));
    const s = useCanvasStore.getState();
    s.setElements([img]);
    s.snapshot();
    s.upsertElement({ ...img, x: 40 });
    await undoOnBoard("ctx", onError);
    expect(uploadBlob).not.toHaveBeenCalled();
    expect(addElements).toHaveBeenCalledTimes(1);
  });

  it("sends a held inspector write before the undo, so the undo lands last", async () => {
    const order: string[] = [];
    const unregister = registerPendingWrite(() => order.push("held"));
    addElements.mockImplementationOnce(async () => { order.push("undo"); });
    const s = useCanvasStore.getState();
    s.setElements([rect("a", 0)]);
    s.snapshot();
    s.upsertElement(rect("a", 50));
    await undoOnBoard("ctx", onError);
    unregister();
    expect(order).toEqual(["held", "undo"]);
  });

  it("writes nothing when there is nothing to undo", async () => {
    await undoOnBoard("ctx", onError);
    expect(addElements).not.toHaveBeenCalled();
    expect(deleteElements).not.toHaveBeenCalled();
  });
});
