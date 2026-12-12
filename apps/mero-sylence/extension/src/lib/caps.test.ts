import { describe, expect, it } from "vitest";
import {
  MODEL_CACHE,
  cacheLocation,
  cachedNotes,
  cachedTiers,
  cachedUrls,
  detectCaps,
  forgetCachedUrls,
  notesFiles,
  onnxFile,
  removeRepo,
  removeTier,
  repoOf,
  storedModels,
  tierFiles,
} from "./caps";

const hf = (repo: string, file: string) => `https://huggingface.co/${repo}/resolve/main/${file}`;

/** A Cache Storage holding `files` (url → size), counting how often its keys are read. */
function fakeStore(files: Record<string, number | null>, opened: string[] = []) {
  const urls = Object.keys(files);
  const deleted: string[] = [];
  let reads = 0;
  const cache = {
    keys: async () => {
      reads++;
      return urls.filter((u) => !deleted.includes(u)).map((url) => ({ url }));
    },
    match: async (r: { url: string }) => {
      const size = files[r.url];
      return size === null
        ? new Response(new Uint8Array(3)) // no Content-Length: the body is measured
        : { headers: new Headers({ "content-length": String(size) }), blob: async () => new Blob([]) };
    },
    delete: async (r: { url: string }) => (deleted.push(r.url), true),
  };
  const store = {
    open: async (name: string) => {
      opened.push(name);
      return cache;
    },
  } as unknown as CacheStorage;
  return { store, deleted, reads: () => reads };
}

describe("model file names", () => {
  it("follow transformers.js's dtype suffixes", () => {
    expect(onnxFile("encoder_model", "q8")).toBe("onnx/encoder_model_quantized.onnx");
    expect(onnxFile("encoder_model", "fp32")).toBe("onnx/encoder_model.onnx");
    expect(tierFiles("best")).toEqual(["onnx/encoder_model_fp16.onnx", "onnx/decoder_model_merged_q4f16.onnx"]);
    expect(tierFiles("balanced")).toEqual(["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"]);
    expect(notesFiles("small")).toEqual(["onnx/model_q4.onnx"]);
  });

  it("reads the repository from a Hugging Face URL", () => {
    expect(repoOf(hf("onnx-community/whisper-base", "onnx/a.onnx"))).toBe("onnx-community/whisper-base");
    expect(repoOf("https://example.com/x")).toBeNull();
  });
});

describe("cachedTiers", () => {
  const store = (urls: string[]) => fakeStore(Object.fromEntries(urls.map((u) => [u, 1]))).store;

  it("names a tier once both its encoder and decoder are cached", async () => {
    const urls = [
      hf("onnx-community/whisper-large-v3-turbo", "onnx/encoder_model_fp16.onnx"),
      hf("onnx-community/whisper-large-v3-turbo", "onnx/decoder_model_merged_q4f16.onnx"),
      hf("onnx-community/moonshine-base-ONNX", "onnx/encoder_model_quantized.onnx"),
    ];
    expect(await cachedTiers(store(urls))).toEqual(["best"]);
  });

  it("needs the exact files the tier loads, not any two .onnx files of its repository", async () => {
    const urls = [
      // Another precision of whisper-base, as an older version or the web app might have fetched.
      hf("onnx-community/whisper-base", "onnx/encoder_model.onnx"),
      hf("onnx-community/whisper-base", "onnx/decoder_model_merged.onnx"),
      // whisper-base.en is a different repository.
      hf("onnx-community/whisper-base.en", "onnx/encoder_model_quantized.onnx"),
      hf("onnx-community/whisper-base.en", "onnx/decoder_model_merged_quantized.onnx"),
    ];
    expect(await cachedTiers(store(urls))).toEqual([]);
    expect(
      await cachedTiers(
        store([hf("onnx-community/whisper-base", "onnx/encoder_model_quantized.onnx"), hf("onnx-community/whisper-base", "onnx/decoder_model_merged_quantized.onnx")]),
      ),
    ).toEqual(["balanced"]);
  });

  it("opens transformers.js's cache by its exact name", async () => {
    const opened: string[] = [];
    await cachedTiers(fakeStore({}, opened).store);
    expect(opened).toEqual([MODEL_CACHE]);
    expect(MODEL_CACHE).toBe("transformers-cache");
  });

  it("is empty without Cache Storage, or when it fails", async () => {
    expect(await cachedTiers(undefined)).toEqual([]);
    expect(await cachedTiers({ open: async () => Promise.reject(new Error("no")) } as unknown as CacheStorage)).toEqual([]);
  });
});

