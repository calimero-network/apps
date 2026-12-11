import { describe, it, expect, beforeEach, vi } from "vitest";
import { useEditorStore } from "./editorStore";
import { makeLayer } from "../test/factories";

const s = () => useEditorStore.getState();

// A document as a fresh page load leaves it: one layer, its earlier states seeded, nothing in memory.
function reload(stored: string[]) {
  useEditorStore.setState({
    layers: [], selectedLayerId: null, selectedLayerIds: [], undoStack: [], redoStack: [],
    storedStates: {}, storedBackend: null,
  });
  s().setLayers([makeLayer({ id: "a", blobId: "cur", width: 10, height: 10 })]);
  s().selectLayer("a");
  s().seedStoredStates("a", stored);
}

function backend(held: string[]) {
  const b = {
    restore: vi.fn(async (_layer: string, blobId: string) => (held.includes(blobId) ? `data:${blobId}` : null)),
    exhausted: vi.fn(),
  };
  s().setStoredBackend(b);
  return b;
}

const blobOf = () => s().layers[0].blobId;

describe("undo past the in-memory stack", () => {
  beforeEach(() => reload(["s1", "s2"]));

  it("restores the newest stored state after a reload", async () => {
    const b = backend(["s1", "s2"]);
    await s().undo();
    expect(b.restore).toHaveBeenCalledWith("a", "s2");
    expect(blobOf()).toBe("s2");
    expect(s().storedStates.a).toEqual(["s1"]);
  });

  it("steps back to the oldest held state, then stops without a message", async () => {
    const b = backend(["s1", "s2"]);
    await s().undo();
    await s().undo();
    expect(blobOf()).toBe("s1");
    await expect(Promise.resolve(s().undo())).resolves.toBeUndefined();
    expect(b.restore).toHaveBeenCalledTimes(2);
    expect(b.exhausted).not.toHaveBeenCalled();
    expect(blobOf()).toBe("s1");
  });

  it("skips an id the document no longer holds", async () => {
    const b = backend(["s1"]);
    await s().undo();
    expect(b.restore.mock.calls.map((c) => c[1])).toEqual(["s2", "s1"]);
    expect(blobOf()).toBe("s1");
    expect(b.exhausted).not.toHaveBeenCalled();
  });

  it("says undo is exhausted when no stored id is held", async () => {
    const b = backend([]);
    await s().undo();
    expect(b.exhausted).toHaveBeenCalledTimes(1);
    expect(blobOf()).toBe("cur");
    expect(s().storedStates.a).toEqual([]);
  });

  it("treats a failing restore as an unheld id and never throws", async () => {
    const b = backend(["s1"]);
    b.restore.mockImplementation(async () => { throw new Error("node down"); });
    await expect(Promise.resolve(s().undo())).resolves.toBeUndefined();
    expect(b.exhausted).toHaveBeenCalledTimes(1);
  });

  it("redoes the state it undid", async () => {
    backend(["s1", "s2"]);
    await s().undo();
    expect(s().redoStack).toHaveLength(1);
    await s().redo();
    expect(blobOf()).toBe("cur");
    expect(s().redoStack).toHaveLength(0);
  });

  it("uses the in-memory stack first", async () => {
    const b = backend(["s1", "s2"]);
    s().pushHistory([], "edit");
    await s().undo();
    expect(b.restore).not.toHaveBeenCalled();
    expect(s().undoStack).toHaveLength(0);
  });

  it("is a no-op without a backend", async () => {
    await expect(Promise.resolve(s().undo())).resolves.toBeUndefined();
    expect(blobOf()).toBe("cur");
  });
});

describe("seeding", () => {
  it("drops the layer's current file from its stored states", () => {
    reload([]);
    s().seedStoredStates("a", ["s1", "cur", "s2"]);
    expect(s().storedStates.a).toEqual(["s1", "s2"]);
  });
});
