/**
 * A finished call's recording, on its way to the workspace. The offscreen page
 * records the call and the microphone mixed into one compressed track (AAC in
 * MP4, ~32 kbit/s: an hour is ~14 MB; Opus in WebM where the browser has no AAC). Messages between extension pages carry
 * JSON, not a file, so it waits here, in the extension's own IndexedDB, until
 * the service worker uploads it as a blob of the workspace and attaches it to
 * the meeting, as an uploaded recording is. Kept by meeting until attached, so
 * a failed upload is tried again and a new call never replaces an older one.
 */

export interface CallAudio {
  blob: Blob;
  /** As the contract keeps it: no codec parameters ("audio/webm"). */
  mime: string;
  durationMs: number;
}

/** The node's largest blob (47.25 MiB): a longer recording is not kept. */
export const MAX_CALL_AUDIO_BYTES = 49_545_216;

/** The bitrate the recorder asks for: speech stays clear, three hours stay under one blob. */
export const CALL_AUDIO_BITRATE = 24_000;

/**
 * What the recorder writes, best first: AAC in MP4 (an .m4a file every
 * browser and player opens, Safari and iPhones included), else Opus in WebM
 * where the browser cannot (Chrome before 126). AAC needs a little more
 * bitrate than Opus for the same speech: three hours still fit one blob.
 */
export const RECORDER_FORMATS: readonly { mimeType: string; bitrate: number }[] = [
  { mimeType: "audio/mp4;codecs=mp4a.40.2", bitrate: 32_000 },
  { mimeType: "audio/mp4", bitrate: 32_000 },
  { mimeType: "audio/webm;codecs=opus", bitrate: CALL_AUDIO_BITRATE },
  { mimeType: "audio/webm", bitrate: CALL_AUDIO_BITRATE },
];

/** The first format the browser records, or `null`. */
export function recorderFormat(supported: (type: string) => boolean): { mimeType: string; bitrate: number } | null {
  return RECORDER_FORMATS.find((f) => supported(f.mimeType)) ?? null;
}

const DB = "sylence-call-audio";
const STORE = "audio";

function open(idb: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("could not open the audio store"));
  });
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>, idb?: IDBFactory): Promise<T> {
  return open(idb).then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(req.result);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error("the audio store failed"));
        };
      }),
  );
}

/** Keeps the meeting's recording for the service worker to send. */
export async function keepCallAudio(audio: CallAudio, meetingId: string, idb?: IDBFactory): Promise<void> {
  await run("readwrite", (s) => s.put(audio, meetingId), idb);
}

/** The meeting's kept recording, or `null` when there is none. It stays kept until {@link dropCallAudio}. */
export async function readCallAudio(meetingId: string, idb?: IDBFactory): Promise<CallAudio | null> {
  const audio = (await run<CallAudio | undefined>("readonly", (s) => s.get(meetingId) as IDBRequest<CallAudio | undefined>, idb)) ?? null;
  return audio && audio.blob ? audio : null;
}

/** Forgets the meeting's recording: it is attached, or can never be. */
export async function dropCallAudio(meetingId: string, idb?: IDBFactory): Promise<void> {
  await run("readwrite", (s) => s.delete(meetingId), idb);
}

/** The recorder's type, as the contract keeps it: "audio/webm;codecs=opus" → "audio/webm". */
export function plainMime(type: string): string {
  return (type.split(";")[0] ?? "").trim().toLowerCase() || "audio/webm";
}

/** Why a recording is not kept for playback, or `null` when it is. */
export function unkeptCallAudio(audio: CallAudio | null): string | null {
  if (!audio || audio.blob.size === 0) return "No audio was recorded.";
  if (audio.blob.size > MAX_CALL_AUDIO_BYTES) return "The recording is longer than one workspace file holds, so only the transcript was saved.";
  return null;
}

/** A recording's bytes (`Blob.arrayBuffer`, or a FileReader where a Blob has none). */
export async function callAudioBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error ?? new Error("could not read the recording"));
    r.readAsArrayBuffer(blob);
  });
}

/** The most one call's byte body carries: a recording goes up in parts of this size. */
export const AUDIO_PART_BYTES = 16 * 1024 * 1024;

/** The parts `bytes` is sent in (`audioPart`): at most {@link AUDIO_PART_BYTES} each. */
export function audioParts(bytes: Uint8Array): Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (let at = 0; at < bytes.byteLength; at += AUDIO_PART_BYTES) parts.push(bytes.subarray(at, at + AUDIO_PART_BYTES));
  return parts;
}
