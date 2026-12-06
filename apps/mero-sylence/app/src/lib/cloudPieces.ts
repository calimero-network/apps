import { muxOggOpus } from "./ogg";
import { encodeWav } from "./toWav";
import { cutPoints, RATE } from "./upload";

/**
 * A recording cut into pieces Cloud AI transcribes one request each: at pauses,
 * each small enough for one request. Opus in Ogg where the browser can encode
 * it (WebCodecs), else 16-bit WAV. Pinned by `cloudPieces.test.ts`.
 */

/** The largest piece one request carries (Private Inference's `transcribe`). */
export const MAX_PIECE_BYTES = 240 * 1024;
/** Opus pieces: about 30 s, cut at the quietest moment of the last 5 s. */
export const OPUS_PIECE_S = 30;
/** The rate pieces are encoded at: what speech models listen at. */
export const PIECE_RATE = RATE;
/** Opus bit rate: clear speech at about 120 KB for 30 s. */
export const OPUS_BITRATE = 32_000;
/** WAV pieces (16 kHz, 16-bit, mono: 32 KB a second): at most 7 s, which stays under the cap. */
export const WAV_PIECE_S = 7;
/** Pieces shorter than this are not split further when one comes out too large. */
const MIN_SPLIT_SAMPLES = PIECE_RATE;

/** One piece ready to send: its number, where it starts in the recording, and its bytes. */
export interface Piece {
  index: number;
  startMs: number;
  endMs: number;
  mime: string;
  bytes: Uint8Array;
}

/** Encodes 16 kHz mono samples as one piece's file. */
export interface PieceEncoder {
  mime: string;
  /** About how long a piece is, in seconds (where the recording is cut). */
  pieceSeconds: number;
  /** How far before a piece's end to look for a pause, in seconds. */
  searchSeconds: number;
  encode(samples: Float32Array): Promise<Uint8Array>;
}

/** A 16 kHz 16-bit mono WAV encoder: every browser has it. */
export function wavEncoder(): PieceEncoder {
  return {
    mime: "audio/wav",
    pieceSeconds: WAV_PIECE_S,
    searchSeconds: 2,
    encode: async (samples) => new Uint8Array(await encodeWav(samples, PIECE_RATE).arrayBuffer()),
  };
}

/** What `AudioEncoder` is configured with. */
export const OPUS_CONFIG = { codec: "opus", sampleRate: PIECE_RATE, numberOfChannels: 1, bitrate: OPUS_BITRATE } as const;

type WebCodecs = {
  AudioEncoder?: {
    new (init: { output: (chunk: { byteLength: number; copyTo(dest: Uint8Array): void }) => void; error: (e: Error) => void }): {
      configure(config: typeof OPUS_CONFIG): void;
      encode(data: unknown): void;
      flush(): Promise<void>;
      close(): void;
    };
    isConfigSupported(config: typeof OPUS_CONFIG): Promise<{ supported?: boolean }>;
  };
  AudioData?: new (init: {
    format: "f32";
    sampleRate: number;
    numberOfFrames: number;
    numberOfChannels: number;
    timestamp: number;
    data: Float32Array;
  }) => { close(): void };
};

/**
 * An Opus encoder over WebCodecs (`AudioEncoder`), each piece muxed into Ogg;
 * `null` when this browser cannot encode Opus.
 */
export async function opusEncoder(scope: WebCodecs = globalThis as unknown as WebCodecs): Promise<PieceEncoder | null> {
  const { AudioEncoder, AudioData } = scope;
  if (!AudioEncoder || !AudioData) return null;
  try {
    if (!(await AudioEncoder.isConfigSupported(OPUS_CONFIG)).supported) return null;
  } catch {
    return null;
  }
  return {
    mime: "audio/ogg",
    pieceSeconds: OPUS_PIECE_S,
    searchSeconds: 5,
    encode: async (samples) => {
      const packets: Uint8Array[] = [];
      let failed: Error | null = null;
      const encoder = new AudioEncoder({
        output: (chunk) => {
          const p = new Uint8Array(chunk.byteLength);
          chunk.copyTo(p);
          packets.push(p);
        },
        error: (e) => {
          failed = e;
        },
      });
      try {
        encoder.configure(OPUS_CONFIG);
        const data = new AudioData({
          format: "f32",
          sampleRate: PIECE_RATE,
          numberOfFrames: samples.length,
          numberOfChannels: 1,
          timestamp: 0,
          data: samples,
        });
        encoder.encode(data);
        data.close();
        await encoder.flush();
      } finally {
        encoder.close();
      }
      if (failed) throw failed;
      return muxOggOpus(packets, { inputRate: PIECE_RATE, samples: samples.length });
    },
  };
}

