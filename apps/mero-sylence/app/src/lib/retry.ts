import { CalimeroError, SealedTransportError, UnavailableError } from "@calimero-network/mero-js";

const RETRIES = 3; // on top of mero-js's own retries, which cover about 9 s per node
const BASE_DELAY_MS = 1_000; // the first pause; each retry doubles it
const MAX_DELAY_MS = 8_000; // the longest pause between two tries

/**
 * A failure of the way to the node, not an answer of it: a `503` or a node out
 * of reach once mero-js's retries ran out, or a gateway's `502`/`504`, also when it refused the sealed envelope.
 */
export function isTransient(e: unknown): boolean {
  if (e instanceof SealedTransportError) return e.status === 502 || e.status === 503 || e.status === 504;
  return e instanceof UnavailableError || (e instanceof CalimeroError && (e.status === 502 || e.status === 504));
}

/** No node answered: mero-js already retried each one and failed over, so a retry here only makes the wait longer. */
const unreachable = (e: unknown) => e instanceof UnavailableError && e.reason === "network";

/** The pause before retry `n` (from 0): doubling up to `cap`, its upper half random so tabs do not retry in step. */
export function backoffMs(n: number, random: () => number = Math.random, cap = MAX_DELAY_MS): number {
  const ceiling = Math.min(cap, BASE_DELAY_MS * 2 ** n);
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `send` again while it fails transiently. Only for a request that is safe to
 * repeat: a read, or a call that carries the same idempotency key every time.
 */
export async function withRetry<T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (e) {
      if (attempt >= RETRIES || !isTransient(e) || unreachable(e) || signal?.aborted) throw e;
      await sleep(backoffMs(attempt));
    }
  }
}
