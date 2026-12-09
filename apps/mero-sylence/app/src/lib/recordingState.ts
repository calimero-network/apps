import type { MeetingView } from "../sylenceApi";
import { toMillis } from "./transcript";

/**
 * How long after a recorded call ends its audio may still be on its way: the
 * recorder's extension uploads it after Stop (a long call is many megabytes).
 * Past this, a call with no audio simply has no recording.
 */
export const AUDIO_PENDING_MS = 20 * 60_000;

/**
 * Whether a meeting's recording is still being uploaded by the recorder's
 * extension: a call recorded live (not an uploaded file), ended, with no audio
 * yet, ended less than {@link AUDIO_PENDING_MS} ago.
 */
export function audioPending(m: Pick<MeetingView, "audio" | "live" | "platform" | "endedAt">, now: number = Date.now()): boolean {
  if (m.audio || m.live || m.platform === "upload") return false;
  const raw = toMillis(m.endedAt);
  // Milliseconds, as the contract's views give them; a nanosecond clock is read as such too.
  const ended = raw > 1e15 ? raw / 1e6 : raw;
  return ended > 0 && now - ended >= -60_000 && now - ended < AUDIO_PENDING_MS;
}
