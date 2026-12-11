import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CLOUD_AI_READY, type AnalyzeWith } from "./lib/analyzeWith";
import type { BillingClient } from "./lib/billing";
import { formatMb } from "./lib/modelDownloads";
import { missingModels } from "./lib/storedModels";
import type { MissingModels } from "./useModelConsent";
import { Icon } from "./ui";
import "./polish.css";
import "./engine.css";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';
const ENGINES: readonly AnalyzeWith[] = ["local", "cloud"];

/**
 * Which model writes it, asked in a dialog before a summary or the action
 * items are written: two large cards, **On this laptop** (free, private, the
 * model's size and whether it's downloaded) and **Cloud AI** (faster, what it
 * uses of the calls, how many are left; "Coming soon" while it can't be
 * picked). Then what writing replaces, and Cancel or the action. Esc, ✕,
 * Cancel or a click outside cancel; focus stays in the dialog and goes back
 * where it was when it closes. Rendered only while it is open.
 */
export function EngineChoiceDialog({
  title,
  warning,
  confirmLabel,
  value,
  onChange,
  onCancel,
  onConfirm,
  cloudNote,
  localModel,
  modelsMissing = missingModels,
  billing,
  cloudCost = 1,
  cloudDisabled = !CLOUD_AI_READY,
  testId,
}: {
  title: string;
  /** What writing replaces or keeps; none when there is nothing to replace. */
  warning?: ReactNode;
  confirmLabel: string;
  value: AnalyzeWith;
  onChange: (engine: AnalyzeWith) => void;
  onCancel: () => void;
  onConfirm: () => void;
  /** Shown under the cards while Cloud AI is picked: what it sends and does. */
  cloudNote?: ReactNode;
  /** The model that writes it on this laptop. */
  localModel: { repo: string; sizeMb: number };
  /** Which models still need downloading; a test passes its own. */
  modelsMissing?: MissingModels;
  /** Cloud AI calls; `null` when billing is off: no counts. */
  billing?: BillingClient | null;
  /** What one run takes, in calls. */
  cloudCost?: number;
  cloudDisabled?: boolean;
  testId?: string;
}) {
  const id = useId();
  const ref = useRef<HTMLDialogElement | null>(null);
  const cards = useRef<Partial<Record<AnalyzeWith, HTMLButtonElement | null>>>({});
  const pressedOutside = useRef(false);
  const [downloaded, setDownloaded] = useState<boolean | null>(null);
  const [callsLeft, setCallsLeft] = useState<number | null>(null);
  const enabled = (v: AnalyzeWith) => v === "local" || !cloudDisabled;
  const current: AnalyzeWith = enabled(value) ? value : "local";

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    el.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      if (typeof el.close === "function" && el.open) el.close();
      returnTo?.focus();
    };
  }, []);

  useEffect(() => {
    let live = true;
    modelsMissing([localModel.repo])
      .then((need) => live && setDownloaded(need.length === 0))
      .catch(() => live && setDownloaded(false));
    return () => {
      live = false;
    };
  }, [modelsMissing, localModel.repo]);

  useEffect(() => {
    if (cloudDisabled || !billing) return;
    let live = true;
    billing
      .balance()
      .then((b) => live && setCallsLeft(b.credits))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [billing, cloudDisabled]);

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key !== "Tab") return;
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const onCardsKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const at = ENGINES.indexOf(current);
    for (let i = 1; i < ENGINES.length; i++) {
      const next = ENGINES[(at + step * i + ENGINES.length) % ENGINES.length]!;
      if (!enabled(next)) continue;
      onChange(next);
      cards.current[next]?.focus();
      return;
    }
  };

  const size = formatMb(localModel.sizeMb);
  const localPoints = [
    { icon: "check", text: "Free" },
    { icon: "key", text: "Private: the transcript stays here" },
    {
      icon: downloaded ? "check" : "download",
      text: downloaded === null ? `Model ${size}` : downloaded ? `Model downloaded (${size})` : `Model downloads once (${size})`,
    },
  ] as const;
  const cloudPoints = cloudDisabled
    ? ([{ icon: "sparkle", text: "Faster, nothing to download" }] as const)
    : ([
        { icon: "sparkle", text: "Faster, nothing to download" },
        ...(billing
          ? [
              { icon: "wave", text: `Uses ${cloudCost} ${cloudCost === 1 ? "call" : "calls"}` },
              { icon: "info", text: callsLeft === null ? "Checking calls left…" : `${callsLeft} ${callsLeft === 1 ? "call" : "calls"} left` },
            ]
          : []),
      ] as const);

  const card = (v: AnalyzeWith) => {
    const off = !enabled(v);
    const points = v === "local" ? localPoints : cloudPoints;
    return (
      <button
        key={v}
        ref={(el) => {
          cards.current[v] = el;
        }}
        type="button"
        role="radio"
        aria-checked={current === v}
        aria-describedby={`${id}-${v}-points`}
        tabIndex={current === v ? 0 : -1}
        disabled={off}
        className={`engine-card ${v}${current === v ? " active" : ""}`}
        onClick={() => onChange(v)}
        data-testid={testId ? `${testId}-${v}` : undefined}
      >
        <span className="engine-card-head">
          <span className="engine-card-glyph" aria-hidden="true">
            <Icon name={v === "local" ? "monitor" : "sparkle"} size={16} />
          </span>
          <span className="engine-card-title">{v === "local" ? "On this laptop" : "Cloud AI"}</span>
          <span className="engine-card-mark" aria-hidden="true">
            <Icon name="check" size={12} />
          </span>
        </span>
        <ul className="engine-card-points" id={`${id}-${v}-points`}>
          {points.map((p) => (
            <li key={p.text}>
              <Icon name={p.icon} size={12} />
              {p.text}
            </li>
          ))}
        </ul>
        {off && <span className="soon-tag">Coming soon</span>}
      </button>
    );
  };

  return (
    <dialog
      ref={ref}
      className="dialog confirm-dialog engine-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      data-testid={testId}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (pressedOutside.current && e.target === e.currentTarget) onCancel();
        pressedOutside.current = false;
      }}
    >
      <div className="dialog-body">
        <div className="confirm-head">
          <span className="engine-dialog-icon" aria-hidden="true">
            <Icon name="sparkle" size={18} />
          </span>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onCancel}>
            <Icon name="x" />
          </button>
        </div>
        <h2 id={`${id}-title`}>{title}</h2>
        <div className="engine-cards" role="radiogroup" aria-label="Write it with" onKeyDown={onCardsKey}>
          {ENGINES.map(card)}
        </div>
        {current === "cloud" && cloudNote && <p className="dim engine-dialog-note">{cloudNote}</p>}
        {warning && (
          <p className="engine-dialog-warning" data-testid={testId ? `${testId}-warning` : undefined}>
            <Icon name="alert" size={14} />
            <span>{warning}</span>
          </p>
        )}
        <div className="confirm-actions">
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={onConfirm} data-autofocus>
            <Icon name="sparkle" size={14} /> {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
