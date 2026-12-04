import { useCallback, useEffect, useState } from "react";
import {
  cacheDiskPath,
  isChromium,
  listStoredModels,
  removeStoredModel,
  siteSettingsUrl,
  sizeOf,
  type StoredModel,
} from "./lib/storedModels";
import { Icon } from "./ui";

/**
 * The models kept in this browser for the page, with their size and a Remove
 * button each, and where they are kept: the browser's own storage for this
 * site, not a folder. A page cannot open Finder or a chrome:// page, so the
 * site's settings page is offered as an address to copy.
 */
export function StoredModels({
  store,
  origin = globalThis.location?.origin ?? "",
  userAgent = globalThis.navigator?.userAgent ?? "",
}: {
  store?: CacheStorage;
  /** This site, as Chrome's settings name it; a test passes its own. */
  origin?: string;
  userAgent?: string;
}) {
  const [models, setModels] = useState<StoredModel[] | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const settings = isChromium(userAgent) && origin ? siteSettingsUrl(origin) : null;
  const disk = cacheDiskPath(userAgent);

  const load = useCallback(() => {
    void listStoredModels(store ?? globalThis.caches).then(setModels);
  }, [store]);
  useEffect(load, [load]);

  const remove = async (repo: string) => {
    setRemoving(repo);
    setError(null);
    try {
      await removeStoredModel(repo, store ?? globalThis.caches);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRemoving(null);
      load();
    }
  };

  const copy = async () => {
    if (!settings) return;
    try {
      await navigator.clipboard.writeText(settings);
      setCopied("ok");
    } catch {
      setCopied("failed");
    }
  };

  const total = (models ?? []).reduce((n, m) => n + m.bytes, 0);
  return (
    <section className="card stored-models" data-testid="stored-models" aria-labelledby="stored-models-title">
      <div className="stored-head">
        <h2 id="stored-models-title">AI models on this device</h2>
        {total > 0 && (
          <span className="dim stored-total" data-testid="stored-total">
            {sizeOf(total)} in all
          </span>
        )}
      </div>
      <p className="dim">
        Downloaded once and kept for Sylence. Remove one to free its space; it downloads again the next time it&apos;s needed.
      </p>
      {models === null ? (
        <p className="dim">Checking…</p>
      ) : models.length === 0 ? (
        <p className="dim">Nothing downloaded yet.</p>
      ) : (
        <ul className="stored-list">
          {models.map((m) => (
            <li key={m.repo}>
              <span className="stored-name">{m.name}</span>
              <span className="stored-size dim">{sizeOf(m.bytes)}</span>
              <button
                type="button"
                className="btn ghost small"
                aria-label={`Remove ${m.name}`}
                disabled={removing !== null}
                onClick={() => void remove(m.repo)}
              >
                {removing === m.repo ? "Removing…" : "Remove"}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="stored-where" data-testid="stored-where">
        <span className="stored-where-icon" aria-hidden="true">
          <Icon name="info" size={14} />
        </span>
        <div className="stored-where-text">
          <p>
            <strong>Where they&apos;re kept:</strong> in this browser&apos;s storage for this site (Cache Storage), not as files in a
            folder you can open. Only this site can read them, and clearing its data removes them.
          </p>
          {settings && (
            <>
              <div className="stored-path">
                <code title={settings}>{settings}</code>
                <button type="button" className="btn ghost small" onClick={() => void copy()} data-testid="stored-copy">
                  <Icon name={copied === "ok" ? "check" : "copy"} size={14} />
                  {copied === "ok" ? "Copied" : "Copy location"}
                </button>
              </div>
              <p className="dim">
                {copied === "failed"
                  ? "Couldn't copy. Select the address and copy it instead."
                  : "Paste it into the address bar to see and clear what this site stores in Chrome."}
              </p>
            </>
          )}
          {disk && (
            <p className="dim">
              On disk, Chrome keeps it with other sites&apos; data in <code>{disk}</code>, in folders named by code, not by site.
              &lt;Profile&gt; is usually &ldquo;Default&rdquo;.
            </p>
          )}
        </div>
      </div>
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
