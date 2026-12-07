import { muxOggOpus } from "./ogg";

/**
 * 16 kHz mono speech as Opus in Ogg, through the browser's WebCodecs
 * (`AudioEncoder`): what a piece sent to Cloud AI is. Shared by the extension's
 * live transcription and the web app's uploads (app/src/lib/cloudPieces.ts).
 * Pinned by `opus.test.ts`.
 */

/** The rate pieces are encoded at: what speech models listen at. */
export const OPUS_RATE = 16_000;
/** Opus bit rate: clear speech at about 120 KB for 30 s. */
export const OPUS_BITRATE = 32_000;

/** What `AudioEncoder` is configured with. */
export const OPUS_CONFIG = { codec: "opus", sampleRate: OPUS_RATE, numberOfChannels: 1, bitrate: OPUS_BITRATE } as const;

export type WebCodecs = {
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
 * An encoder of 16 kHz mono samples into one Ogg Opus file each call; `null`
 * when this browser cannot encode Opus.
 */
export async function oggOpusEncoder(
  scope: WebCodecs = globalThis as unknown as WebCodecs,
): Promise<((samples: Float32Array) => Promise<Uint8Array>) | null> {
  const { AudioEncoder, AudioData } = scope;
  if (!AudioEncoder || !AudioData) return null;
  try {
    if (!(await AudioEncoder.isConfigSupported(OPUS_CONFIG)).supported) return null;
  } catch {
    return null;
  }
  return async (samples) => {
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
        sampleRate: OPUS_RATE,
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
    return muxOggOpus(packets, { inputRate: OPUS_RATE, samples: samples.length });
  };
}

/** 16 kHz mono samples as a 16-bit PCM WAV file: every browser can make it. */
export function wavBytes(samples: Float32Array, rate = OPUS_RATE): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  ascii(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]!));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return out;
}
