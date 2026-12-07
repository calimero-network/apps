import { useState } from "react";
import { removeTier } from "../../lib/caps";
import { sizeLabel } from "../../lib/format";
import { KEYS, type RecorderStatus, type Settings } from "../../lib/messages";
import { write } from "../../lib/storage";
import { LANGUAGES, TIERS, TIER_ORDER, pickTier, tierBlock, tierFits, type Capabilities, type TierId } from "../../lib/tiers";
import { describeCaps } from "../hooks";
import { loadingLabel } from "../modelLabels";
import { BackIcon, CheckIcon, DownloadIcon, TrashIcon } from "../icons";
import { ask } from "../rpc";

export function ModelSheet({
  settings,
  caps,
  status,
  onBack,
  onRemoved,
}: {
  settings: Settings;
  caps: Capabilities | null;
  status: RecorderStatus;
  onBack: () => void;
  onRemoved: () => void;
}) {
  const [removing, setRemoving] = useState<TierId | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const downloaded = TIER_ORDER.filter((id) => caps?.cached?.includes(id));
  const remove = async (id: TierId) => {
    setRemoving(id);
    setRemoveError(null);
    try {
      await removeTier(id);
      onRemoved();
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : String(e));
    } finally {
      setRemoving(null);
    }
  };
  const save = (s: Partial<Settings>) => write("local", KEYS.settings, { ...settings, ...s });
  const auto = caps ? pickTier(caps, settings.language) : null;
  const choose = (tier: TierId | "auto") => void save({ tier });
  const selected = settings.tier === "auto" ? auto : settings.tier;
  const loading = status.phase === "idle" && status.model;

  return (
    <main className="body">
      <div className="hstack" style={{ marginLeft: -6 }}>
        <button className="icon-btn" aria-label="Back" onClick={onBack}>
          <BackIcon size={16} />
        </button>
        <h1 className="title" style={{ fontSize: 15 }}>
          Speech model
        </h1>
      </div>
      <p className="small muted">Runs on this laptop. It downloads once and stays in your browser.</p>
      {caps && (
        <p className="small muted" data-testid="device">
          This laptop: {describeCaps(caps)}. Models it can&apos;t run well are turned off, so none can lock it up.
        </p>
      )}

      <div className="field">
        <label htmlFor="language">Spoken language</label>
        <select id="language" className="select" value={settings.language} onChange={(e) => void save({ language: e.target.value })}>
          {LANGUAGES.map((l) => (
            <option key={l.code || "auto"} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
      </div>

      <div className="list" role="radiogroup" aria-label="Speech model">
        <button className="row tier" role="radio" aria-checked={settings.tier === "auto"} onClick={() => choose("auto")}>
          <span className="grow">
            <span className="name">Automatic</span>
            <span className="meta">{auto ? `${TIERS[auto].name} on this laptop` : "Picks the best model this laptop runs well"}</span>
          </span>
          <span className="tick">{settings.tier === "auto" ? <CheckIcon size={16} /> : null}</span>
        </button>
        {TIER_ORDER.map((id) => {
          const t = TIERS[id];
          const blocked = caps ? tierBlock(id, caps) : null;
          const fits = caps ? tierFits(id, caps, settings.language) : true;
          const have = !!caps?.cached?.includes(id);
          return (
            <button
              key={id}
              className="row tier"
              role="radio"
              aria-checked={settings.tier === id}
              aria-disabled={!fits}
              disabled={!fits}
              onClick={() => choose(id)}
            >
              <span className="grow">
                <span className="name">{t.name}</span>
                <span className="meta">
                  {blocked ?? (fits ? t.blurb : t.device === "webgpu" ? "Needs WebGPU, which this browser doesn't offer." : "English only.")}
                </span>
              </span>
              <span className="end">{have ? "Downloaded" : sizeLabel(t.sizeMb)}</span>
              <span className="tick">{settings.tier === id ? <CheckIcon size={16} /> : null}</span>
            </button>
          );
        })}
      </div>

      {selected &&
        !(caps && tierBlock(selected, caps)) &&
        (loading && status.model ? (
          <div className="stack" style={{ gap: 6 }}>
            <span className="small muted" data-testid="model-progress">
              {loadingLabel(TIERS[status.tier ?? selected].name, status.model.fraction, !caps || !!caps.cached?.includes(status.tier ?? selected))}
            </span>
            <div className="progress" role="progressbar" aria-valuenow={Math.round(status.model.fraction * 100)}>
              <span style={{ width: `${status.model.fraction * 100}%` }} />
            </div>
          </div>
        ) : (
          caps?.cached?.includes(selected) ? (
            <p className="small muted" data-testid="model-ready">
              <CheckIcon size={13} /> {TIERS[selected].name} is downloaded and ready.
            </p>
          ) : (
            <button className="btn block" onClick={() => void ask({ type: "preload", tier: selected })}>
              <DownloadIcon size={14} /> Download {TIERS[selected].name} now · {sizeLabel(TIERS[selected].sizeMb)}
            </button>
          )
        ))}

      <section className="stack" style={{ gap: 6 }} aria-label="Stored in this browser" data-testid="stored-models">
        <span className="label">Stored in this browser</span>
        <p className="small muted">
          Models are kept in your browser&apos;s storage for Sylence, not as files in a folder, so they work offline and only Sylence
          can read them. Remove one to free its space.
        </p>
        {downloaded.length === 0 ? (
          <p className="small muted">Nothing downloaded yet.</p>
        ) : (
          <div className="list">
            {downloaded.map((id) => (
              <div key={id} className="row tier">
                <span className="grow">
                  <span className="name">{TIERS[id].name}</span>
                  <span className="meta">{sizeLabel(TIERS[id].sizeMb)}</span>
                </span>
                <button
                  className="btn link"
                  aria-label={`Remove ${TIERS[id].name}`}
                  disabled={removing !== null || (!!loading && status.tier === id)}
                  onClick={() => void remove(id)}
                >
                  <TrashIcon size={13} /> {removing === id ? "Removing…" : "Remove"}
                </button>
              </div>
            ))}
          </div>
        )}
        {removeError && (
          <div className="banner bad" role="alert">
            {removeError}
          </div>
        )}
      </section>
    </main>
  );
}
