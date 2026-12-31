import { CalimeroError } from "@calimero-network/mero-js";

/**
 * How long to wait before each try after a failed one, in ms. All of them fall
 * within the contract's 10 seconds in which a key means the row already
 * recorded: one that did land, its answer lost, is not recorded twice.
 */
export const RETRY_MS = [1_000, 2_000, 4_000];

/** The cluster may take it the next time: it was not a refusal. */
function mayPass(e: unknown): boolean {
  const status = e instanceof CalimeroError ? e.status : (e as { status?: unknown } | null)?.status;
  return typeof status !== "number" || status === 0 || status === 408 || status === 429 || status >= 500;
}

/** Records one notification, again when it did not get through; `signal` ends the waiting. */
export async function recordSurely(record: () => Promise<unknown>, signal: AbortSignal): Promise<void> {
  for (const wait of [...RETRY_MS, null]) {
    try {
      await record();
      return;
    } catch (e) {
      if (wait === null || signal.aborted || !mayPass(e)) throw e;
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}
