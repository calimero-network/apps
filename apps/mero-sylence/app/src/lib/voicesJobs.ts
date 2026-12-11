import { useSyncExternalStore } from "react";
import type { FromSpeech } from "../ai/speechProtocol";

/**
 * Telling a meeting's voices apart in the background, after an upload's dialog
 * closed: how far it is, or why it failed, by meeting, for the meeting page to
 * show. A job lives as long as this tab.
 */
export type VoicesJob =
  | { meetingId: string; step: string; fraction: number; cancel?: () => void }
  | { meetingId: string; error: string };

const jobs = new Map<string, VoicesJob>();
const listeners = new Set<() => void>();

/** Sets (or, with `null`, ends) the job for `meetingId`. */
export function setVoicesJob(meetingId: string, job: VoicesJob | null): void {
  if (job) jobs.set(meetingId, job);
  else jobs.delete(meetingId);
  for (const fn of listeners) fn();
}

/** The job for `meetingId`, kept current. */
export function useVoicesJob(meetingId: string): VoicesJob | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => jobs.get(meetingId) ?? null,
  );
}

/** The step and overall fraction a speech worker's voice progress stands for, as the meeting page shows it. */
export function voicesStep(m: Extract<FromSpeech, { type: "progress" }>): { step: string; fraction: number } {
  if (m.stage !== "voices") return { step: "Telling voices apart", fraction: 0.4 + m.fraction * 0.5 };
  const ready = !!m.bytes?.total && m.bytes.loaded >= m.bytes.total;
  return { step: ready ? "Preparing the voice models" : "Loading the voice models", fraction: 0.1 + m.fraction * 0.3 };
}
