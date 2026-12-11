/**
 * When a call to the node is worth sending again. A refusal by the app or the
 * node (a typed error: the meeting is gone, full, not yours) answers the same
 * every time; anything else (offline, a 503 during a rollout, a session to
 * renew) may pass later, so the work is kept and tried again after a backoff.
 *
 * A `404` from the node is neither: it says the workspace is not there for this
 * account, which a replica that has not caught up also answers for a while. The
 * caller asks for the workspace list before it gives anything up (`mayBeGone`).
 *
 * Which calls may be sent again as they are:
 * - views (`getMeeting`, `transcript`, the workspace list): they only read;
 * - `appendSegments` (numbers it holds are skipped), `endMeeting` (ends once),
 *   `dropSegments` (drops a range): the contract makes a repeat harmless.
 * Every other call runs again when repeated: `audioPart` keeps another body,
 * `attachAudio`'s first run takes the parts, so a repeat is refused, and
 * `analyzeWithAi` charges the Cloud AI allowance again. Those go out with one
 * idempotency key every try reuses (`withKeyedTries`), so the node runs them once.
 */
import { AppError, ArgsTooLarge, CalimeroError, NotFound, SealedTransportError, TrapError, UnavailableError, newIdempotencyKey } from "@calimero-network/mero-js";

export const BASE_DELAY_MS = 1_000;
export const MAX_DELAY_MS = 60_000;

/** Whether the app or the node refused the call itself: sending it again can never succeed. */
export function isPermanent(e: unknown): boolean {
  return e instanceof AppError || e instanceof ArgsTooLarge || e instanceof TrapError;
}

/** Whether the node answered that the workspace is not there for this account: check the workspace list before giving up. */
export function mayBeGone(e: unknown): boolean {
  return e instanceof NotFound;
}

/**
 * A failure of the way to the node, not an answer of it: a `503` or a node out
 * of reach once mero-js's retries ran out, or a gateway's `502`/`504`, also when
 * it refused the sealed envelope.
 */
export function isTransient(e: unknown): boolean {
  if (e instanceof SealedTransportError) return e.status === 502 || e.status === 503 || e.status === 504;
  return e instanceof UnavailableError || (e instanceof CalimeroError && (e.status === 502 || e.status === 504));
}

/** Tried again within one try: anything but a refusal or a `404` (whose caller checks the list). */
const retryable = (e: unknown) => !isPermanent(e) && !mayBeGone(e);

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

/**
 * Runs `work` up to `tries` times, backing off between, while `retry` says the
 * failure may pass. Only for a call safe to send again (above); otherwise use {@link withKeyedTries}.
 */
export async function withTries<T>(
  work: () => Promise<T>,
  tries = 3,
  wait: (ms: number) => Promise<void> = sleep,
  retry: (e: unknown) => boolean = retryable,
): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await work();
    } catch (e) {
      if (i >= tries || !retry(e)) throw e;
      await wait(backoff(i));
    }
  }
}

/**
 * {@link withTries} for a call that is not safe to repeat: every try sends the
 * same idempotency key, so a call whose answer was lost is answered, not run again.
 */
export function withKeyedTries<T>(
  work: (idempotencyKey: string) => Promise<T>,
  tries = 3,
  wait: (ms: number) => Promise<void> = sleep,
  retry: (e: unknown) => boolean = retryable,
  key: string = newIdempotencyKey(),
): Promise<T> {
  return withTries(() => work(key), tries, wait, retry);
}
