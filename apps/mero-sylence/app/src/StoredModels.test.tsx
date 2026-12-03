import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { isModelStored, listStoredModels, removeStoredModel, repoOf, sizeOf } from "./lib/storedModels";
import { StoredModels } from "./StoredModels";

afterEach(cleanup);

const hf = (repo: string, file: string) => `https://huggingface.co/${repo}/resolve/abc/${file}`;

/** A Cache Storage holding `files` (url → bytes), as transformers.js leaves it. */
function fakeStore(files: Record<string, number>) {
  const entries = new Map(Object.entries(files));
  const cache = {
    keys: async () => [...entries.keys()].map((url) => ({ url }) as Request),
    match: async (r: Request) => new Response(null, { headers: { "content-length": String(entries.get(r.url) ?? 0) } }),
    delete: async (r: Request) => entries.delete(r.url),
  };
  return { store: { open: async () => cache } as unknown as CacheStorage, entries };
}

describe("stored models", () => {
  it("lists each model once with its files' size, largest first, and ignores other files", async () => {
    const { store } = fakeStore({
      [hf("onnx-community/whisper-base", "onnx/encoder_model.onnx")]: 30_000_000,
      [hf("onnx-community/whisper-base", "onnx/decoder_model_merged.onnx")]: 47_000_000,
      [hf("SamLowe/roberta-base-go_emotions-onnx", "onnx/model_quantized.onnx")]: 125_000_000,
      "https://example.com/ort.wasm": 9_000_000,
    });
    expect(await listStoredModels(store)).toEqual([
      { repo: "SamLowe/roberta-base-go_emotions-onnx", name: "Tone and emotions · GoEmotions", bytes: 125_000_000 },
      { repo: "onnx-community/whisper-base", name: "Speech to text · Whisper base", bytes: 77_000_000 },
    ]);
  });

  it("knows a model is stored only when its weights are", async () => {
    const emotion = "SamLowe/roberta-base-go_emotions-onnx";
    expect(await isModelStored(emotion, fakeStore({ [hf(emotion, "onnx/model_quantized.onnx")]: 1 }).store)).toBe(true);
    expect(await isModelStored(emotion, fakeStore({ [hf(emotion, "config.json")]: 1 }).store)).toBe(false);
    expect(await isModelStored(emotion, fakeStore({ [hf("onnx-community/whisper-base", "onnx/encoder_model.onnx")]: 1 }).store)).toBe(false);
    expect(await isModelStored(emotion, undefined)).toBe(false);
  });

  it("removes only that model's files", async () => {
    const { store, entries } = fakeStore({
      [hf("onnx-community/whisper-base", "config.json")]: 1,
      [hf("onnx-community/whisper-base", "onnx/encoder_model.onnx")]: 2,
      [hf("onnx-community/whisper-base-extra", "config.json")]: 3,
    });
    expect(await removeStoredModel("onnx-community/whisper-base", store)).toBe(2);
    expect([...entries.keys()]).toEqual([hf("onnx-community/whisper-base-extra", "config.json")]);
  });

  it("reads repos and sizes", () => {
    expect(repoOf(hf("a/b", "x.onnx"))).toBe("a/b");
    expect(repoOf("https://huggingface.co/api/models/a/b")).toBeNull();
    expect(sizeOf(1_467_000_000)).toBe("1.5 GB");
    expect(sizeOf(0)).toBe("—");
  });

  it("is empty without Cache Storage", async () => {
    expect(await listStoredModels(undefined)).toEqual([]);
  });

  it("shows the models and frees one on Remove", async () => {
    const { store, entries } = fakeStore({ [hf("SamLowe/roberta-base-go_emotions-onnx", "onnx/model_quantized.onnx")]: 125_000_000 });
    render(<StoredModels store={store} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove Tone and emotions · GoEmotions" }));
    await waitFor(() => expect(screen.getByText("Nothing downloaded yet.")).toBeTruthy());
    expect(entries.size).toBe(0);
  });
});
