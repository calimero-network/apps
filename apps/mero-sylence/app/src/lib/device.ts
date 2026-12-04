import { isEnglish, TIER_ORDER, TIERS, type TierId } from "../../../extension/src/lib/tiers";

/**
 * What this device can run, read before an upload is transcribed: every
 * speech model is offered, with a warning where it may struggle, and one is
 * recommended. A 1.5 GB Whisper turbo on a Chromebook's integrated GPU can lock
 * the machine up; a phone cannot decode a long recording at all.
 *
 * What a page can learn is coarse: `navigator.deviceMemory` (Chrome rounds it
 * down and caps it at 8 GB; other browsers leave it out), the number of
 * logical cores, whether a WebGPU adapter is granted and how large a buffer it
 * takes, and the platform. The processor's model is not exposed to pages.
 * Unknown counts as "small" for the recommendation (the big model is
 * recommended only when every GPU signal says yes), never for what is offered.
 */
export interface DeviceInfo {
  webgpu: boolean;
  /** The adapter's `maxBufferSize`, bytes; 0 when unknown. */
  maxBufferSize: number;
  /** GB, as the browser reports it (at most 8); 0 when unknown. */
  memoryGb: number;
  /** Logical cores; 0 when unknown. */
  cores: number;
  chromeOS: boolean;
  mobile: boolean;
  /** The graphics adapter, as the browser names it ("apple · metal-3"), when it does. */
  gpu: string | null;
  /** Speech models already in this browser's cache. */
  cached: TierId[];
}

/** What one speech model would be like on this device. */
export interface TierOption {
  id: TierId;
  name: string;
  /** Download size, MB. */
  sizeMb: number;
  /** Its weights are in this browser's cache already. */
  cached: boolean;
  multilingual: boolean;
  /** Why it cannot run here at all (not offered), or `null`. */
  blocked: string | null;
  /** Why it may struggle here (still offered), or `null`. */
  warning: string | null;
  speed: Speed;
  /** Rough minutes per hour of audio, transcription and voices together. */
  minutesPerHour: readonly [number, number];
}

export type Speed = "fast" | "moderate" | "slow";

export type UploadPlan =
  | { ok: false; reason: string }
  | {
      ok: true;
      /** Every speech model, best first, each with what it would be like here. */
      options: TierOption[];
      /** The one this device's signals point to. */
      recommended: TierId;
    };

interface GpuAdapterLike {
  limits?: { maxBufferSize?: number };
  info?: { vendor?: string; architecture?: string; description?: string };
}
type Nav = Navigator & {
  gpu?: { requestAdapter(): Promise<GpuAdapterLike | null> };
  deviceMemory?: number;
  userAgentData?: { mobile?: boolean; platform?: string };
};

export async function detectDevice(nav: Navigator = navigator, store: CacheStorage | undefined = globalThis.caches): Promise<DeviceInfo> {
  const n = nav as Nav;
  let webgpu = false;
  let maxBufferSize = 0;
  let gpu: string | null = null;
  try {
    const adapter = n.gpu ? await n.gpu.requestAdapter() : null;
    if (adapter) {
      webgpu = true;
      maxBufferSize = adapter.limits?.maxBufferSize ?? 0;
      const i = adapter.info;
      const name = [i?.vendor, i?.architecture].filter(Boolean).join(" · ") || i?.description || "";
      gpu = name || null;
    }
  } catch {
    webgpu = false;
  }
  const ua = n.userAgent ?? "";
  const platform = n.userAgentData?.platform ?? "";
  return {
    webgpu,
    maxBufferSize,
    memoryGb: typeof n.deviceMemory === "number" ? n.deviceMemory : 0,
    cores: typeof n.hardwareConcurrency === "number" ? n.hardwareConcurrency : 0,
    chromeOS: /CrOS/.test(ua) || /chrome ?os/i.test(platform),
    mobile: n.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod/.test(ua),
    gpu,
    cached: await cachedTiers(store),
  };
}

const GIB = 2 ** 30;

/**
 * How the browser's hints read. `deviceMemory` is the weakest of them: Chrome
 * rounds it and caps it (a 16 GB Mac can report 4), so it only ever adds a
 * warning when it reports very little, and never alone keeps a strong
 * graphics adapter from the big model.
 */
function signals(d: DeviceInfo) {
  /** Known to be a small processor. */
  const weakCpu = d.cores > 0 && d.cores < 4;
  const strongCpu = d.cores >= 8;
  /** Unknown counts as small: every GPU signal must say yes. */
  const strongGpu = d.webgpu && d.maxBufferSize >= GIB && strongCpu && !d.chromeOS;
  /** The adapter said how large a buffer it takes, and it is too small for the turbo encoder. */
  const smallBuffers = d.webgpu && d.maxBufferSize > 0 && d.maxBufferSize < GIB;
  /** The browser reports 2 GB or less: a hint, not a rule. */
  const lowMemory = d.memoryGb > 0 && d.memoryGb < 4;
  return { weakCpu, strongCpu, strongGpu, smallBuffers, lowMemory };
}

const MAY_BE_SLOW = "May be slow on this device.";