describe("cachedNotes", () => {
  it("needs the q4 weights: the q4f16 ones answer only \"!!!!\" on WebGPU, so they don't count", async () => {
    const q4f16 = fakeStore({ [hf("onnx-community/Qwen2.5-0.5B-Instruct", "onnx/model_q4f16.onnx")]: 1 }).store;
    expect(await cachedNotes(q4f16)).toEqual([]);
    const q4 = fakeStore({ [hf("onnx-community/Qwen2.5-1.5B-Instruct", "onnx/model_q4.onnx")]: 1 }).store;
    expect(await cachedNotes(q4)).toEqual(["better"]);
  });
});

describe("cachedUrls", () => {
  it("reads the cache once for callers that may share, and again when asked fresh", async () => {
    const f = fakeStore({ [hf("onnx-community/whisper-base", "onnx/x.onnx")]: 1 });
    await cachedUrls(f.store, true);
    await cachedUrls(f.store, false);
    await cachedUrls(f.store, false);
    expect(f.reads()).toBe(1);
    await cachedUrls(f.store, true);
    expect(f.reads()).toBe(2);
    forgetCachedUrls(f.store);
    await cachedUrls(f.store, false);
    expect(f.reads()).toBe(3);
  });

  it("detectCaps shares one read of the cache when not fresh", async () => {
    const f = fakeStore({});
    Object.defineProperty(globalThis, "caches", { configurable: true, value: f.store });
    await detectCaps(navigator, { fresh: false });
    await detectCaps(navigator, { fresh: false });
    expect(f.reads()).toBe(1);
    await detectCaps(navigator);
    expect(f.reads()).toBe(2);
  });
});

describe("removing models", () => {
  it("removeTier deletes only that tier's files", async () => {
    const f = fakeStore({
      [hf("onnx-community/whisper-base", "onnx/encoder_model.onnx")]: 1,
      [hf("onnx-community/whisper-base", "config.json")]: 1,
      [hf("onnx-community/moonshine-base-ONNX", "onnx/encoder_model_quantized.onnx")]: 1,
    });
    expect(await removeTier("balanced", f.store)).toBe(2);
    expect(f.deleted.every((u) => u.includes("/onnx-community/whisper-base/"))).toBe(true);
  });

  it("removeRepo forgets the remembered read", async () => {
    const f = fakeStore({ [hf("onnx-community/Qwen2.5-0.5B-Instruct", "onnx/model_q4.onnx")]: 1 });
    expect(await cachedNotes(f.store)).toEqual(["small"]);
    await cachedUrls(f.store, false);
    await removeRepo("onnx-community/Qwen2.5-0.5B-Instruct", f.store);
    // A shared read after removing sees the cache as it is now, not the remembered list.
    expect(await cachedUrls(f.store, false)).toEqual([]);
  });
});

describe("storedModels", () => {
  it("lists speech and notes models with their size, a stopped download included", async () => {
    const f = fakeStore({
      [hf("onnx-community/whisper-base", "onnx/encoder_model_quantized.onnx")]: 20_000_000,
      [hf("onnx-community/whisper-base", "onnx/decoder_model_merged_quantized.onnx")]: 50_000_000,
      [hf("onnx-community/whisper-base", "config.json")]: null,
      [hf("onnx-community/Qwen2.5-0.5B-Instruct", "onnx/model_q4.onnx")]: 780_000_000,
      [hf("onnx-community/moonshine-tiny-ONNX", "onnx/encoder_model_quantized.onnx")]: 8_000_000,
      [hf("someone/else", "onnx/model.onnx")]: 9,
    });
    const list = await storedModels(f.store);
    expect(list).toEqual([
      { kind: "speech", id: "balanced", name: "Whisper base", repo: "onnx-community/whisper-base", complete: true, bytes: 70_000_003 },
      { kind: "speech", id: "ultralight", name: "Moonshine tiny", repo: "onnx-community/moonshine-tiny-ONNX", complete: false, bytes: 8_000_000 },
      { kind: "notes", id: "small", name: "Qwen2.5 0.5B", repo: "onnx-community/Qwen2.5-0.5B-Instruct", complete: true, bytes: 780_000_000 },
    ]);
  });

  it("is empty without Cache Storage", async () => {
    expect(await storedModels(undefined)).toEqual([]);
  });
});

describe("cacheLocation", () => {
  it("names the Mac folder, and nothing elsewhere", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
    expect(cacheLocation(mac)).toBe("~/Library/Application Support/Google/Chrome/<Profile>/Service Worker/CacheStorage");
    expect(cacheLocation("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0")).toBeNull();
    expect(cacheLocation("Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0")).toBeNull();
  });
});
