/**
 * The ONNX runtime a model worker runs on: bundled with the page, and
 * downloaded with the worker's first models so its 27 MB count in their
 * progress rather than arriving unseen after the bar is full.
 */
import { env } from "@huggingface/transformers";
import ortMjs from "/ort-dist/ort-wasm-simd-threaded.asyncify.mjs?url";
import ortWasm from "/ort-dist/ort-wasm-simd-threaded.asyncify.wasm?url";
import { endingAfter, readBody, RUNTIME_BYTES } from "./download";

/** A download's progress, as transformers.js reports each model file's. */
type OnFile = (p: { status: string; name?: string; file?: string; loaded?: number; total?: number }) => void;

/** The runtime's download, once per worker; null until a model asks for it, or after it failed. */
let runtime: Promise<void> | null = null;

if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = {
    mjs: new URL(ortMjs, self.location.href).href,
    wasm: new URL(ortWasm, self.location.href).href,
  };
}

/** Downloads the runtime alongside a model, as one more file of its progress. */
export function loadRuntime(onProgress: OnFile): Promise<void> {
  if (runtime) return runtime;
  const report = (loaded: number) => onProgress({ status: "progress", name: "runtime", file: "ort.wasm", loaded, total: RUNTIME_BYTES });
  report(0);
  runtime = self
    .fetch(new URL(ortWasm, self.location.href))
    .then((res) => readBody(res, report))
    .then((wasm) => {
      if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmBinary = wasm;
    })
    .catch((e: unknown) => {
      runtime = null;
      throw e;
    });
  return runtime;
}

/** A model file ends only once the runtime is in: transformers.js builds its session as the file ends. */
export const afterRuntime =
  (f: typeof fetch): typeof fetch =>
  async (input, init) => {
    const res = await f(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input));
    return runtime && url.pathname.endsWith(".onnx") ? endingAfter(res, runtime) : res;
  };
