/** The ONNX runtime the page bundles (`ort-wasm-simd-threaded.asyncify.wasm`), downloaded with a worker's first models. */
export const RUNTIME_BYTES = __ORT_RUNTIME__.bytes;

/** `url`'s body as `fetchBody` reads it when its SHA-256 is `sha256`, else `fallback`'s: a mirror serves only the exact bytes the page bundles. */
export async function verifiedOr(
  fetchBody: (url: string) => Promise<ArrayBuffer>,
  url: string,
  sha256: string,
  fallback: string,
): Promise<ArrayBuffer> {
  try {
    const body = await fetchBody(url);
    if ((await sha256Hex(body)) === sha256) return body;
  } catch {
    // Unreachable or refused: the page's own copy.
  }
  return fetchBody(fallback);
}

async function sha256Hex(body: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A response's whole body, telling `onBytes` how many bytes are read so far. */
export async function readBody(res: Response, onBytes: (loaded: number) => void): Promise<ArrayBuffer> {
  if (!res.ok || !res.body) throw new Error(`the download failed (${res.status})`);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    onBytes(loaded);
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out.buffer;
}

/** `res` with the same bytes, its body ending only once `ready` settles (and failing if it fails). */
export function endingAfter(res: Response, ready: Promise<unknown>): Response {
  if (!res.body) return res;
  const body = res.body.pipeThrough(new TransformStream({ flush: () => ready.then(() => undefined) }));
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}
