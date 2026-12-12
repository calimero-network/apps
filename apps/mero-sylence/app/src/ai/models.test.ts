import { describe, expect, it, vi } from "vitest";
import { MODEL_REVISIONS, MODEL_UNREACHABLE, pinnedFetch, pinnedUrl } from "./models";
import { WRITERS, pickWriter } from "./insightsProtocol";
import { NOTES_MODELS } from "../../../extension/src/lib/notes";

const SHA = MODEL_REVISIONS["onnx-community/whisper-base"]!;

describe("pinnedUrl", () => {
  it("moves any ref of a listed repo to its pinned commit", () => {
    expect(pinnedUrl("https://huggingface.co/onnx-community/whisper-base/resolve/main/config.json")).toBe(
      `https://huggingface.co/onnx-community/whisper-base/resolve/${SHA}/config.json`,
    );
    expect(pinnedUrl(`https://huggingface.co/onnx-community/whisper-base/resolve/${SHA}/onnx/encoder_model.onnx`)).toBe(
      `https://huggingface.co/onnx-community/whisper-base/resolve/${SHA}/onnx/encoder_model.onnx`,
    );
  });
  it("refuses a repo that is not pinned, and Hugging Face URLs that are not file reads", () => {
    expect(() => pinnedUrl("https://huggingface.co/evil/model/resolve/main/config.json")).toThrow(/not a pinned model/);
    expect(() => pinnedUrl("https://huggingface.co/api/models/onnx-community/whisper-base")).toThrow(/unpinned/);
  });
  it("leaves other URLs alone", () => {
    expect(pinnedUrl("https://example.com/ort.wasm")).toBe("https://example.com/ort.wasm");
    expect(pinnedUrl("/assets/ort.wasm")).toBe("/assets/ort.wasm");
  });
});

describe("pinnedFetch", () => {
  it("fetches the pinned URL", async () => {
    const base = vi.fn(async () => new Response("ok"));
    await pinnedFetch(base as unknown as typeof fetch)("https://huggingface.co/onnx-community/whisper-base/resolve/main/config.json");
    expect(base).toHaveBeenCalledWith(`https://huggingface.co/onnx-community/whisper-base/resolve/${SHA}/config.json`, undefined);
  });

  it("says why when Hugging Face can't be reached (offline, or a page policy that refuses it)", async () => {
    const base = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(
      pinnedFetch(base as unknown as typeof fetch)("https://huggingface.co/onnx-community/whisper-base/resolve/main/config.json"),
    ).rejects.toThrow(MODEL_UNREACHABLE);
  });

  it("leaves an abort as it is", async () => {
    const abort = new DOMException("stopped", "AbortError");
    const base = vi.fn(async () => {
      throw abort;
    });
    await expect(
      pinnedFetch(base as unknown as typeof fetch)("https://huggingface.co/onnx-community/whisper-base/resolve/main/config.json"),
    ).rejects.toBe(abort);
  });
});

describe("WRITERS", () => {
  it('run the extension\'s notes models at its dtype (q4: q4f16 answers only "!!!!" on WebGPU), and load that file', () => {
    for (const id of ["small", "better"] as const) {
      const { repo, dtype, sizeMb } = NOTES_MODELS[id];
      expect(WRITERS[id]).toMatchObject({ repo, dtype, sizeMb, weights: `onnx/model_${dtype}.onnx` });
      expect(MODEL_REVISIONS[repo]).toBeTruthy();
    }
  });
});

describe("pickWriter", () => {
  it("runs the 0.5B (786 MB) on every laptop: the 1.5B's single 1.8 GB q4 file overflows onnxruntime-web's wasm heap", () => {
    expect(pickWriter()).toBe("small");
    expect(WRITERS[pickWriter()]).toMatchObject({ repo: "onnx-community/Qwen2.5-0.5B-Instruct", weights: "onnx/model_q4.onnx", sizeMb: 786 });
  });
});
