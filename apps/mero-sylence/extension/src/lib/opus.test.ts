import { describe, expect, it } from "vitest";
import { OPUS_CONFIG, OPUS_RATE, oggOpusEncoder, wavBytes } from "./opus";

class FakeData {
  numberOfFrames: number;
  constructor(init: { numberOfFrames: number }) {
    this.numberOfFrames = init.numberOfFrames;
  }
  close() {}
}

function fakeEncoder(configured: unknown[], fail = false) {
  return class {
    static isConfigSupported = async () => ({ supported: true });
    constructor(private init: { output: (c: { byteLength: number; copyTo(d: Uint8Array): void }) => void; error: (e: Error) => void }) {}
    configure(c: unknown) {
      configured.push(c);
    }
    encode(data: { numberOfFrames: number }) {
      if (fail) this.init.error(new Error("encoder broke"));
      // One 20 ms CELT packet per 320 samples.
      for (let i = 0; i < Math.ceil(data.numberOfFrames / 320); i++) {
        const p = new Uint8Array(40).fill(1);
        p[0] = 31 << 3;
        this.init.output({ byteLength: p.length, copyTo: (d) => d.set(p) });
      }
    }
    flush = async () => {};
    close() {}
  };
}

describe("oggOpusEncoder", () => {
  it("is null without WebCodecs, or when Opus is not supported", async () => {
    expect(await oggOpusEncoder({})).toBeNull();
    const unsupported = {
      AudioEncoder: Object.assign(class {}, { isConfigSupported: async () => ({ supported: false }) }),
      AudioData: class {},
    };
    expect(await oggOpusEncoder(unsupported as never)).toBeNull();
  });

  it("encodes 16 kHz mono at 32 kbit/s into one Ogg Opus file", async () => {
    const configured: unknown[] = [];
    const encode = await oggOpusEncoder({ AudioEncoder: fakeEncoder(configured), AudioData: FakeData } as never);
    const bytes = await encode!(new Float32Array(OPUS_RATE * 2));
    expect(configured).toEqual([OPUS_CONFIG]);
    expect(OPUS_CONFIG).toMatchObject({ codec: "opus", sampleRate: 16_000, numberOfChannels: 1, bitrate: 32_000 });
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("OggS");
    expect(new TextDecoder().decode(bytes.subarray(28, 36))).toBe("OpusHead");
  });

  it("passes on the encoder's failure", async () => {
    const encode = await oggOpusEncoder({ AudioEncoder: fakeEncoder([], true), AudioData: FakeData } as never);
    await expect(encode!(new Float32Array(320))).rejects.toThrow("encoder broke");
  });
});

describe("wavBytes", () => {
  it("writes 16-bit mono PCM with a WAV header", () => {
    const bytes = wavBytes(Float32Array.of(0, 1, -1));
    const v = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...bytes.subarray(8, 12))).toBe("WAVE");
    expect(v.getUint32(24, true)).toBe(16_000);
    expect(v.getUint32(40, true)).toBe(6);
    expect([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true)]).toEqual([0, 0x7fff, -0x8000]);
  });
});
