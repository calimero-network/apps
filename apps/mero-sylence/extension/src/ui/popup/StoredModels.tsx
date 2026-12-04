import { useCallback, useEffect, useState } from "react";
import { ALL_SITES_SETTINGS, cacheLocation, removeRepo, storageSettingsUrl, storedModels, type StoredModel } from "../../lib/caps";
import { KEYS, type RecorderStatus } from "../../lib/messages";
import { useStored } from "../hooks";
import { CheckIcon, CopyIcon, ExternalIcon, TrashIcon } from "../icons";
import { bytesLabel } from "../modelLabels";

/** Whether the recorder may be reading `m` right now, so removing it would pull the files from under it. */
function inUse(m: StoredModel, s: RecorderStatus | null | undefined): boolean {
  if (!s) return false;
  if (m.kind === "speech") return s.tier === m.id && !!s.model;
  return s.notes?.model === m.id && (s.phase === "notes" || (s.notes.step === "download" && s.notes.fraction < 1));
}

/**
 * Settings: the speech and notes models on this laptop, with the space each
 * takes, where Chrome keeps them, and a Remove per model (confirmed inline).
 */
export function StoredModels({
  store,
  userAgent,
  onChanged,
}: {
  store?: CacheStorage;
  userAgent?: string;
  /** After a model is removed, so the rest of Settings reads the cache again. */
  onChanged?: () => void;
}) {
  const status = useStored<RecorderStatus>("session", KEYS.status);
  const [models, setModels] = useState<StoredModel[] | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const path = cacheLocation(userAgent);

  const load = useCallback(async () => {
    setModels(await storedModels(store ?? globalThis.caches));
  }, [store]);
  // Read again when a download finishes (status.model goes back to null) or the notes model is ready.
  const settled = `${status?.model ? "loading" : "idle"}:${status?.notes?.step}:${status?.notes?.fraction === 1}`;
  useEffect(() => {
    void load();
  }, [load, settled]);

  const remove = async (m: StoredModel) => {
    setRemoving(m.repo);
    setError(null);
    try {
      await removeRepo(m.repo, store ?? globalThis.caches);
      setConfirming(null);
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRemoving(null);
      await load();
    }
  };

  const copy = async () => {
    if (!path) return;
    try {
      await navigator.clipboard.writeText(path);
      setCopied("ok");
    } catch {
      setCopied("failed");
    }
  };

  /** Chrome's page for this extension's stored data, or every site's when that one will not open. */
  const showInChrome = async () => {
    try {
      await chrome.tabs.create({ url: storageSettingsUrl(chrome.runtime.id) });
    } catch {
      await chrome.tabs.create({ url: ALL_SITES_SETTINGS }).catch(() => undefined);
    }
  };

  const total = (models ?? []).reduce((n, m) => n + m.bytes, 0);

  return (
    <section className="stack" aria-labelledby="stored-title" style={{ gap: 8 }} data-testid="stored-models">
      <div className="section-head">
        <h2 id="stored-title" className="label">
          Models on this laptop
        </h2>
        {models && models.length > 0 && (
          <span className="small muted" data-testid="stored-total">
            {bytesLabel(total)} in all
          </span>
        )}
      </div>
      <div className="list">
        {models === null ? (
          <div className="row" style={{ cursor: "default" }}>
            <span className="small muted">Checking…</span>
          </div>
        ) : models.length === 0 ? (
          <div className="row" style={{ cursor: "default" }}>
            <span className="small muted">Nothing downloaded yet. Models download once, the first time they&apos;re needed.</span>
          </div>
        ) : (
          models.map((m) => {
            const busy = inUse(m, status);
            const asking = confirming === m.repo;
            return (
              <div key={m.repo} className="row stored-row" style={{ cursor: "default" }} data-testid={`stored-${m.kind}-${m.id}`}>
                <span className="grow">
                  <span className="name">{m.name}</span>
                  <span className="meta">
                    {m.kind === "speech" ? "Speech to text" : "Smart notes"}
                    {m.complete ? "" : " · download not finished"}
                  </span>
                </span>
                {asking ? (
                  <span className="hstack stored-confirm" role="group" aria-label={`Remove ${m.name}?`}>
                    <button className="btn ghost sm" onClick={() => setConfirming(null)} disabled={removing !== null}>
                      Cancel
                    </button>
                    <button className="btn danger sm" onClick={() => void remove(m)} disabled={removing !== null}>
                      {removing === m.repo ? "Removing…" : "Remove"}
                    </button>
                  </span>
                ) : (
                  <>
                    <span className="end">{bytesLabel(m.bytes)}</span>
                    <button
                      className="icon-btn"
                      aria-label={`Remove ${m.name}`}
                      title={busy ? "In use right now" : `Remove ${m.name}`}
                      disabled={busy || removing !== null}
                      onClick={() => setConfirming(m.repo)}
                    >
                      <TrashIcon size={14} />
                    </button>
                  </>
                )}
              </div>
            );
          })
        )}
        <div className="notes-note stored-where" data-testid="stored-where">
          <span className="grow stack" style={{ gap: 6 }}>
            <span>
              Kept in Chrome&apos;s own storage for the Sylence extension (Cache Storage), not as files in a folder you can browse.
              They work offline and only Sylence can read them. Removing one frees its space; it downloads again when needed.
            </span>
            {path ? (
              <span className="hstack stored-path">
                <code className="grow" title={path}>
                  {path}
                </code>
                <button className="btn sm" onClick={() => void copy()} aria-label="Copy path">
                  {copied === "ok" ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                  {copied === "ok" ? "Copied" : "Copy path"}
                </button>
              </span>
            ) : (
              <span>On disk it sits inside your Chrome profile folder, mixed with other site data.</span>
            )}
            {path && <span>&lt;Profile&gt; is usually “Default”. Chrome names the extension&apos;s folder inside with a code, not “Sylence”.</span>}
            {copied === "failed" && <span>Could not copy. Select the path and copy it instead.</span>}
            <span className="hstack stored-show">
              <button className="btn sm" onClick={() => void showInChrome()} data-testid="stored-show">
                <ExternalIcon size={13} />
                Show in Chrome
              </button>
              <span className="muted">See and clear what Sylence stores, in Chrome&apos;s settings.</span>
            </span>
          </span>
        </div>
      </div>
      {error && (
        <div className="banner bad" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
