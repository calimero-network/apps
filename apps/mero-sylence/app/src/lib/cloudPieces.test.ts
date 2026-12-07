import { describe, expect, it, vi } from "vitest";
import {
  ahead,
  encodePieces,
  MAX_PIECE_BYTES,
  OPUS_CONFIG,
  opusEncoder,
  PIECE_RATE,
  piecesFor,
  toBase64Url,
  wavEncoder,
  type Piece,
  type PieceEncoder,
} from "./cloudPieces";

// jsdom's Blob has no arrayBuffer().
if (!Blob.prototype.arrayBuffer) {
  Blob.prototype.arrayBuffer = function (this: Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as ArrayBuffer);
      r.onerror = () => reject(r.error);
      r.readAsArrayBuffer(this);
    });
  };
}

/** `seconds` of speech-like noise with a short pause every `every` seconds. */
function speech(seconds: number, every = 4): Float32Array {
  const a = new Float32Array(Math.round(seconds * PIECE_RATE));
  for (let i = 0; i < a.length; i++) {
    const t = i / PIECE_RATE;
    a[i] = t % every < 0.3 ? 0 : Math.sin(i * 0.05) * 0.4;
  }
  return a;
}

async function all(pieces: AsyncIterable<Piece>): Promise<Piece[]> {
  const out: Piece[] = [];
  for await (const p of pieces) out.push(p);
  return out;
}

/** Pieces cover the recording end to end, numbered in order. */
function expectContiguous(pieces: Piece[], seconds: number) {
  expect(pieces.map((p) => p.index)).toEqual(pieces.map((_, i) => i));
  expect(pieces[0]!.startMs).toBe(0);
  for (let i = 1; i < pieces.length; i++) expect(pieces[i]!.startMs).toBe(pieces[i - 1]!.endMs);
  expect(pieces.at(-1)!.endMs).toBe(seconds * 1000);
}

describe("encodePieces", () => {
  it("cuts a recording into WAV pieces of at most 7 s, each under the request cap", async () => {
    const pieces = await all(encodePieces(speech(60), wavEncoder()));
    expectContiguous(pieces, 60);
    expect(pieces.length).toBeGreaterThanOrEqual(9);
    for (const p of pieces) {
      expect(p.mime).toBe("audio/wav");
      expect(p.endMs - p.startMs).toBeLessThanOrEqual(7_000);
      expect(p.bytes.length).toBeLessThanOrEqual(MAX_PIECE_BYTES);
      expect(String.fromCharCode(...p.bytes.subarray(0, 4))).toBe("RIFF");
      expect(p.bytes.length).toBe(44 + Math.round(((p.endMs - p.startMs) * PIECE_RATE) / 1000) * 2);
    }
  });

  it("cuts at a pause near each piece's end", async () => {
    const small: PieceEncoder = { mime: "audio/ogg", pieceSeconds: 30, searchSeconds: 5, encode: async () => new Uint8Array(1_000) };
    const pieces = await all(encodePieces(speech(70, 4), small));
    // The pauses are at 0–0.3 s of every 4 s: the cuts fall in the ones at 28 s and 56 s.
    expect(pieces).toHaveLength(3);
    expect(pieces[1]!.startMs).toBeGreaterThanOrEqual(28_000);
    expect(pieces[1]!.startMs).toBeLessThanOrEqual(28_300);
    expect(pieces[2]!.startMs).toBeGreaterThanOrEqual(56_000);
    expect(pieces[2]!.startMs).toBeLessThanOrEqual(56_300);
  });

  it("cuts a piece that comes out too large in two, and again, until each fits", async () => {
    const encode = vi.fn(async (samples: Float32Array) => new Uint8Array(Math.ceil((samples.length / PIECE_RATE) * 12 * 1024)));
    // 12 KiB a second: a 30 s piece is 360 KiB, a 15 s one 180 KiB.
    const fat: PieceEncoder = { mime: "audio/ogg", pieceSeconds: 30, searchSeconds: 5, encode };
    const pieces = await all(encodePieces(speech(60), fat));
    expectContiguous(pieces, 60);
    expect(pieces.length).toBeGreaterThanOrEqual(4);
    for (const p of pieces) expect(p.bytes.length).toBeLessThanOrEqual(MAX_PIECE_BYTES);
  });

  it("refuses a recording whose shortest piece still does not fit", async () => {
    const huge: PieceEncoder = { mime: "audio/ogg", pieceSeconds: 30, searchSeconds: 5, encode: async () => new Uint8Array(MAX_PIECE_BYTES + 1) };
    await expect(all(encodePieces(speech(10), huge))).rejects.toThrow(/does not fit in one Cloud AI request/);
  });

  it("estimates how many pieces there will be", () => {
    expect(piecesFor(PIECE_RATE * 3600, { pieceSeconds: 30 })).toBe(120);
    expect(piecesFor(10, { pieceSeconds: 30 })).toBe(1);
  });
});

