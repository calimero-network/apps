/**
 * A minimal Ogg Opus writer (RFC 3533 pages, RFC 7845 Opus mapping): raw Opus
 * packets, as the browser's `AudioEncoder` makes them, into one mono Ogg file
 * Cloud AI reads as `audio/ogg`. Pinned by `ogg.test.ts`.
 */

/** Granule positions count 48 kHz samples, whatever the input rate. */
export const OPUS_GRANULE_RATE = 48_000;
/** The encoder's delay at 48 kHz that a decoder drops from the start (libopus' usual lookahead). */
export const OPUS_PRE_SKIP = 312;
/** Packets per page: about a second of 20 ms packets. */
const PACKETS_PER_PAGE = 50;
/** An Ogg page holds at most 255 lacing values. */
const MAX_SEGMENTS = 255;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

/** Ogg's CRC-32: polynomial 0x04c11db7, no reflection, initial value and final XOR 0. */
export function oggCrc32(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ bytes[i]!) & 0xff]!) >>> 0;
  return crc >>> 0;
}

/** Samples at 48 kHz one Opus frame of TOC config `config` lasts (RFC 6716 §3.1). */
function frameSamples(config: number): number {
  if (config < 12) return [480, 960, 1920, 2880][config % 4]!; // SILK: 10, 20, 40, 60 ms
  if (config < 16) return [480, 960][config % 2]!; // Hybrid: 10, 20 ms
  return [120, 240, 480, 960][config % 4]!; // CELT: 2.5, 5, 10, 20 ms
}

/** How many 48 kHz samples an Opus packet decodes to, from its TOC byte and frame count; 0 for an empty packet. */
export function opusPacketSamples(packet: Uint8Array): number {
  if (packet.length === 0) return 0;
  const toc = packet[0]!;
  const per = frameSamples(toc >> 3);
  const code = toc & 0x03;
  const frames = code === 0 ? 1 : code === 3 ? (packet[1] ?? 0) & 0x3f : 2;
  return per * frames;
}

function opusHead(channels: number, preSkip: number, inputRate: number): Uint8Array {
  const b = new Uint8Array(19);
  const v = new DataView(b.buffer);
  b.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]); // "OpusHead"
  b[8] = 1; // version
  b[9] = channels;
  v.setUint16(10, preSkip, true);
  v.setUint32(12, inputRate, true);
  v.setInt16(16, 0, true); // output gain
  b[18] = 0; // mapping family 0: mono or stereo
  return b;
}

function opusTags(vendor = "Sylence"): Uint8Array {
  const name = new TextEncoder().encode(vendor);
  const b = new Uint8Array(8 + 4 + name.length + 4);
  const v = new DataView(b.buffer);
  b.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73]); // "OpusTags"
  v.setUint32(8, name.length, true);
  b.set(name, 12);
  v.setUint32(12 + name.length, 0, true); // no comments
  return b;
}

/** Header type flags. */
const BOS = 0x02;
const EOS = 0x04;

/** One page holding whole `packets`, granule position `granule`. */
function page(packets: readonly Uint8Array[], granule: number, serial: number, seq: number, flags: number): Uint8Array {
  const lacing: number[] = [];
  for (const p of packets) {
    for (let n = p.length; ; n -= 255) {
      lacing.push(Math.min(255, n));
      if (n < 255) break;
    }
  }
  if (lacing.length > MAX_SEGMENTS) throw new Error("too many packets for one Ogg page");
  const body = packets.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(27 + lacing.length + body);
  const v = new DataView(out.buffer);
  out.set([0x4f, 0x67, 0x67, 0x53]); // "OggS"
  out[4] = 0; // version
  out[5] = flags;
  v.setUint32(6, granule % 2 ** 32, true);
  v.setUint32(10, Math.floor(granule / 2 ** 32), true);
  v.setUint32(14, serial, true);
  v.setUint32(18, seq, true);
  // 22..25: the CRC, written below over the page with these four bytes zero.
  out[26] = lacing.length;
  out.set(lacing, 27);
  let at = 27 + lacing.length;
  for (const p of packets) {
    out.set(p, at);
    at += p.length;
  }
  v.setUint32(22, oggCrc32(out), true);
  return out;
}

export interface OggOpusOptions {
  /** The rate the audio was encoded from (OpusHead's input sample rate). */
  inputRate: number;
  /** Samples of audio at `inputRate`: the last page's granule is cut to it, so the file ends where the audio does. */
  samples?: number;
  channels?: number;
  preSkip?: number;
  /** The stream's serial number. */
  serial?: number;
}

/**
 * Opus packets as one Ogg Opus file: an OpusHead page (beginning of stream), an
 * OpusTags page, then the packets about a second a page, each page's granule the
 * 48 kHz samples decoded by its end (pre-skip included), the last page marked end
 * of stream.
 */
export function muxOggOpus(packets: readonly Uint8Array[], opts: OggOpusOptions): Uint8Array {
  const { inputRate, channels = 1, preSkip = OPUS_PRE_SKIP, serial = 0x5157_4c43 } = opts;
  const pages: Uint8Array[] = [];
  let seq = 0;
  pages.push(page([opusHead(channels, preSkip, inputRate)], 0, serial, seq++, BOS));
  pages.push(page([opusTags()], 0, serial, seq++, packets.length ? 0 : EOS));
  const end = opts.samples === undefined ? Infinity : preSkip + Math.round((opts.samples * OPUS_GRANULE_RATE) / inputRate);
  let granule = preSkip;
  let run: Uint8Array[] = [];
  let lacing = 0;
  const flush = (last: boolean) => {
    pages.push(page(run, Math.min(granule, end), serial, seq++, last ? EOS : 0));
    run = [];
    lacing = 0;
  };
  packets.forEach((p, i) => {
    const need = Math.floor(p.length / 255) + 1;
    if (run.length && (run.length >= PACKETS_PER_PAGE || lacing + need > MAX_SEGMENTS)) flush(false);
    run.push(p);
    lacing += need;
    granule += opusPacketSamples(p);
    if (i === packets.length - 1) flush(true);
  });
  const total = pages.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of pages) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
