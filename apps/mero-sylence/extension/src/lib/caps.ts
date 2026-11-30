import { TIERS, type TierId } from "./tiers";
import { NOTES_MODELS, type NotesModelId } from "./notes";
import type { Capabilities } from "./tiers";

type NavLike = Navigator & { userAgentData?: { mobile?: boolean; platform?: string } };

interface GpuLike {
  requestAdapter(): Promise<{ limits?: { maxBufferSize?: number } } | null>;
}

/** What this laptop can run, measured in a page (the popup or the offscreen document). */
export async function detectCaps(nav: Navigator = navigator): Promise<Capabilities> {
  const n = nav as Navigator & { gpu?: GpuLike; deviceMemory?: number };
  let webgpu = false;
  let maxBufferSize = 0;
  try {
    const adapter = n.gpu ? await n.gpu.requestAdapter() : null;
    if (adapter) {
      webgpu = true;
      maxBufferSize = adapter.limits?.maxBufferSize ?? 0;
    }
  } catch {
    webgpu = false;
  }
  return {
    webgpu,
    maxBufferSize,
    cached: await cachedTiers(),
    cachedNotes: await cachedNotes(),
    deviceMemoryGb: typeof n.deviceMemory === "number" ? n.deviceMemory : 0,
    cores: typeof n.hardwareConcurrency === "number" ? n.hardwareConcurrency : 0,
    chromeOS: /CrOS/.test(n.userAgent ?? "") || /chrome ?os/i.test((n as NavLike).userAgentData?.platform ?? ""),
    mobile: (n as NavLike).userAgentData?.mobile === true || /Android|iPhone|iPad|iPod/.test(n.userAgent ?? ""),
  };
}

/**
 * Tiers whose weights are in transformers.js's Cache Storage ("transformers-cache"),
 * judged by a cached file from the tier's repository. Empty where caches are unavailable.
 */
export async function cachedTiers(store: CacheStorage | undefined = globalThis.caches): Promise<TierId[]> {
  try {
    if (!store) return [];
    const cache = await store.open("transformers-cache");
    const urls = (await cache.keys()).map((r) => r.url);
    // Both halves of a model (its encoder and decoder) must be there.
    return (Object.keys(TIERS) as TierId[]).filter(
      (id) => urls.filter((u) => u.includes(`/${TIERS[id].repo}/`) && /\.onnx(_data)?$/.test(u)).length >= 2,
    );
  } catch {
    return [];
  }
}

/** Removes a tier's files from the cache, so its space is free again. Returns how many files went. */
export async function removeTier(id: TierId, store: CacheStorage | undefined = globalThis.caches): Promise<number> {
  if (!store) return 0;
  const cache = await store.open("transformers-cache");
  const mine = (await cache.keys()).filter((r) => r.url.includes(`/${TIERS[id].repo}/`));
  await Promise.all(mine.map((r) => cache.delete(r)));
  return mine.length;
}

/** Notes models whose weights are in the cache (their `.onnx` file for the browser's precision). */
export async function cachedNotes(store: CacheStorage | undefined = globalThis.caches): Promise<NotesModelId[]> {
  try {
    if (!store) return [];
    const cache = await store.open("transformers-cache");
    const urls = (await cache.keys()).map((r) => r.url);
    return (Object.keys(NOTES_MODELS) as NotesModelId[]).filter((id) =>
      urls.some((u) => u.includes(`/${NOTES_MODELS[id].repo}/`) && u.includes(`model_${NOTES_MODELS[id].dtype}.onnx`)),
    );
  } catch {
    return [];
  }
}
