import { CalimeroError, LoginRequired, NotFound } from "@calimero-network/mero-js";

import { isTransient } from "./retry";

/**
 * A failed request in plain words, by its type: the node's own text is for the
 * details. The app's refusals (`asError`) and this page's own errors are sentences already.
 */
export function plainError(e: unknown): string {
  if (isTransient(e)) return "Can't reach Sylence right now. Check your connection, then try again.";
  if (e instanceof LoginRequired) return "Your session has ended. Sign in again.";
  if (e instanceof NotFound) return "This isn't available. It may have been deleted, or you may no longer have access.";
  if (e instanceof CalimeroError || !(e instanceof Error)) return "Something went wrong.";
  return e.message;
}
