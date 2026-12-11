/**
 * When a call to the node is worth sending again. A refusal by the app or the
 * node (a typed error: the meeting is gone, full, not yours) answers the same
 * every time; anything else (offline, a 503 during a rollout, a session to
 * renew) may pass later, so the work is kept and tried again after a backoff.
 */
import { AppError, ArgsTooLarge, NotFound, TrapError } from "@calimero-network/mero-js";

export const BASE_DELAY_MS = 1_000;
export const MAX_DELAY_MS = 60_000;

/** Whether sending the same call again can never succeed. */
export function isPermanent(e: unknown): boolean {
  return e instanceof AppError || e instanceof NotFound || e instanceof ArgsTooLarge || e instanceof TrapError;
}

/**
 * The wait after `failures` failed sends in a row: 1 s, 2 s, 4 s … at most
 * `cap`, each between half and all of it so many clients don't retry in step.
 */
export function backoff(failures: number, cap = MAX_DELAY_MS, random: () => number = Math.random): number {
  if (failures <= 0) return 0;
  const full = Math.min(cap, BASE_DELAY_MS * 2 ** (failures - 1));
  return Math.round(full / 2 + (full / 2) * random());
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Runs `work` up to `tries` times, backing off between; a permanent refusal is thrown at once. */
export async function withTries<T>(work: () => Promise<T>, tries = 3, wait: (ms: number) => Promise<void> = sleep): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await work();
    } catch (e) {
      if (i >= tries || isPermanent(e)) throw e;
      await wait(backoff(i));
    }
  }
}