/** The encoder this browser has: Opus in Ogg, else WAV. */
export async function pieceEncoder(): Promise<PieceEncoder> {
  return (await opusEncoder()) ?? wavEncoder();
}

/** Where the recording is cut for `encoder`, in samples. */
export function pieceBounds(audio: Float32Array, encoder: Pick<PieceEncoder, "pieceSeconds" | "searchSeconds">): [number, number][] {
  return cutPoints(audio, encoder.pieceSeconds, encoder.searchSeconds, PIECE_RATE);
}

/** About how many pieces `samples` samples are cut into. */
export function piecesFor(samples: number, encoder: Pick<PieceEncoder, "pieceSeconds">): number {
  return Math.max(1, Math.ceil(samples / (encoder.pieceSeconds * PIECE_RATE)));
}

const ms = (sample: number) => Math.round((sample * 1000) / PIECE_RATE);

/**
 * The recording's pieces, in order, each encoded and at most {@link MAX_PIECE_BYTES}:
 * one that comes out larger is cut in two at its quietest moment and encoded
 * again. Numbered from 0 as they are made.
 */
export async function* encodePieces(audio: Float32Array, encoder: PieceEncoder, bounds = pieceBounds(audio, encoder)): AsyncGenerator<Piece> {
  let index = 0;
  const fit = async function* (from: number, to: number): AsyncGenerator<Piece> {
    const bytes = await encoder.encode(audio.subarray(from, to));
    if (bytes.length <= MAX_PIECE_BYTES) {
      yield { index: index++, startMs: ms(from), endMs: ms(to), mime: encoder.mime, bytes };
      return;
    }
    if (to - from < 2 * MIN_SPLIT_SAMPLES) throw new Error("A piece of this recording does not fit in one Cloud AI request.");
    const half = (to - from) / 2;
    const [[, mid]] = cutPoints(audio.subarray(from, to), half / PIECE_RATE, Math.min(2, half / PIECE_RATE / 2), PIECE_RATE) as [[number, number]];
    yield* fit(from, from + mid);
    yield* fit(from + mid, to);
  };
  for (const [from, to] of bounds) yield* fit(from, to);
}

/** `bytes` as base64url without padding, as the contract takes bytes. */
export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** How many encoded bytes {@link ahead} holds before it waits for the sender. */
export const MAX_AHEAD_BYTES = 64 * 1024 * 1024;

/**
 * `source`'s pieces made ahead of the sender, up to `maxBytes` waiting, so a
 * recording is encoded while its first pieces are on their way; `onEnd` runs
 * once the last piece is made (or making them failed), and `made` counts them.
 */
export function ahead(
  source: AsyncIterable<Piece>,
  opts: { maxBytes?: number; onEnd?: () => void } = {},
): AsyncIterable<Piece> & { made: () => number } {
  const maxBytes = opts.maxBytes ?? MAX_AHEAD_BYTES;
  const queue: Piece[] = [];
  let held = 0;
  let made = 0;
  let ended = false;
  let failure: unknown = null;
  let wake: (() => void) | null = null;
  let room: (() => void) | null = null;
  const poke = () => {
    wake?.();
    wake = null;
  };
  void (async () => {
    try {
      for await (const p of source) {
        queue.push(p);
        held += p.bytes.length;
        made += 1;
        poke();
        while (held > maxBytes) await new Promise<void>((r) => (room = r));
      }
    } catch (e) {
      failure = e;
    } finally {
      ended = true;
      opts.onEnd?.();
      poke();
    }
  })();
  return {
    made: () => made,
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const p = queue.shift();
        if (p) {
          held -= p.bytes.length;
          room?.();
          room = null;
          yield p;
          continue;
        }
        if (failure) throw failure;
        if (ended) return;
        await new Promise<void>((r) => (wake = r));
      }
    },
  };
}
