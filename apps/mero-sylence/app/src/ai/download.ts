/** The ONNX runtime the page bundles (`ort-wasm-simd-threaded.asyncify.wasm`), downloaded with a worker's first models. */
export const RUNTIME_BYTES = 26_861_777;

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
