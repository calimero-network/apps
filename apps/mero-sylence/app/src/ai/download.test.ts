import { realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { endingAfter, readBody, RUNTIME_BYTES } from "./download";

const chunked = (...parts: number[][]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of parts) c.enqueue(new Uint8Array(p));
        c.close();
      },
    }),
  );

describe("readBody", () => {
  it("reads the whole body and tells the bytes read after each part", async () => {
    const seen: number[] = [];
    const body = await readBody(chunked([1, 2], [3], [4, 5, 6]), (n) => seen.push(n));
    expect([...new Uint8Array(body)]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(seen).toEqual([2, 3, 6]);
  });

  it("fails on a response that is not ok", async () => {
    await expect(readBody(new Response("gone", { status: 404 }), () => undefined)).rejects.toThrow("the download failed (404)");
  });
});

describe("endingAfter", () => {
  it("holds the body's end until ready settles, with the same bytes", async () => {
    let release!: () => void;
    const ready = new Promise<void>((r) => (release = r));
    let ended = false;
    const read = endingAfter(chunked([7, 8]), ready)
      .arrayBuffer()
      .then((b) => {
        ended = true;
        return b;
      });
    await new Promise((r) => setTimeout(r, 20));
    expect(ended).toBe(false);
    release();
    expect([...new Uint8Array(await read)]).toEqual([7, 8]);
  });

  it("fails the body when ready fails", async () => {
    await expect(endingAfter(chunked([1]), Promise.reject(new Error("no runtime"))).arrayBuffer()).rejects.toThrow("no runtime");
  });
});

it("RUNTIME_BYTES is the size of the ONNX runtime the page bundles", () => {
  const transformers = realpathSync(join(process.cwd(), "node_modules/@huggingface/transformers"));
  const ort = dirname(createRequire(join(transformers, "package.json")).resolve("onnxruntime-web"));
  expect(statSync(join(ort, "ort-wasm-simd-threaded.asyncify.wasm")).size).toBe(RUNTIME_BYTES);
});
