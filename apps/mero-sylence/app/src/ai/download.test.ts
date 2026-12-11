import { realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { endingAfter, readBody, RUNTIME_BYTES, verifiedOr } from "./download";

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

describe("verifiedOr", () => {
  const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
  const sha = async (s: string) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(s))), (b) => b.toString(16).padStart(2, "0")).join("");

  it("uses the mirror's body when it hashes to the pin", async () => {
    const fetchBody = vi.fn(async (url: string) => bytes(url === "cdn" ? "runtime" : "local"));
    const body = await verifiedOr(fetchBody, "cdn", await sha("runtime"), "local");
    expect(new TextDecoder().decode(body)).toBe("runtime");
    expect(fetchBody).toHaveBeenCalledTimes(1);
  });

  it("falls back when the mirror's bytes differ", async () => {
    const fetchBody = vi.fn(async (url: string) => bytes(url === "cdn" ? "tampered" : "local"));
    const body = await verifiedOr(fetchBody, "cdn", await sha("runtime"), "local");
    expect(new TextDecoder().decode(body)).toBe("local");
  });

  it("falls back when the mirror fails", async () => {
    const fetchBody = vi.fn(async (url: string) => {
      if (url === "cdn") throw new TypeError("blocked");
      return bytes("local");
    });
    expect(new TextDecoder().decode(await verifiedOr(fetchBody, "cdn", "0".repeat(64), "local"))).toBe("local");
  });
});

it("RUNTIME_BYTES is the size of the ONNX runtime the page bundles", () => {
  const transformers = realpathSync(join(process.cwd(), "node_modules/@huggingface/transformers"));
  const ort = dirname(createRequire(join(transformers, "package.json")).resolve("onnxruntime-web"));
  expect(statSync(join(ort, "ort-wasm-simd-threaded.asyncify.wasm")).size).toBe(RUNTIME_BYTES);
});
