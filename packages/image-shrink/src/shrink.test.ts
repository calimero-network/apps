import { afterEach, describe, expect, it, vi } from "vitest";
import { browserRasterize, shrinkImage, type Raster } from "./index";

const blob = (size: number, type: string) => new Blob([new Uint8Array(size)], { type });

function raster(out: Blob | null, hasAlpha = false) {
  const encode = vi.fn(async (_type: string, _quality: number) => out);
  const r: Raster = { hasAlpha, encode };
  return { rasterize: vi.fn(async () => r), encode };
}

describe("shrinkImage", () => {
  it("returns the smaller JPEG for an opaque photo", async () => {
    const out = blob(100, "image/jpeg");
    const { rasterize, encode } = raster(out);
    const got = await shrinkImage(blob(1000, "image/jpeg"), {}, rasterize);
    expect(got).toBe(out);
    expect(rasterize).toHaveBeenCalledWith(expect.anything(), 2048);
    expect(encode).toHaveBeenCalledWith("image/jpeg", 0.85);
  });

  it("honours maxSide and quality", async () => {
    const { rasterize, encode } = raster(blob(100, "image/jpeg"));
    await shrinkImage(blob(1000, "image/png"), { maxSide: 512, quality: 0.7 }, rasterize);
    expect(rasterize).toHaveBeenCalledWith(expect.anything(), 512);
    expect(encode).toHaveBeenCalledWith("image/jpeg", 0.7);
  });

  it("keeps PNG when the image has transparency", async () => {
    const out = blob(100, "image/png");
    const { rasterize, encode } = raster(out, true);
    const got = await shrinkImage(blob(1000, "image/png"), {}, rasterize);
    expect(got).toBe(out);
    expect(encode).toHaveBeenCalledWith("image/png", 0.85);
  });

  it("keeps the original when the re-encode is not smaller", async () => {
    const file = blob(1000, "image/jpeg");
    const { rasterize } = raster(blob(1000, "image/jpeg"));
    expect(await shrinkImage(file, {}, rasterize)).toBe(file);
  });

  it("keeps the original when the re-encode is bigger", async () => {
    const file = blob(1000, "image/png");
    const { rasterize } = raster(blob(5000, "image/jpeg"));
    expect(await shrinkImage(file, {}, rasterize)).toBe(file);
  });

  it("keeps the original when the encoder returns null", async () => {
    const file = blob(1000, "image/png");
    const { rasterize } = raster(null);
    expect(await shrinkImage(file, {}, rasterize)).toBe(file);
  });

  it("keeps the original when the encoder ignored the type (PNG fallback)", async () => {
    const file = blob(1000, "image/jpeg");
    const { rasterize } = raster(blob(10, "image/png"));
    expect(await shrinkImage(file, {}, rasterize)).toBe(file);
  });

  it("keeps the original when encoding throws", async () => {
    const file = blob(1000, "image/jpeg");
    const rasterize = async (): Promise<Raster> => ({
      hasAlpha: false,
      encode: async () => {
        throw new Error("boom");
      },
    });
    expect(await shrinkImage(file, {}, rasterize)).toBe(file);
  });

  it("keeps the original when decoding fails", async () => {
    const file = blob(1000, "image/jpeg");
    const rasterize = vi.fn(async () => {
      throw new Error("undecodable");
    });
    expect(await shrinkImage(file, {}, rasterize)).toBe(file);
  });

  it.each(["image/gif", "image/svg+xml", "application/pdf", ""])("never touches %s", async (type) => {
    const file = blob(1000, type);
    const { rasterize } = raster(blob(1, "image/jpeg"));
    expect(await shrinkImage(file, {}, rasterize)).toBe(file);
    expect(rasterize).not.toHaveBeenCalled();
  });
});

describe("browserRasterize", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const pixels = (alpha: number) => ({ data: new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, alpha]) });
  const stubBitmap = (width: number, height: number) => {
    const close = vi.fn();
    const create = vi.fn(async () => ({ width, height, close }));
    vi.stubGlobal("createImageBitmap", create);
    return { close, create };
  };

  it("decodes with EXIF orientation, scales the longest side down, and closes the bitmap", async () => {
    const { close, create } = stubBitmap(4000, 2000);
    const drawImage = vi.fn();
    const sizes: number[][] = [];
    class FakeOffscreen {
      constructor(w: number, h: number) {
        sizes.push([w, h]);
      }
      getContext() {
        return { drawImage, getImageData: () => pixels(255) };
      }
      convertToBlob = async (o: { type: string; quality: number }) => blob(7, o.type);
    }
    vi.stubGlobal("OffscreenCanvas", FakeOffscreen);
    const r = await browserRasterize(blob(1, "image/jpeg"), 2048);
    expect(create).toHaveBeenCalledWith(expect.anything(), { imageOrientation: "from-image" });
    expect(sizes).toEqual([[2048, 1024]]);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2048, 1024);
    expect(close).toHaveBeenCalled();
    expect(r.hasAlpha).toBe(false);
    expect((await r.encode("image/jpeg", 0.85))?.type).toBe("image/jpeg");
  });

  it("does not upscale and reports transparency", async () => {
    stubBitmap(100, 50);
    const sizes: number[][] = [];
    class FakeOffscreen {
      constructor(w: number, h: number) {
        sizes.push([w, h]);
      }
      getContext() {
        return { drawImage: vi.fn(), getImageData: () => pixels(0) };
      }
    }
    vi.stubGlobal("OffscreenCanvas", FakeOffscreen);
    const r = await browserRasterize(blob(1, "image/png"), 2048);
    expect(sizes).toEqual([[100, 50]]);
    expect(r.hasAlpha).toBe(true);
  });

  it("falls back to a DOM canvas without OffscreenCanvas", async () => {
    stubBitmap(300, 100);
    vi.stubGlobal("OffscreenCanvas", undefined);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: () => pixels(255),
    } as unknown as CanvasRenderingContext2D);
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, "toBlob")
      .mockImplementation((cb, type) => cb(blob(5, type ?? "")));
    const r = await browserRasterize(blob(1, "image/jpeg"), 150);
    expect((await r.encode("image/jpeg", 0.85))?.size).toBe(5);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", 0.85);
  });
});
