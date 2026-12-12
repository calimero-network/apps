import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WRITERS, pickWriter } from "./ai/insightsProtocol";
import { cacheDiskPath, isModelStored, listStoredModels, missingModels, removeStoredModel, repoOf, siteSettingsUrl, sizeOf } from "./lib/storedModels";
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

  it("counts a notes model as stored only with the q4 weights it loads, not the old q4f16 ones", async () => {
    const qwen = WRITERS.better.repo;
    const old = fakeStore({ [hf(qwen, "onnx/model_q4f16.onnx")]: 1 }).store;
    expect(await isModelStored(qwen, old)).toBe(false);
    expect(await missingModels([qwen], old)).toEqual([qwen]);
    const now = fakeStore({ [hf(qwen, "onnx/model_q4.onnx")]: 1 }).store;
    expect(await isModelStored(qwen, now)).toBe(true);
    expect(await missingModels([qwen], now)).toEqual([]);
  });

  it("does not count the 1.5B a browser downloaded earlier as the notes model the page runs now (the 0.5B)", async () => {
    const page = WRITERS[pickWriter()].repo;
    expect(page).toBe("onnx-community/Qwen2.5-0.5B-Instruct");
    const big = fakeStore({ [hf(WRITERS.better.repo, "onnx/model_q4.onnx")]: 1 }).store;
    expect(await isModelStored(page, big)).toBe(false);
    expect(await missingModels([page], big)).toEqual([page]);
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

  it("says where the models are kept, with the total, and copies the site's Chrome settings address", async () => {
    const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void (copied = t) } });
    const { store } = fakeStore({
      [hf("onnx-community/whisper-base", "onnx/encoder_model.onnx")]: 30_000_000,
      [hf("onnx-community/whisper-base", "onnx/decoder_model_merged.onnx")]: 47_000_000,
      [hf("SamLowe/roberta-base-go_emotions-onnx", "onnx/model_quantized.onnx")]: 125_000_000,
    });
    render(<StoredModels store={store} origin="https://sylence.apps.calimero.network" userAgent={MAC} />);
    expect((await screen.findByTestId("stored-total")).textContent).toBe("202 MB in all");
    const where = screen.getByTestId("stored-where");
    expect(where.textContent).toMatch(/this browser.s storage for this site \(Cache Storage\), not as files in a\s+folder/);
    expect(where.textContent).toContain("~/Library/Application Support/Google/Chrome/<Profile>/Service Worker/CacheStorage");
    fireEvent.click(screen.getByTestId("stored-copy"));
    await waitFor(() => expect(copied).toBe("chrome://settings/content/siteDetails?site=https%3A%2F%2Fsylence.apps.calimero.network"));
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  it("offers no chrome:// address outside Chromium, and no disk path off a Mac", async () => {
    const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:131.0) Gecko/20100101 Firefox/131.0";
    render(<StoredModels store={fakeStore({}).store} origin="https://x.test" userAgent={FIREFOX} />);
    await screen.findByText("Nothing downloaded yet.");
    expect(screen.queryByTestId("stored-copy")).toBeNull();
    expect(cacheDiskPath(FIREFOX)).toBeNull();
    expect(cacheDiskPath("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0")).toBeNull();
    expect(siteSettingsUrl("http://localhost:5173")).toBe("chrome://settings/content/siteDetails?site=http%3A%2F%2Flocalhost%3A5173");
  });
});
