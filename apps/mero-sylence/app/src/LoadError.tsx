import { plainError } from "./lib/errors";

/**
 * A read that failed: its meaning in plain words, a retry, and the raw error
 * behind "Details". `stale`: data from an earlier read is still on screen.
 */
export function LoadError({ error, onRetry, stale = false }: { error: unknown; onRetry?: () => void; stale?: boolean }) {
  const retry = onRetry && (
    <button type="button" className="btn small ghost" onClick={onRetry}>
      Try again
    </button>
  );
  if (stale) {
    return (
      <p className="notice" role="status">
        <span>Couldn&apos;t refresh. Showing what was loaded earlier.</span>
        {retry}
      </p>
    );
  }
  return (
    <div className="load-error" role="alert">
      <p className="err">{plainError(error)}</p>
      {retry}
      <details className="load-error-details">
        <summary>Details</summary>
        <pre>{error instanceof Error ? error.message : String(error)}</pre>
      </details>
    </div>
  );
}
