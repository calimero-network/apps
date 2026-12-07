/**
 * What a model's progress is called. transformers.js reports progress while it
 * reads a file, whether from the network or from the browser's cache, so a
 * progress event alone doesn't mean a download: only a model that isn't in the
 * cache yet is "Downloading".
 */
export function loadingLabel(name: string, fraction: number, cached: boolean): string {
  return cached ? `Loading ${name}…` : `Downloading ${name} · ${Math.round(fraction * 100)}%`;
}

/** "1.5 GB", "77 MB", "<1 MB"; "—" when no size is known. */
export function bytesLabel(bytes: number): string {
  if (!bytes) return "—";
  const mb = bytes / 1_000_000;
  if (mb >= 1000) return `${(mb / 1000).toFixed(1)} GB`;
  return mb < 1 ? "<1 MB" : `${Math.round(mb)} MB`;
}
