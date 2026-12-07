import { TIERS, type TierId } from "./tiers";
import { NOTES_MODELS, type NotesModelId } from "./notes";
import type { Capabilities } from "./tiers";

type NavLike = Navigator & { userAgentData?: { mobile?: boolean; platform?: string } };

interface GpuLike {
  requestAdapter(): Promise<{ limits?: { maxBufferSize?: number } } | null>;
}

/** transformers.js's Cache Storage (`env.cacheKey`): every model file it fetched, keyed by its Hugging Face URL. */
export const MODEL_CACHE = "transformers-cache";

/** transformers.js's file suffix for each dtype (`DEFAULT_DTYPE_SUFFIX_MAPPING`). */
const DTYPE_SUFFIX: Record<string, string> = {
  fp32: "",
  fp16: "_fp16",
  int8: "_int8",
  uint8: "_uint8",
  q8: "_quantized",
  q4: "_q4",
  q4f16: "_q4f16",
  bnb4: "_bnb4",
};

/** The `.onnx` file transformers.js loads for one part of a model at `dtype`: `onnx/encoder_model_quantized.onnx`. */
export function onnxFile(part: string, dtype: Record<string, string> | string): string {
  const d = typeof dtype === "string" ? dtype : (dtype[part] ?? "fp32");
  return `onnx/${part}${DTYPE_SUFFIX[d] ?? `_${d}`}.onnx`;
}

/** The weight files a speech tier loads: its encoder and its merged decoder, at the tier's dtype. */
export function tierFiles(id: TierId): string[] {
  return ["encoder_model", "decoder_model_merged"].map((part) => onnxFile(part, TIERS[id].dtype));
}

/** The weight file a notes model loads on WebGPU (src/notes/worker.ts). */
export function notesFiles(id: NotesModelId): string[] {
  return [onnxFile("model", NOTES_MODELS[id].dtype)];
}

/** `org/name` of a Hugging Face file URL (`https://huggingface.co/{org}/{name}/resolve/{rev}/{file}`), or null. */
export function repoOf(url: string): string | null {
  const m = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/resolve\/[^/]+\//.exec(url);
  return m ? (m[1] ?? null) : null;
}