describe("opusEncoder", () => {
  it("is null without WebCodecs, or when Opus is not supported", async () => {
    expect(await opusEncoder({})).toBeNull();
    const unsupported = {
      AudioEncoder: Object.assign(class {}, { isConfigSupported: async () => ({ supported: false }) }),
      AudioData: class {},
    };
    expect(await opusEncoder(unsupported as never)).toBeNull();
  });

  it("encodes 16 kHz mono at 32 kbit/s and writes the packets as Ogg Opus", async () => {
    const configured: unknown[] = [];
    const frames: number[] = [];
    class FakeEncoder {
      static isConfigSupported = async () => ({ supported: true });
      constructor(private init: { output: (c: { byteLength: number; copyTo(d: Uint8Array): void }) => void }) {}
      configure(c: unknown) {
        configured.push(c);
      }
      encode(data: { numberOfFrames: number }) {
        frames.push(data.numberOfFrames);
        // One 20 ms CELT packet per 320 samples.
        for (let i = 0; i < Math.ceil(data.numberOfFrames / 320); i++) {
          const p = new Uint8Array(40).fill(1);
          p[0] = 31 << 3;
          this.init.output({ byteLength: p.length, copyTo: (d) => d.set(p) });
        }
      }
      flush = async () => {};
      close() {}
    }
    class FakeData {
      numberOfFrames: number;
      constructor(init: { numberOfFrames: number }) {
        this.numberOfFrames = init.numberOfFrames;
      }
      close() {}
    }
    const enc = await opusEncoder({ AudioEncoder: FakeEncoder, AudioData: FakeData } as never);
    expect(enc).not.toBeNull();
    expect(enc!.mime).toBe("audio/ogg");
    const bytes = await enc!.encode(new Float32Array(PIECE_RATE * 2));
    expect(configured).toEqual([OPUS_CONFIG]);
    expect(OPUS_CONFIG).toMatchObject({ codec: "opus", sampleRate: 16_000, numberOfChannels: 1, bitrate: 32_000 });
    expect(frames).toEqual([PIECE_RATE * 2]);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("OggS");
    expect(new TextDecoder().decode(bytes.subarray(28, 36))).toBe("OpusHead");
  });
});

describe("ahead", () => {
  const piece = (index: number, size = 10): Piece => ({ index, startMs: index * 1000, endMs: index * 1000 + 1000, mime: "audio/wav", bytes: new Uint8Array(size) });

  it("makes pieces before they are asked for, says when it has made them all, and yields them in order", async () => {
    const onEnd = vi.fn();
    const source = (async function* () {
      for (let i = 0; i < 5; i++) yield piece(i);
    })();
    const buffered = ahead(source, { onEnd });
    await vi.waitFor(() => expect(onEnd).toHaveBeenCalled());
    expect(buffered.made()).toBe(5);
    expect((await all(buffered)).map((p) => p.index)).toEqual([0, 1, 2, 3, 4]);
  });

  it("waits for the sender once it holds too many bytes", async () => {
    let made = 0;
    const source = (async function* () {
      for (let i = 0; i < 10; i++) {
        made += 1;
        yield piece(i, 100);
      }
    })();
    const buffered = ahead(source, { maxBytes: 250 });
    await new Promise((r) => setTimeout(r, 10));
    expect(made).toBeLessThanOrEqual(4);
    expect((await all(buffered)).length).toBe(10);
  });

  it("passes on a failure to make a piece", async () => {
    const onEnd = vi.fn();
    const source = (async function* () {
      yield piece(0);
      throw new Error("encoder broke");
    })();
    await expect(all(ahead(source, { onEnd }))).rejects.toThrow("encoder broke");
    expect(onEnd).toHaveBeenCalled();
  });
});

describe("toBase64Url", () => {
  it("writes bytes as base64url without padding", () => {
    expect(toBase64Url(Uint8Array.of(0xfb, 0xff, 0xbf))).toBe("-_-_");
    expect(toBase64Url(new TextEncoder().encode("OggS"))).toBe("T2dnUw");
    const big = new Uint8Array(100_000).map((_, i) => i % 256);
    const back = Uint8Array.from(atob(toBase64Url(big).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    expect(back).toEqual(big);
  });
});
