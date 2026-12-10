import { beforeEach, describe, expect, it, vi } from "vitest";

const addElements = vi.fn();
const deleteElements = vi.fn(async () => {});
vi.mock("../api/elementBatch", () => ({
  addElements: (...a: unknown[]) => addElements(...a),
  deleteElements: (...a: unknown[]) => deleteElements(...(a as [])),
}));
vi.mock("../api/rpc", () => ({
  design: () => ({ clearComments: async () => {}, updateBoard: async () => {}, addComment: async () => {}, addReply: async () => {} }),
  i64: (n: number) => n,
  readElements: async () => [],
}));

import { importProject, type ProjectSnapshot } from "./projectFile";

const snapshot = { version: 1, exportedAt: 0, boardName: "", boardDescription: "", elements: [{ id: "a" }], comments: [] } as unknown as ProjectSnapshot;

describe("importProject", () => {
  beforeEach(() => {
    addElements.mockReset();
  });

  it("rejects when a chunk of elements fails to write", async () => {
    addElements.mockImplementation(async (_c: string, _e: unknown, onError: (m: string, e: unknown) => void) => {
      onError("add_elements", new Error("boom"));
    });
    await expect(importProject("ctx", snapshot)).rejects.toThrow("boom");
  });

  it("resolves when every chunk lands", async () => {
    addElements.mockResolvedValue(undefined);
    await expect(importProject("ctx", snapshot)).resolves.toBeUndefined();
  });
});
