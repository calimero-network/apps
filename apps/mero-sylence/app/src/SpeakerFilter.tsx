import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { inPopover, Popover } from "./Popover";
import { usePresence } from "./usePresence";
import { Icon } from "./ui";
import { filterLabel, narrows, type FilterSpeaker } from "./lib/speakerFilter";

/**
 * Narrows the transcript to some speakers: one button that opens a list to
 * tick. Arrows move, Space or Enter ticks, Escape closes and hands focus back.
 */
export function SpeakerFilter({
  speakers,
  who,
  onChange,
}: {
  speakers: readonly FilterSpeaker[];
  /** The labels picked; empty is everyone. */
  who: ReadonlySet<string>;
  onChange: (who: Set<string>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const presence = usePresence(open);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const options = useRef<(HTMLLIElement | null)[]>([]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node) && !inPopover(e.target)) setOpen(false);
    };
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  // Opening puts focus on the active row once the popover is drawn (it waits to measure its anchor).
  const openAt = useRef(0);
  useEffect(() => {
    if (!open) return;
    const t = requestAnimationFrame(() => options.current[openAt.current]?.focus());
    return () => cancelAnimationFrame(t);
  }, [open]);

  const toggle = (label: string) => {
    const next = new Set(who);
    if (next.has(label)) next.delete(label);
    else next.add(label);
    onChange(next);
  };
  const move = (to: number) => {
    const n = speakers.length;
    if (!n) return;
    const i = (to + n) % n;
    setActive(i);
    options.current[i]?.focus();
  };
  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        move(active + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        move(active - 1);
        break;
      case "Home":
        e.preventDefault();
        move(0);
        break;
      case "End":
        e.preventDefault();
        move(speakers.length - 1);
        break;
      case " ":
      case "Enter": {
        e.preventDefault();
        const sp = speakers[active];
        if (sp) toggle(sp.label);
        break;
      }
    }
  };

  const allPicked = speakers.length > 0 && speakers.every((s) => who.has(s.label));
  const isNarrowed = narrows(who, speakers);
  const shown = isNarrowed ? speakers.filter((s) => who.has(s.label)) : speakers;
  const dots = shown.slice(0, 3);

  return (
    <div className="speaker-filter" ref={wrap}>
      <button
        ref={button}
        type="button"
        className={`btn small speaker-filter-button${isNarrowed ? " narrowed" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Speakers: ${filterLabel(who, speakers)}`}
        onClick={() => {
          // It opens on the first ticked row, or the first row.
          if (!open) {
            openAt.current = Math.max(
              0,
              speakers.findIndex((s) => who.has(s.label)),
            );
            setActive(openAt.current);
          }
          setOpen((o) => !o);
        }}
        data-testid="speaker-filter"
      >
        <span className="spk-dots" aria-hidden="true">
          {dots.map((s) => (
            <span key={s.label} className="spk-dot" style={{ "--spk": s.color } as CSSProperties} />
          ))}
        </span>
        <span className="speaker-filter-label">{filterLabel(who, speakers)}</span>
        <Icon name="down" size={14} />
      </button>
      {presence.mounted && (
        <Popover anchor={button.current} closing={presence.closing} width={260} label="Filter by speaker">
          <div className="speaker-picker">
            <ul className="speaker-options" role="listbox" aria-label="Speakers" aria-multiselectable="true" onKeyDown={onListKey}>
              {speakers.map((s, i) => {
                const on = who.has(s.label);
                return (
                  <li
                    key={s.label}
                    ref={(el) => {
                      options.current[i] = el;
                    }}
                    role="option"
                    aria-selected={on}
                    tabIndex={i === active ? 0 : -1}
                    className={`speaker-option${on ? " on" : ""}`}
                    style={{ "--spk": s.color } as CSSProperties}
                    onClick={() => {
                      setActive(i);
                      toggle(s.label);
                    }}
                    onFocus={() => setActive(i)}
                  >
                    <span className="speaker-check" aria-hidden="true">
                      {on && <Icon name="check" size={12} />}
                    </span>
                    <span className="spk-dot" aria-hidden="true" />
                    <span className="speaker-option-name">{s.name}</span>
                    {s.lines > 0 && (
                      <span className="chip-count" aria-label={`${s.lines.toLocaleString()} ${s.lines === 1 ? "line" : "lines"}`}>
                        {s.lines.toLocaleString()}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="speaker-picker-foot">
              <button
                type="button"
                className="btn small ghost"
                disabled={allPicked}
                onClick={() => onChange(new Set(speakers.map((s) => s.label)))}
              >
                Select all
              </button>
              <button type="button" className="btn small ghost" disabled={who.size === 0} onClick={() => onChange(new Set())}>
                Clear
              </button>
              <button type="button" className="btn small primary" onClick={() => close(true)}>
                Done
              </button>
            </div>
          </div>
        </Popover>
      )}
    </div>
  );
}
