import { describe, expect, it } from "vitest";
import { muxOggOpus, oggCrc32, opusPacketSamples, OPUS_PRE_SKIP } from "./ogg";

interface Page {
  flags: number;
  granule: number;
  serial: number;
  seq: number;
  crcOk: boolean;
  lacing: number[];
  packets: Uint8Array[];
}

/** Reads every page of an Ogg file, checking each one's framing and CRC. */
function pages(file: Uint8Array): Page[] {
  const out: Page[] = [];
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let at = 0;
  while (at < file.length) {
    expect(String.fromCharCode(...file.subarray(at, at + 4))).toBe("OggS");
    expect(file[at + 4]).toBe(0);
    const n = file[at + 26]!;
    const lacing = [...file.subarray(at + 27, at + 27 + n)];
    const size = 27 + n + lacing.reduce((a, b) => a + b, 0);
    const copy = file.slice(at, at + size);
    copy.fill(0, 22, 26);
    const packets: Uint8Array[] = [];
    let body = at + 27 + n;
    let start = body;
    for (const l of lacing) {
      body += l;
      if (l < 255) {
        packets.push(file.slice(start, body));
        start = body;
      }
    }
    out.push({
      flags: file[at + 5]!,
      granule: v.getUint32(at + 6, true) + v.getUint32(at + 10, true) * 2 ** 32,
      serial: v.getUint32(at + 14, true),
      seq: v.getUint32(at + 18, true),
      crcOk: oggCrc32(copy) === v.getUint32(at + 22, true),
      lacing,
      packets,
    });
    at += size;
  }
  expect(at).toBe(file.length);
  return out;
}

/** A 20 ms CELT packet (TOC config 31, one frame) of `size` bytes. */
const packet20ms = (size = 80) => {
  const p = new Uint8Array(size).fill(7);
  p[0] = (31 << 3) | 0;
  return p;
};

describe("oggCrc32", () => {
  it("is Ogg's CRC: polynomial 0x04c11db7, no reflection, zero start and no final XOR", () => {
    expect(oggCrc32(new TextEncoder().encode("123456789"))).toBe(0x89a1897f);
    expect(oggCrc32(new Uint8Array())).toBe(0);
  });
});

describe("opusPacketSamples", () => {
  it("reads the frame length and count from the TOC byte, at 48 kHz", () => {
    expect(opusPacketSamples(Uint8Array.of(9 << 3))).toBe(960); // SILK wideband, 20 ms
    expect(opusPacketSamples(Uint8Array.of(11 << 3))).toBe(2880); // SILK wideband, 60 ms
    expect(opusPacketSamples(Uint8Array.of((8 << 3) | 0))).toBe(480); // SILK, 10 ms
    expect(opusPacketSamples(Uint8Array.of(15 << 3))).toBe(960); // Hybrid, 20 ms
    expect(opusPacketSamples(Uint8Array.of(31 << 3))).toBe(960); // CELT, 20 ms
    expect(opusPacketSamples(Uint8Array.of(16 << 3))).toBe(120); // CELT, 2.5 ms
    expect(opusPacketSamples(Uint8Array.of((31 << 3) | 1))).toBe(1920); // two frames
    expect(opusPacketSamples(Uint8Array.of((31 << 3) | 3, 3))).toBe(2880); // code 3, three frames
    expect(opusPacketSamples(new Uint8Array())).toBe(0);
  });
});

describe("muxOggOpus", () => {
  it("writes OpusHead and OpusTags pages, then the audio with 48 kHz granules, and ends the stream", () => {
    const packets = Array.from({ length: 120 }, () => packet20ms());
    // 2.4 s of 16 kHz audio: the packets carry the encoder's delay on top.
    const samples = 16_000 * 2.39;
    const file = muxOggOpus(packets, { inputRate: 16_000, samples, serial: 42 });
    const ps = pages(file);
    expect(ps.every((p) => p.crcOk)).toBe(true);
    expect(ps.every((p) => p.serial === 42)).toBe(true);
    expect(ps.map((p) => p.seq)).toEqual(ps.map((_, i) => i));
    expect(ps[0]!.flags).toBe(0x02);
    expect(ps.slice(1).every((p) => (p.flags & 0x02) === 0)).toBe(true);
    expect(ps.at(-1)!.flags & 0x04).toBe(0x04);
    expect(ps.slice(0, -1).every((p) => (p.flags & 0x04) === 0)).toBe(true);

    const head = ps[0]!.packets[0]!;
    expect(String.fromCharCode(...head.subarray(0, 8))).toBe("OpusHead");
    const hv = new DataView(head.buffer);
    expect(head[8]).toBe(1);
    expect(head[9]).toBe(1);
    expect(hv.getUint16(10, true)).toBe(OPUS_PRE_SKIP);
    expect(hv.getUint32(12, true)).toBe(16_000);
    expect(head[18]).toBe(0);
    expect(String.fromCharCode(...ps[1]!.packets[0]!.subarray(0, 8))).toBe("OpusTags");
    expect(ps[0]!.granule).toBe(0);
    expect(ps[1]!.granule).toBe(0);

    // About a second a page: 50, 50 and 20 packets.
    const audio = ps.slice(2);
    expect(audio.map((p) => p.packets.length)).toEqual([50, 50, 20]);
    expect(audio.flatMap((p) => p.packets)).toEqual(packets);
    expect(audio[0]!.granule).toBe(OPUS_PRE_SKIP + 50 * 960);
    expect(audio[1]!.granule).toBe(OPUS_PRE_SKIP + 100 * 960);
    // The last granule is where the audio ends, not where the last packet does.
    expect(audio[2]!.granule).toBe(OPUS_PRE_SKIP + Math.round(samples * 3));
    for (let i = 1; i < ps.length; i++) expect(ps[i]!.granule).toBeGreaterThanOrEqual(ps[i - 1]!.granule);
  });

  it("laces packets of 255 bytes and more across segments, and starts a page before 255 of them", () => {
    const big = packet20ms(300);
    const exact = packet20ms(255);
    const ps = pages(muxOggOpus([big, exact], { inputRate: 16_000 }));
    expect(ps[2]!.lacing).toEqual([255, 45, 255, 0]);
    expect(ps[2]!.packets).toEqual([big, exact]);
    expect(ps[2]!.granule).toBe(OPUS_PRE_SKIP + 2 * 960);

    // Packets of 1,300 bytes need 6 lacing values each: 42 fit on a page.
    const heavy = Array.from({ length: 50 }, () => packet20ms(1_300));
    const pg = pages(muxOggOpus(heavy, { inputRate: 16_000 })).slice(2);
    expect(pg.every((p) => p.lacing.length <= 255)).toBe(true);
    expect(pg.map((p) => p.packets.length)).toEqual([42, 8]);
  });

  it("writes only the headers for no audio, the tags page ending the stream", () => {
    const ps = pages(muxOggOpus([], { inputRate: 16_000 }));
    expect(ps).toHaveLength(2);
    expect(ps[1]!.flags).toBe(0x04);
  });
});