/** Whether `file` (`onnx/…`) of `repo` is among the cached URLs. */
function hasFile(urls: string[], repo: string, file: string): boolean {
  return urls.some((u) => {
    if (repoOf(u) !== repo) return false;
    const path = u.split(/[?#]/)[0] ?? u;
    return path.endsWith(`/${file}`);
  });
}

/** One read of the cache's keys per store, shared by every caller until `fresh` asks for a new one. */
const index = new WeakMap<CacheStorage, Promise<string[]>>();

async function readUrls(store: CacheStorage): Promise<string[]> {
  const cache = await store.open(MODEL_CACHE);
  return (await cache.keys()).map((r) => r.url);
}

/** The cached model URLs. With `fresh: false` an earlier read is reused (a popup re-rendering), else the cache is read again. */
export async function cachedUrls(store: CacheStorage | undefined = globalThis.caches, fresh = true): Promise<string[]> {
  if (!store) return [];
  let p = fresh ? undefined : index.get(store);
  if (!p) {
    p = readUrls(store).catch(() => []);
    index.set(store, p);
  }
  return p;
}

/** Drops the remembered read, after files were added or removed. */
export function forgetCachedUrls(store: CacheStorage | undefined = globalThis.caches): void {
  if (store) index.delete(store);
}

export function tiersIn(urls: string[]): TierId[] {
  return (Object.keys(TIERS) as TierId[]).filter((id) => tierFiles(id).every((f) => hasFile(urls, TIERS[id].repo, f)));
}

export function notesIn(urls: string[]): NotesModelId[] {
  return (Object.keys(NOTES_MODELS) as NotesModelId[]).filter((id) => notesFiles(id).every((f) => hasFile(urls, NOTES_MODELS[id].repo, f)));
}

/** A GPU adapter is asked for once per page: the answer doesn't change while it is open. */
const gpuProbe = new WeakMap<object, Promise<{ webgpu: boolean; maxBufferSize: number }>>();

function probeGpu(gpu: GpuLike | undefined): Promise<{ webgpu: boolean; maxBufferSize: number }> {
  if (!gpu) return Promise.resolve({ webgpu: false, maxBufferSize: 0 });
  let p = gpuProbe.get(gpu);
  if (!p) {
    p = gpu
      .requestAdapter()
      .then((adapter) => (adapter ? { webgpu: true, maxBufferSize: adapter.limits?.maxBufferSize ?? 0 } : { webgpu: false, maxBufferSize: 0 }))
      .catch(() => ({ webgpu: false, maxBufferSize: 0 }));
    gpuProbe.set(gpu, p);
  }
  return p;
}

/**
 * What this laptop can run, measured in a page (the popup or the offscreen document).
 * `fresh: false` reuses the last read of the model cache (the popup's screens share one).
 */
export async function detectCaps(nav: Navigator = navigator, { fresh = true }: { fresh?: boolean } = {}): Promise<Capabilities> {
  const n = nav as Navigator & { gpu?: GpuLike; deviceMemory?: number };
  const [{ webgpu, maxBufferSize }, urls] = await Promise.all([probeGpu(n.gpu), cachedUrls(globalThis.caches, fresh)]);
  return {
    webgpu,
    maxBufferSize,
    cached: tiersIn(urls),
    cachedNotes: notesIn(urls),
    deviceMemoryGb: typeof n.deviceMemory === "number" ? n.deviceMemory : 0,
    cores: typeof n.hardwareConcurrency === "number" ? n.hardwareConcurrency : 0,
    chromeOS: /CrOS/.test(n.userAgent ?? "") || /chrome ?os/i.test((n as NavLike).userAgentData?.platform ?? ""),
    mobile: (n as NavLike).userAgentData?.mobile === true || /Android|iPhone|iPad|iPod/.test(n.userAgent ?? ""),
  };
}

/**
 * Tiers whose weights are in transformers.js's Cache Storage ("transformers-cache"):
 * both the encoder and the decoder file at the tier's dtype. Empty where caches are unavailable.
 */
export async function cachedTiers(store: CacheStorage | undefined = globalThis.caches): Promise<TierId[]> {
  return tiersIn(await cachedUrls(store));
}

/** Notes models whose weights are in the cache (their `.onnx` file at the WebGPU dtype). */
export async function cachedNotes(store: CacheStorage | undefined = globalThis.caches): Promise<NotesModelId[]> {
  return notesIn(await cachedUrls(store));
}

/** Removes every cached file of `repo`, so its space is free again. Returns how many files went. */
export async function removeRepo(repo: string, store: CacheStorage | undefined = globalThis.caches): Promise<number> {
  if (!store) return 0;
  const cache = await store.open(MODEL_CACHE);
  const mine = (await cache.keys()).filter((r) => repoOf(r.url) === repo);
  await Promise.all(mine.map((r) => cache.delete(r)));
  forgetCachedUrls(store);
  return mine.length;
}

/** Removes a tier's files from the cache. Returns how many files went. */
export function removeTier(id: TierId, store: CacheStorage | undefined = globalThis.caches): Promise<number> {
  return removeRepo(TIERS[id].repo, store);
}

/** A downloaded model as Settings lists it. */
export interface StoredModel {
  kind: "speech" | "notes";
  id: TierId | NotesModelId;
  name: string;
  repo: string;
  /** Sum of the cached files' sizes (`Content-Length`, else the body's size). */
  bytes: number;
  /** Every weight file is there; false when a download stopped part way. */
  complete: boolean;
}

async function sizeOfResponse(res: Response | undefined): Promise<number> {
  if (!res) return 0;
  const len = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(len) && len > 0) return len;
  try {
    return (await res.blob()).size;
  } catch {
    return 0;
  }
}

/**
 * Every speech and notes model with files in the cache (a stopped download
 * included, so its space can be freed too), with the space it takes. Empty
 * where caches are unavailable.
 */
export async function storedModels(store: CacheStorage | undefined = globalThis.caches): Promise<StoredModel[]> {
  if (!store) return [];
  try {
    const cache = await store.open(MODEL_CACHE);
    const requests = await cache.keys();
    const urls = requests.map((r) => r.url);
    const present = new Set(urls.map(repoOf));
    const tiers = tiersIn(urls);
    const notes = notesIn(urls);
    const wanted: Omit<StoredModel, "bytes">[] = [
      ...(Object.keys(TIERS) as TierId[]).map((id) => ({ kind: "speech" as const, id, name: TIERS[id].name, repo: TIERS[id].repo, complete: tiers.includes(id) })),
      ...(Object.keys(NOTES_MODELS) as NotesModelId[]).map((id) => ({
        kind: "notes" as const,
        id,
        name: NOTES_MODELS[id].name,
        repo: NOTES_MODELS[id].repo,
        complete: notes.includes(id),
      })),
    ].filter((w) => present.has(w.repo));
    const sizes = new Map<string, number>();
    const repos = new Set(wanted.map((w) => w.repo));
    await Promise.all(
      requests.map(async (r) => {
        const repo = repoOf(r.url);
        if (!repo || !repos.has(repo)) return;
        const bytes = await sizeOfResponse(await cache.match(r));
        sizes.set(repo, (sizes.get(repo) ?? 0) + bytes);
      }),
    );
    return wanted.map((w) => ({ ...w, bytes: sizes.get(w.repo) ?? 0 }));
  } catch {
    return [];
  }
}

/**
 * Where Chrome keeps the extension's Cache Storage on disk, for Settings. On a
 * Mac that is the profile's `Service Worker/CacheStorage` folder; elsewhere
 * there is no path worth showing, so `null`.
 */
export function cacheLocation(userAgent: string = globalThis.navigator?.userAgent ?? ""): string | null {
  if (/Macintosh|Mac OS X/.test(userAgent) && !/iPhone|iPad/.test(userAgent)) {
    return "~/Library/Application Support/Google/Chrome/<Profile>/Service Worker/CacheStorage";
  }
  return null;
}

/**
 * Chrome's settings page for the extension's stored data (the same page as
 * "Site settings" on its chrome://extensions details), where the person can
 * see how much it keeps and clear it. Extensions may open chrome://settings
 * pages with `chrome.tabs.create`; pages cannot.
 */
export function storageSettingsUrl(extensionId: string): string {
  return `chrome://settings/content/siteDetails?site=${encodeURIComponent(`chrome-extension://${extensionId}`)}`;
}

/** Every site's stored data: the fallback when the extension's own page will not open. */
export const ALL_SITES_SETTINGS = "chrome://settings/content/all";
