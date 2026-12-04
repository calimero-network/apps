import { TIERS } from "../../../extension/src/lib/tiers";
import { EMOTION_MODEL, WRITERS } from "../ai/insightsProtocol";
import { VOICE_MODELS } from "../ai/speechProtocol";
import { revisionOf } from "../ai/models";
import { MODEL_NAMES } from "./storedModels";

/** A model the page is about to download, as the download dialog lists it. */
export interface ModelToDownload {
  repo: string;
  /** What it is for, as a person reads it. */
  name: string;
  /** Download size, MB; 0 when unknown. */
  sizeMb: number;
  /** Its Hugging Face page at the pinned commit. */
  href: string;
}

/** Download size (MB) of every model the page loads, from the model constants. */
export const MODEL_SIZES_MB: Readonly<Record<string, number>> = {
  [EMOTION_MODEL.repo]: EMOTION_MODEL.sizeMb,
  [WRITERS.small.repo]: WRITERS.small.sizeMb,
  [WRITERS.better.repo]: WRITERS.better.sizeMb,
  [TIERS.best.repo]: TIERS.best.sizeMb,
  [TIERS.balanced.repo]: TIERS.balanced.sizeMb,
  [TIERS.light.repo]: TIERS.light.sizeMb,
  [TIERS.ultralight.repo]: TIERS.ultralight.sizeMb,
  [VOICE_MODELS.segmentation.repo]: VOICE_MODELS.segmentation.sizeMb,
  [VOICE_MODELS.embedding.repo]: VOICE_MODELS.embedding.sizeMb,
};

/** `https://huggingface.co/{repo}/tree/{sha}`: the files at the commit the page runs. */
export function modelPage(repo: string): string {
  return `https://huggingface.co/${repo}/tree/${revisionOf(repo)}`;
}

export function modelToDownload(repo: string): ModelToDownload {
  return {
    repo,
    name: MODEL_NAMES[repo] ?? repo,
    sizeMb: MODEL_SIZES_MB[repo] ?? 0,
    href: modelPage(repo),
  };
}

/** "125 MB", "1.2 GB". */
export function formatMb(mb: number): string {
  if (!mb) return "size unknown";
  return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`;
}
