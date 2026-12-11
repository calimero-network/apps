import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { TierId } from "../../extension/src/lib/tiers";
import type { Speed, TierOption } from "./lib/device";
import { formatMb } from "./lib/modelDownloads";
import { Icon } from "./ui";

const SPEED: Record<Speed, string> = { fast: "fast here", moderate: "moderate speed", slow: "slow here" };

/** "1.5 GB · downloads once · fast here". */
function optionMeta(o: TierOption): string {
  return `${formatMb(o.sizeMb)} · ${o.cached ? "on this device" : "downloads once"} · ${SPEED[o.speed]}`;
}

/**
 * The speech model, as a select-only combobox: a button showing the choice,
 * and a listbox of every model with its size, whether it is downloaded, and
 * how fast it runs here. Models that cannot run here are listed, greyed, with
 * the reason. Keyboard: arrows, Home/End, Enter or Space to pick, Escape or
 * Tab to close. The list opens inside the dialog (a modal dialog's top layer
 * would cover a list drawn on the page).
 */
export function ModelPicker({
  options,
  value,
  recommended,
  onChange,
  labelledBy,
}: {
  options: readonly TierOption[];
  value: TierId;
  recommended: TierId;
  onChange: (tier: TierId) => void;
  /** The id of the visible label. */
  labelledBy: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(value);
  const button = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLUListElement | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const current = options.find((o) => o.id === value) ?? options[0]!;

  useEffect(() => {
    if (!open) return;
    list.current?.focus();
    const outside = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  useEffect(() => {
    if (open) document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, active, id]);

  const show = () => {
    setActive(value);
    setOpen(true);
  };
  const close = (focus = true) => {
    setOpen(false);
    if (focus) button.current?.focus();
  };
  const pick = (o: TierOption) => {
    if (o.blocked) return;
    onChange(o.id);
    close();
  };
  const move = (by: number | "first" | "last") => {
    const at = options.findIndex((o) => o.id === active);
    const next = by === "first" ? 0 : by === "last" ? options.length - 1 : Math.min(options.length - 1, Math.max(0, at + by));
    setActive(options[next]!.id);
  };

  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      show();
    }
  };
  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(1),
      ArrowUp: () => move(-1),
      Home: () => move("first"),
      End: () => move("last"),
      Enter: () => pick(options.find((o) => o.id === active)!),
      " ": () => pick(options.find((o) => o.id === active)!),
      // Escape closes the list, not the dialog around it.
      Escape: () => close(),
    };
    if (e.key === "Tab") {
      close(false);
      return;
    }
    const act = keys[e.key];
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    act();
  };

  return (
    <div className={`model-picker${open ? " open" : ""}`} ref={root}>
      <button
        ref={button}
        type="button"
        className="model-picker-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-labelledby={`${labelledBy} ${id}-value`}
        onClick={() => (open ? close() : show())}
        onKeyDown={onButtonKey}
        data-testid="upload-model"
      >
        <span className="model-picker-value" id={`${id}-value`}>
          <span className="model-picker-name">
            <span className="model-picker-title">{current.name}</span>
          </span>
          {/* The badge leads the details line, so the name keeps its room. */}
          <span className="model-picker-detail">
            {current.id === recommended && <span className="model-badge">Recommended</span>}
            <span className="model-picker-meta">{optionMeta(current)}</span>
          </span>
        </span>
        <Icon name="down" size={14} />
      </button>
      {open && (
        <ul
          ref={list}
          id={`${id}-list`}
          role="listbox"
          tabIndex={-1}
          aria-labelledby={labelledBy}
          aria-activedescendant={`${id}-${active}`}
          className="model-picker-list"
          onKeyDown={onListKey}
        >
          {options.map((o, i) => (
            <li
              key={o.id}
              id={`${id}-${o.id}`}
              role="option"
              aria-selected={o.id === value}
              aria-disabled={o.blocked ? true : undefined}
              className={`model-option${o.id === active ? " active" : ""}${o.blocked ? " blocked" : ""}`}
              // Each option rises a beat after the one above it.
              style={{ "--i": i } as CSSProperties}
              onPointerMove={() => setActive(o.id)}
              onClick={() => pick(o)}
              data-testid={`upload-model-${o.id}`}
            >
              <span className="model-option-check" aria-hidden="true">
                {o.id === value && <Icon name="check" size={14} />}
              </span>
              <span className="model-option-text">
                <span className="model-picker-name">
                  {o.name}
                  {o.id === recommended && <span className="model-badge">Recommended</span>}
                </span>
                <span className="model-picker-meta">{optionMeta(o)}</span>
                {(o.blocked ?? o.warning) && (
                  <span className={`model-option-note${o.blocked ? "" : " warn"}`}>
                    <Icon name={o.blocked ? "x" : "alert"} size={12} />
                    {o.blocked ?? o.warning}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
