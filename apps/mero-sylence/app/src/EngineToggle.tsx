import { useId, useRef, type KeyboardEvent } from "react";
import { CLOUD_AI_READY, type AnalyzeWith } from "./lib/analyzeWith";
import { Icon } from "./ui";
import "./engine.css";

const ENGINES: readonly AnalyzeWith[] = ["local", "cloud"];

/**
 * Which model runs: the one on this laptop or Cloud AI. A two-option radio
 * group with a thumb that slides to the choice. Cloud AI shimmers softly when
 * it can be picked; while it can't, it is greyed and says "Coming soon" in a
 * tooltip. Arrow keys move the choice, like any radio group.
 */
export function EngineToggle({
  value,
  onChange,
  cloudDisabled = !CLOUD_AI_READY,
  localLabel = "Local model",
  label,
  labelledBy,
  className,
  testId,
}: {
  value: AnalyzeWith;
  onChange: (engine: AnalyzeWith) => void;
  /** Cloud AI can't be picked yet: greyed, "Coming soon". Defaults to the build's flag. */
  cloudDisabled?: boolean;
  localLabel?: string;
  /** The group's name, when no visible label names it. */
  label?: string;
  /** The id of the visible label. */
  labelledBy?: string;
  className?: string;
  /** The group's test id; each option gets `<testId>-local` and `<testId>-cloud`. */
  testId?: string;
}) {
  const id = useId();
  const buttons = useRef<Partial<Record<AnalyzeWith, HTMLButtonElement | null>>>({});
  const enabled = (v: AnalyzeWith) => v === "local" || !cloudDisabled;
  // The thumb sits on the choice; a choice that can't be made shows as local.
  const current: AnalyzeWith = enabled(value) ? value : "local";

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const at = ENGINES.indexOf(current);
    for (let i = 1; i < ENGINES.length; i++) {
      const next = ENGINES[(at + step * i + ENGINES.length) % ENGINES.length]!;
      if (!enabled(next)) continue;
      onChange(next);
      buttons.current[next]?.focus();
      return;
    }
  };

  return (
    <div
      className={`engine-toggle${className ? ` ${className}` : ""}`}
      role="radiogroup"
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      data-value={current}
      data-testid={testId}
      onKeyDown={onKeyDown}
    >
      <span className="engine-toggle-thumb" aria-hidden="true" />
      {ENGINES.map((v) => {
        const off = !enabled(v);
        const tip = `${id}-${v}-tip`;
        return (
          <span key={v} className={`engine-toggle-item${off ? " off" : ""}`}>
            <button
              ref={(el) => {
                buttons.current[v] = el;
              }}
              type="button"
              role="radio"
              aria-checked={current === v}
              tabIndex={current === v ? 0 : -1}
              className={`engine-toggle-option ${v}${current === v ? " active" : ""}`}
              disabled={off}
              aria-describedby={off ? tip : undefined}
              onClick={() => onChange(v)}
              data-testid={testId ? `${testId}-${v}` : undefined}
            >
              <Icon name={v === "local" ? "monitor" : "sparkle"} size={12} />
              <span className="engine-toggle-label">{v === "local" ? localLabel : "Cloud AI"}</span>
            </button>
            {off && (
              <span className="engine-toggle-tip" role="tooltip" id={tip}>
                Coming soon
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}
