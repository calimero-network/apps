import type { TierId } from "../../../extension/src/lib/tiers";
import type { TimedChunk, Turn } from "../lib/upload";

/** `load` and `voices` download models (the speech model, then the voice models); the others run them. */
export type SpeechStage = "load" | "transcribe" | "voices" | "diarize";

/** Page → speech worker. */
export type ToSpeech =
  | {
      type: "run";
      /** 16 kHz mono. */
      audio: Float32Array;
      /** BCP 47 code, "" to detect. */
      language: string;
      /** The speech model (extension/src/lib/tiers.ts): Whisper turbo on the GPU, Whisper base or Moonshine on the processor. */
      tier: TierId;
    }
  | {
      /** Start downloading the voice models before the audio is decoded; a later `voices` uses them. Answers only progress. */
      type: "prepare";
    }
  | {
      /** Only tell the voices apart (no transcript): the lines are there already. Answers `done` with no chunks. */
      type: "voices";
      /** 16 kHz mono. */
      audio: Float32Array;
    };

/** Speech worker → page. */
export type FromSpeech =
  | {
      type: "progress";
      stage: SpeechStage;
      fraction: number;
      /** While downloading: bytes so far and in all, over every file of the stage. */
      bytes?: { loaded: number; total: number };
    }
  | { type: "model"; modelId: string; name: string }
  | { type: "done"; chunks: TimedChunk[]; turns: Turn[] }
  | { type: "error"; error: string };

/** The voice models (8-bit): pyannote finds the voices in each window, WeSpeaker tells which are the same person. Sizes are the q8 `.onnx` files. */
export const VOICE_MODELS = {
  segmentation: { repo: "onnx-community/pyannote-segmentation-3.0", sizeMb: 2 },
  embedding: { repo: "onnx-community/wespeaker-voxceleb-resnet34-LM", sizeMb: 7 },
} as const;
