import type { ChatMessage } from "../lib/insights";

/** The emotion model the insights worker runs: GoEmotions (28 labels), 8-bit. */
export const EMOTION_MODEL = { repo: "SamLowe/roberta-base-go_emotions-onnx", dtype: "q8", sizeMb: 125, name: "go-emotions" } as const;

/** The writing models: the extension's Smart notes models (Qwen2.5 Instruct, WebGPU; extension/src/lib/notes.ts). */
export type WriterId = "small" | "better";

/**
 * At the extension's dtype, `q4`: the `q4f16` weights overflow on WebGPU and
 * answer "!!!!…" or nonsense. `weights` is the file that dtype loads, so a
 * browser holding only the old `q4f16` file counts as not having the model. The page
 * runs `small` only (`pickWriter`); `better` stays listed so its files can be found and removed.
 */
export const WRITERS: Record<WriterId, { name: string; repo: string; dtype: string; weights: string; sizeMb: number }> = {
  small: { name: "qwen2.5-0.5b", repo: "onnx-community/Qwen2.5-0.5B-Instruct", dtype: "q4", weights: "onnx/model_q4.onnx", sizeMb: 786 },
  better: { name: "qwen2.5-1.5b", repo: "onnx-community/Qwen2.5-1.5B-Instruct", dtype: "q4", weights: "onnx/model_q4.onnx", sizeMb: 1788 },
};

/**
 * The writer the page runs: "small" (Qwen2.5 0.5B, 786 MB) on every laptop. The 1.5B's
 * `q4` weights are one 1.8 GB file with no external data, which onnxruntime-web must
 * hold in its 4 GB wasm heap while it creates the session: that fails with
 * `std::bad_alloc` even on laptops with plenty of memory. Its other files are no
 * better (`q4f16` answers "!!!!" on WebGPU; fp16 is 3.1 GB of external data).
 */
export function pickWriter(): WriterId {
  return "small";
}

/** Page → insights worker. */
export type ToInsightsWorker =
  | { type: "classify"; id: number; texts: string[] }
  | { type: "loadWriter"; model: WriterId }
  /** `maxNewTokens`: the answer's budget, when not the notes model's (the lens's reviews take more). */
  | { type: "generate"; id: number; messages: ChatMessage[]; maxNewTokens?: number };

/** Insights worker → page. `fraction` is 0–1 of the current step. */
export type FromInsightsWorker =
  | { type: "progress"; step: "model" | "classify" | "writer"; fraction: number }
  | { type: "scores"; id: number; scores: Record<string, number>[] }
  | { type: "writerReady"; model: WriterId }
  | { type: "text"; id: number; text: string }
  | { type: "error"; id?: number; error: string };
