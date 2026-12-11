import { useEffect, useRef, useState } from "react";
import { Cloud } from "@calimero-network/mero-icons";
import { Icon } from "./ui";

export type StepId =
  "decode" | "load" | "transcribe" | "voices" | "diarize" | "save" | "actions";

/** `preparing`: said once a model's bytes are all in, while the runtime sets it up. */
export interface Step {
  id: StepId;
  label: string;
  preparing?: string;
}

export interface Run {
  step: StepId;
  fraction: number;
  /** A download's bytes so far and in all. */
  bytes?: { loaded: number; total: number };
  /** Cloud AI: pieces transcribed so far, and in all. */
  count?: { done: number; total: number };
}

/** How long the bar may sit still before it shimmers, so a slow piece does not look frozen. */
export const STALL_MS = 2_000;

/** `12.3 / 30.1 MB`. */
function formatDownload({
  loaded,
  total,
}: {
  loaded: number;
  total: number;
}): string {
  const mb = (n: number) => (n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0);
  return `${mb(loaded)} / ${mb(total)} MB`;
}

/** `1:23`, or `1:02:03` past an hour. */
function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** `About 2 min left`, `Less than a minute left`. */
function formatLeft(ms: number): string {
  if (ms < 60_000) return "Less than a minute left";
  const min = Math.round(ms / 60_000);
  if (min < 60) return `About ${min} min left`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `About ${h} h ${m} min left` : `About ${h} h left`;
}

/** The time now, read again every `everyMs`. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

/**
 * How a run goes: the whole bar (shimmering while it sits still), the time so
 * far and, once transcribing has a pace, the time left; each step in turn; and
 * with Cloud AI one cell per piece, filled as each is transcribed.
 */
export function UploadProgress({
  steps,
  run,
  overall,
}: {
  steps: readonly Step[];
  run: Run;
  overall: number;
}) {
  const [startedAt] = useState(() => Date.now());
  const now = useNow(1_000);

  /**
   * When transcribing began, to measure its pace from: the step on this laptop;
   * with Cloud AI the first piece, as the meeting is started and credits checked
   * inside the step before any piece goes.
   */
  const stepFrom = useRef<number | null>(null);
  if (stepFrom.current === null && run.step === "transcribe")
    stepFrom.current = Date.now();
  const countFrom = useRef<number | null>(null);
  if (countFrom.current === null && run.count) countFrom.current = Date.now();

  /** The time left, as the time so far over the share done: once a piece is in. */
  const left = (() => {
    if (run.step !== "transcribe") return null;
    const [done, from] = run.count
      ? [run.count.done / run.count.total, countFrom.current]
      : [run.fraction, stepFrom.current];
    if (from === null || !(done > 0) || done >= 1) return null;
    return (Math.max(0, now - from) / done) * (1 - done);
  })();

  /** The bar has not moved for `STALL_MS`. */
  const [stalled, setStalled] = useState(false);
  const moved = Math.round(overall * 1000);
  useEffect(() => {
    setStalled(false);
    const t = setTimeout(() => setStalled(true), STALL_MS);
    return () => clearTimeout(t);
  }, [moved]);

  const currentIndex = steps.findIndex((s) => s.id === run.step);
  const pieces = run.step === "transcribe" ? run.count : undefined;
  const inFlight = !!pieces && pieces.done < pieces.total;

  return (
    <div
      className="upload-progress"
      aria-live="polite"
      data-testid="upload-progress"
    >
      <div
        className={`upload-bar${stalled ? " stalled" : ""}`}
        role="progressbar"
        aria-label="Upload progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(overall * 100)}
        data-testid="upload-bar"
      >
        <span style={{ width: `${Math.max(2, overall * 100)}%` }} />
      </div>
      {/* Read once a second: kept out of the live region, so a screen reader is not told each tick. */}
      <div className="upload-time" aria-live="off">
        <span className="mono" data-testid="upload-elapsed">
          Elapsed {formatElapsed(now - startedAt)}
        </span>
        {left !== null && (
          <span className="mono" data-testid="upload-left">
            {formatLeft(left)}
          </span>
        )}
      </div>
      <ol className="upload-steps">
        {steps.map((s, i) => {
          const state =
            i < currentIndex ? "done" : i === currentIndex ? "active" : "todo";
          const counting =
            state === "active" && s.id === "transcribe" && run.count;
          const preparing =
            state === "active" &&
            s.preparing &&
            !!run.bytes?.total &&
            run.bytes.loaded >= run.bytes.total;
          return (
            <li key={s.id} className={`upload-step ${state}`}>
              <span className="upload-step-mark" aria-hidden="true">
                {state === "done" ? <Icon name="check" size={12} /> : null}
              </span>
              <span
                data-testid={counting ? "upload-cloud-progress" : undefined}
              >
                {counting
                  ? `Cloud AI is transcribing · ${run.count!.done} of ${run.count!.total}`
                  : preparing
                    ? s.preparing
                    : s.label}
              </span>
              {state === "active" &&
                !counting &&
                !preparing &&
                (s.id === "load" ||
                  s.id === "transcribe" ||
                  s.id === "voices" ||
                  s.id === "diarize") && (
                  <span className="dim mono">
                    {run.bytes && run.bytes.total
                      ? formatDownload(run.bytes)
                      : `${Math.round(run.fraction * 100)}%`}
                  </span>
                )}
              {state === "active" && (
                <span
                  className="upload-step-bar"
                  role="progressbar"
                  aria-label={s.label}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(run.fraction * 100)}
                >
                  <span
                    style={{ width: `${Math.max(2, run.fraction * 100)}%` }}
                  />
                </span>
              )}
              {counting && pieces && (
                <div
                  className="upload-pieces"
                  aria-live="off"
                  data-testid="upload-pieces"
                >
                  <span
                    className={`upload-pieces-cloud${inFlight ? " busy" : ""}`}
                    aria-hidden="true"
                    data-testid="upload-pieces-cloud"
                  >
                    <Cloud size={14} />
                  </span>
                  <span
                    className="upload-pieces-grid"
                    role="img"
                    aria-label={`${pieces.done} of ${pieces.total} pieces transcribed`}
                  >
                    {Array.from({ length: pieces.total }, (_, n) => (
                      <span
                        key={n}
                        className={`upload-piece${n < pieces.done ? " done" : n === pieces.done ? " current" : ""}`}
                      />
                    ))}
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {(run.step === "load" || run.step === "voices") && (
        <p className="dim upload-note">
          The first upload downloads the models once; later uploads start at
          once.
        </p>
      )}
    </div>
  );
}
