import { useCallback, useEffect, useState } from "react";
import { listStoredModels, removeStoredModel, sizeOf, type StoredModel } from "./lib/storedModels";

/** The models kept in this browser for the page, with their size and a Remove button each. */
export function StoredModels({ store }: { store?: CacheStorage }) {
  const [models, setModels] = useState<StoredModel[] | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const total = (models ?? []).reduce((n, m) => n + m.bytes, 0);
  return (
    <section className="card stored-models" data-testid="stored-models" aria-labelledby="stored-models-title">
      <h2 id="stored-models-title">AI models on this device</h2>
      <p className="dim">
        Downloaded once and kept in this browser&apos;s storage for Sylence, not as files in a folder: only this site can read
        them. Remove one to free its space; it downloads again the next time it&apos;s needed.
      </p>
      {models === null ? (
        <p className="dim">Checking…</p>
      ) : models.length === 0 ? (
        <p className="dim">Nothing downloaded yet.</p>
      ) : (
        <>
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
          {total > 0 && <p className="dim stored-total">In all: {sizeOf(total)}</p>}
        </>
      )}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
