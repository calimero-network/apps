/**
 * The AI models this browser keeps for the page (transformers.js's Cache
 * Storage, "transformers-cache"): listed with their size, and removable to
 * free the space. They are not files in a folder the page could open: only
 * this site can read them, and the browser drops them when its data is cleared.
 */
import { WRITERS } from "../ai/insightsProtocol";

const CACHE = "transformers-cache";

/** Repos whose weights are one file at the page's dtype: only that file counts as the model being here. */
const WEIGHTS: ReadonlyMap<string, string> = new Map(Object.values(WRITERS).map((w) => [w.repo, w.weights]));

/** Whether `url` is a weights file of `repo` that the page loads. */
function isWeights(url: string, repo: string): boolean {
  const path = new URL(url).pathname;
  const file = WEIGHTS.get(repo);
  return file ? path.endsWith(`/${file}`) : /\.onnx(_data)?$/.test(path);
}

/** What each pinned model is for, as a person reads it. */
export const MODEL_NAMES: Readonly<Record<string, string>> = {
  "onnx-community/whisper-large-v3-turbo": "Speech to text · Whisper large-v3 turbo",
  "onnx-community/whisper-base": "Speech to text · Whisper base",
  "onnx-community/moonshine-base-ONNX": "Speech to text · Moonshine base",
  "onnx-community/moonshine-tiny-ONNX": "Speech to text · Moonshine tiny",
  "onnx-community/pyannote-segmentation-3.0": "Telling voices apart · pyannote",
  "onnx-community/wespeaker-voxceleb-resnet34-LM": "Voice prints · WeSpeaker",
  "SamLowe/roberta-base-go_emotions-onnx": "Tone and emotions · GoEmotions",
  "onnx-community/Qwen2.5-0.5B-Instruct": "Profiles and notes · Qwen2.5 0.5B",
  "onnx-community/Qwen2.5-1.5B-Instruct": "Profiles and notes · Qwen2.5 1.5B",
};

export interface StoredModel {
  repo: string;
  name: string;
  /** From the stored files' `Content-Length`; 0 where none says. */
  bytes: number;
}

/** `org/name` of a Hugging Face file URL (`https://huggingface.co/{org}/{name}/resolve/…`), or null. */
export function repoOf(url: string): string | null {
  const m = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\//.exec(url);
  return m ? (m[1] ?? null) : null;
}

/** Every model with files in the cache, largest first. Empty where Cache Storage is unavailable. */
export async function listStoredModels(store: CacheStorage | undefined = globalThis.caches): Promise<StoredModel[]> {
  if (!store) return [];
  try {
    const cache = await store.open(CACHE);
    const sizes = new Map<string, number>();
    for (const req of await cache.keys()) {
      const repo = repoOf(req.url);
      if (!repo) continue;
      const res = await cache.match(req);
      const len = Number(res?.headers.get("content-length") ?? 0);
      sizes.set(repo, (sizes.get(repo) ?? 0) + (Number.isFinite(len) ? len : 0));
    }
    return [...sizes]
      .map(([repo, bytes]) => ({ repo, name: MODEL_NAMES[repo] ?? repo, bytes }))
      .sort((a, b) => b.bytes - a.bytes);
  } catch {
    return [];
  }
}

/** Removes every stored file of `repo`; how many went. */
export async function removeStoredModel(repo: string, store: CacheStorage | undefined = globalThis.caches): Promise<number> {
  if (!store) return 0;
  const cache = await store.open(CACHE);
  const mine = (await cache.keys()).filter((r) => repoOf(r.url) === repo);
  await Promise.all(mine.map((r) => cache.delete(r)));
  return mine.length;
}

/** "1.5 GB", "125 MB", "—" when unknown. */
export function sizeOf(bytes: number): string {
  if (!bytes) return "—";
  const mb = bytes / 1_000_000;
  return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`;
}

/**
 * Whether `repo`'s weights are already in this browser (its `.onnx` files,
 * or a writer's file at the page's dtype), so loading it reads the disk instead of downloading.
 * False where Cache Storage is unavailable.
 */
export async function isModelStored(repo: string, store: CacheStorage | undefined = globalThis.caches): Promise<boolean> {
  if (!store) return false;
  try {
    const cache = await store.open(CACHE);
    return (await cache.keys()).some((r) => repoOf(r.url) === repo && isWeights(r.url, repo));
  } catch {
    return false;
  }
}

/**
 * Which of `repos` are not in this browser yet (no `.onnx` weights cached), in
 * the order given; the cache is opened once. Every repo where Cache Storage is
 * unavailable.
 */
export async function missingModels(repos: readonly string[], store: CacheStorage | undefined = globalThis.caches): Promise<string[]> {
  const wanted = [...new Set(repos)];
  if (!store) return wanted;
  try {
    const cache = await store.open(CACHE);
    const stored = new Set<string>();
    for (const r of await cache.keys()) {
      const repo = repoOf(r.url);
      if (repo && isWeights(r.url, repo)) stored.add(repo);
    }
    return wanted.filter((repo) => !stored.has(repo));
  } catch {
    return wanted;
  }
}

/**
 * Chrome's settings page for one site's stored data (`origin` as
 * `https://host`), where the person can see and clear it. A page cannot open a
 * chrome:// address itself; it can only be pasted into the address bar.
 */
export function siteSettingsUrl(origin: string): string {
  return `chrome://settings/content/siteDetails?site=${encodeURIComponent(origin)}`;
}

/** A Chromium browser (Chrome, Edge, Brave…), which takes chrome:// addresses. */
export function isChromium(userAgent: string = globalThis.navigator?.userAgent ?? ""): boolean {
  return /Chrome\//.test(userAgent);
}

/**
 * Where Chrome keeps Cache Storage on disk on a Mac: one folder per profile,
 * shared by every site and named by hashes, not by site. Elsewhere `null`.
 */
export function cacheDiskPath(userAgent: string = globalThis.navigator?.userAgent ?? ""): string | null {
  if (/Macintosh|Mac OS X/.test(userAgent) && !/iPhone|iPad/.test(userAgent) && isChromium(userAgent)) {
    return "~/Library/Application Support/Google/Chrome/<Profile>/Service Worker/CacheStorage";
  }
  return null;
}