/** What `tier` would be like on `d` for a recording in `language`. */
export function tierOption(tier: TierId, d: DeviceInfo, language: string): TierOption {
  const t = TIERS[tier];
  const s = signals(d);
  const base = { id: tier, name: t.name, sizeMb: t.sizeMb, cached: d.cached.includes(tier), multilingual: t.multilingual };
  if (tier === "best") {
    const blocked = d.webgpu ? null : "Needs WebGPU, which this browser doesn't offer here.";
    const warning = s.smallBuffers
      ? "This graphics adapter may not hold it; Whisper base takes over if it can't load."
      : d.chromeOS
        ? "Heavy for a Chromebook: it can slow the laptop right down."
        : !s.strongGpu || s.lowMemory
          ? MAY_BE_SLOW
          : null;
    return { ...base, blocked, warning, speed: s.strongGpu ? "fast" : "slow", minutesPerHour: s.strongGpu ? [5, 10] : [20, 60] };
  }
  const englishOnly = !t.multilingual && !isEnglish(language) ? "English only: pick English as the language to use it." : null;
  if (tier === "balanced") {
    const slow = s.weakCpu || d.chromeOS;
    return {
      ...base,
      blocked: null,
      warning: slow || s.lowMemory ? MAY_BE_SLOW : null,
      speed: slow ? "slow" : "moderate",
      minutesPerHour: slow ? [30, 90] : s.strongCpu ? [10, 20] : [15, 30],
    };
  }
  const tiny = tier === "ultralight";
  return {
    ...base,
    blocked: englishOnly,
    warning: null,
    speed: s.weakCpu ? "moderate" : "fast",
    minutesPerHour: s.weakCpu ? (tiny ? [10, 20] : [15, 30]) : s.strongCpu ? (tiny ? [4, 8] : [5, 10]) : tiny ? [5, 10] : [8, 15],
  };
}

/**
 * The model this device's signals point to, among those that can transcribe `language`.
 *
 * - Whisper large-v3 turbo where the graphics adapter is strong: WebGPU, 1 GB
 *   buffers, 8 or more cores, not a Chromebook. Unknown counts as small.
 * - On a small machine (under 4 cores, ChromeOS, or 2 GB reported) and English:
 *   Moonshine base, or Moonshine tiny on the smallest.
 * - Otherwise Whisper base on the processor.
 */
export function recommendTier(d: DeviceInfo, language: string): TierId {
  const s = signals(d);
  if (s.strongGpu) return "best";
  if (isEnglish(language) && (s.weakCpu || d.chromeOS || s.lowMemory)) {
    return (d.cores > 0 && d.cores <= 2) || (d.memoryGb > 0 && d.memoryGb <= 1) ? "ultralight" : "light";
  }
  return "balanced";
}

/**
 * Whether this device may transcribe an upload, and what each model would be
 * like on it. Only a phone or tablet is refused outright; every other limit
 * is per model (`blocked` where it cannot run, `warning` where it may struggle).
 */
export function uploadPlan(d: DeviceInfo, language = "en"): UploadPlan {
  if (d.mobile) return { ok: false, reason: "Transcribing needs a desktop or laptop. Phones and tablets cannot run the speech model." };
  return { ok: true, options: TIER_ORDER.map((id) => tierOption(id, d, language)), recommended: recommendTier(d, language) };
}

/** The model a run uses: `choice` when it can run here, else the recommended one. */
export function chosenTier(plan: Extract<UploadPlan, { ok: true }>, choice: TierId | null): TierId {
  const picked = choice ? plan.options.find((o) => o.id === choice) : undefined;
  return picked && !picked.blocked ? picked.id : plan.recommended;
}

/** "10 cores · WebGPU · apple · metal-3 · 8 GB+ memory", the parts the browser gave. */
export function describeDevice(d: DeviceInfo): string {
  const parts: string[] = [];
  if (d.cores) parts.push(`${d.cores} cores`);
  parts.push(d.webgpu ? (d.gpu ? `WebGPU · ${d.gpu}` : "WebGPU") : "no WebGPU");
  // A lower bound at best: Chrome rounds it down and caps it at 8.
  if (d.memoryGb) parts.push(`${d.memoryGb >= 8 ? 8 : d.memoryGb} GB+ memory`);
  if (d.chromeOS) parts.push("ChromeOS");
  return parts.join(" · ");
}

/** "about 5–10 min per hour of audio". */
export function describeTime([lo, hi]: readonly [number, number]): string {
  const m = (n: number) => (n >= 60 && n % 60 === 0 ? `${n / 60} h` : `${n} min`);
  return hi >= 60 && lo < 60 ? `about ${lo} min–${m(hi)} per hour of audio` : `about ${lo}–${m(hi)} per hour of audio`;
}

/**
 * Speech models whose weights are in transformers.js's cache ("transformers-cache"):
 * both halves (encoder and decoder) of the model's repository. As the extension's
 * `cachedTiers`; the page keeps its own cache, the extension its own.
 */
export async function cachedTiers(store: CacheStorage | undefined = globalThis.caches): Promise<TierId[]> {
  try {
    if (!store) return [];
    const cache = await store.open("transformers-cache");
    const urls = (await cache.keys()).map((r) => r.url);
    return (Object.keys(TIERS) as TierId[]).filter(
      (id) => urls.filter((u) => u.includes(`/${TIERS[id].repo}/`) && /\.onnx(_data)?$/.test(u)).length >= 2,
    );
  } catch {
    return [];
  }
}
