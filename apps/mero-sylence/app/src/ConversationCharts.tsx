import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import type { Insights, SegmentView } from "./generated/client";
import { Icon } from "./ui";
import { speakerLanes } from "./lib/playback";
import { formatShare, type TalkStats } from "./lib/stats";
import { formatClock, formatDuration } from "./lib/transcript";
import {
  bucketSize,
  chartSpan,
  niceScale,
  paceBuckets,
  paceSummary,
  POLARITIES,
  shareSegments,
  speakerAt,
  tickLabel,
  timeTicks,
  toneMix,
  type Polarity,
} from "./lib/charts";
import "./polish.css";
import "./charts.css";

/**
 * The Conversation card: who spoke when, the share of talk time, the pace
 * over the meeting and, once People insights ran, each person's tone mix.
 * Inline SVG drawn at the container's pixel width; colours are tokens
 * (speaker colours from playback.css, chart colours from index.css), so both
 * themes hold. Each chart has a visually hidden table with its numbers.
 */

export interface ConversationChartsProps {
  segments: readonly SegmentView[];
  labelOf: (s: SegmentView) => string;
  stats: TalkStats;
  nameOf: (label: string) => string;
  colorOf: (label: string) => string;
  /** The recording's (or the meeting's) length, ms. */
  durationMs: number;
  insights?: Insights | null;
  /** Plays from a time; without it the charts don't seek. */
  onSeek?: (ms: number) => void;
}

/** The element's content width, following resizes (a fallback where layout is absent, as in tests). */
function useWidth<T extends HTMLElement>(fallback = 560) {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

interface Tip {
  x: number;
  y: number;
  content: ReactNode;
}

/** A tooltip over the figure, kept inside its width. */
function Tooltip({ tip, width }: { tip: Tip | null; width: number }) {
  if (!tip) return null;
  const left = Math.min(Math.max(tip.x, 8), width - 8);
  const flip = tip.x > width - 140;
  return (
    <div
      className="chart-tip"
      aria-hidden="true"
      style={{ left, top: tip.y, transform: `translate(${flip ? "calc(-100% - 12px)" : "12px"}, -50%)` }}
    >
      {tip.content}
    </div>
  );
}

/** A unique id safe inside `url(#…)`. */
function useSvgId(prefix: string) {
  return `${prefix}-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const pointerX = (e: MouseEvent<Element>, svg: SVGSVGElement | null) => {
  const box = svg?.getBoundingClientRect();
  return { x: e.clientX - (box?.left ?? 0), y: e.clientY - (box?.top ?? 0) };
};

/** A bar with a rounded top and a square foot at the baseline. */
function columnPath(x: number, y: number, w: number, h: number, r = 4): string {
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

// ── 1. who spoke when ──────────────────────────────────────────────────────

const LANE_H = 22;
const AXIS_H = 22;

function Timeline({ segments, labelOf, stats, nameOf, colorOf, span, onSeek }: ChartInput) {
  const [box, width] = useWidth<HTMLDivElement>();
  const svg = useRef<SVGSVGElement | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const order = useMemo(() => stats.speakers.map((s) => s.label), [stats]);
  const lanes = useMemo(() => speakerLanes(segments, labelOf, order, span), [segments, labelOf, order, span]);
  const labelW = Math.min(120, Math.max(72, width * 0.18));
  const plotW = Math.max(40, width - labelW - 8);
  const height = lanes.length * LANE_H + AXIS_H;
  const ticks = timeTicks(span, width < 420 ? 4 : 6);
  const xOf = (ms: number) => labelW + (ms / span) * plotW;

  const msAt = (x: number) => Math.min(span, Math.max(0, ((x - labelW) / plotW) * span));
  const move = (e: MouseEvent<SVGRectElement>) => {
    const p = pointerX(e, svg.current);
    const ms = msAt(p.x);
    const who = speakerAt(segments, labelOf, ms);
    setCursor(p.x);
    setTip({
      x: p.x,
      y: p.y,
      content: (
        <>
          <span className="mono">{formatClock(ms)}</span>
          {who ? (
            <span className="chart-tip-row">
              <span className="chart-key" style={{ "--key": colorOf(who) } as CSSProperties} />
              {nameOf(who)}
            </span>
          ) : (
            <span className="chart-tip-dim">No one speaking</span>
          )}
          {onSeek && <span className="chart-tip-dim">Click to play from here</span>}
        </>
      ),
    });
  };
  const leave = () => {
    setTip(null);
    setCursor(null);
  };

  const summary = `Who spoke when over ${formatDuration(span)}: ${stats.speakers
    .map((s) => `${nameOf(s.label)} spoke ${s.turns} ${s.turns === 1 ? "time" : "times"}, first at ${formatClock(s.firstMs)}`)
    .join("; ")}.`;

  return (
    <figure className="chart-fig chart-timeline" data-testid="chart-timeline">
      <figcaption className="chart-title">
        Who spoke when
        {onSeek && <span className="chart-sub">Click a moment to play from there</span>}
      </figcaption>
      <div className="chart-box" ref={box}>
        <svg ref={svg} role="img" aria-label={summary} width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
          {ticks.map((t) => (
            <line key={t} className="chart-grid" x1={xOf(t)} x2={xOf(t)} y1={0} y2={lanes.length * LANE_H} />
          ))}
          {lanes.map((lane, i) => {
            const y = i * LANE_H;
            return (
              <g key={lane.label} data-testid="timeline-lane">
                <text className="chart-label" x={0} y={y + LANE_H / 2} dominantBaseline="central">
                  {truncate(nameOf(lane.label), labelW > 100 ? 16 : 11)}
                </text>
                <rect className="chart-track" x={labelW} y={y + 5} width={plotW} height={LANE_H - 10} rx={3} />
                {lane.spans.map((s, j) => (
                  <rect
                    key={j}
                    x={labelW + s.from * plotW}
                    y={y + 5}
                    width={Math.max(2, (s.to - s.from) * plotW)}
                    height={LANE_H - 10}
                    rx={2}
                    style={{ fill: colorOf(lane.label) }}
                  />
                ))}
              </g>
            );
          })}
          {ticks.map((t, i) => (
            <text
              key={t}
              className="chart-axis"
              x={xOf(t)}
              y={lanes.length * LANE_H + 15}
              textAnchor={i === 0 ? "start" : "middle"}
            >
              {tickLabel(t)}
            </text>
          ))}
          {cursor !== null && <line className="chart-cursor" x1={cursor} x2={cursor} y1={0} y2={lanes.length * LANE_H} />}
          <rect
            className={`chart-hit${onSeek ? " seekable" : ""}`}
            x={labelW}
            y={0}
            width={plotW}
            height={lanes.length * LANE_H}
            onPointerMove={move}
            onPointerLeave={leave}
            onClick={onSeek ? (e) => onSeek(Math.round(msAt(pointerX(e, svg.current).x))) : undefined}
            data-testid="timeline-hit"
          />
        </svg>
        <Tooltip tip={tip} width={width} />
      </div>
      <table className="visually-hidden-text">
        <caption>Who spoke when</caption>
        <thead>
          <tr>
            <th scope="col">Speaker</th>
            <th scope="col">Turns</th>
            <th scope="col">First spoke</th>
            <th scope="col">Longest turn</th>
          </tr>
        </thead>
        <tbody>
          {stats.speakers.map((s) => (
            <tr key={s.label}>
              <th scope="row">{nameOf(s.label)}</th>
              <td>{s.turns}</td>
              <td>{formatClock(s.firstMs)}</td>
              <td>{formatDuration(s.longestTurnMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

// ── 2. share of talk time ──────────────────────────────────────────────────

const SHARE_H = 14;

function Share({ stats, nameOf, colorOf }: ChartInput) {
  const [box, width] = useWidth<HTMLDivElement>(280);
  const [tip, setTip] = useState<Tip | null>(null);
  const clip = useSvgId("share-clip");
  const segs = useMemo(() => shareSegments(stats.speakers), [stats]);
  const gap = 2;
  const usable = width - gap * Math.max(0, segs.length - 1);
  const summary = `Share of talk time: ${segs.map((s) => `${nameOf(s.label)} ${formatShare(s.share)}`).join(", ")}.`;

  return (
    <figure className="chart-fig" data-testid="chart-share">
      <figcaption className="chart-title">
        Share of talk time
        <span className="chart-sub">{formatDuration(stats.totalTalkMs)} of speech</span>
      </figcaption>
      <div className="chart-box" ref={box}>
        <svg role="img" aria-label={summary} width="100%" height={SHARE_H} viewBox={`0 0 ${width} ${SHARE_H}`}>
          <defs>
            <clipPath id={clip}>
              <rect x={0} y={0} width={width} height={SHARE_H} rx={4} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${clip})`}>
            {segs.map((s, i) => (
              <rect
                key={s.label}
                x={s.from * usable + i * gap}
                y={0}
                width={Math.max(1, s.share * usable)}
                height={SHARE_H}
                style={{ fill: colorOf(s.label) }}
                data-testid="share-seg"
                onPointerMove={(e) => {
                  const p = pointerX(e, e.currentTarget.ownerSVGElement);
                  setTip({
                    x: p.x,
                    y: p.y,
                    content: (
                      <>
                        <span className="chart-tip-row">
                          <span className="chart-key" style={{ "--key": colorOf(s.label) } as CSSProperties} />
                          {nameOf(s.label)}
                        </span>
                        <span>
                          {formatShare(s.share)} · {formatDuration(s.talkMs)}
                        </span>
                      </>
                    ),
                  });
                }}
                onPointerLeave={() => setTip(null)}
              />
            ))}
          </g>
        </svg>
        <Tooltip tip={tip} width={width} />
      </div>
      <ul className="chart-legend" aria-hidden="true">
        {segs.map((s) => (
          <li key={s.label}>
            <span className="chart-key" style={{ "--key": colorOf(s.label) } as CSSProperties} />
            <span className="chart-legend-name">{nameOf(s.label)}</span>
            <span className="chart-legend-value">{formatShare(s.share)}</span>
          </li>
        ))}
      </ul>
      <table className="visually-hidden-text">
        <caption>Share of talk time</caption>
        <thead>
          <tr>
            <th scope="col">Speaker</th>
            <th scope="col">Share</th>
            <th scope="col">Talk time</th>
          </tr>
        </thead>
        <tbody>
          {segs.map((s) => (
            <tr key={s.label}>
              <th scope="row">{nameOf(s.label)}</th>
              <td>{formatShare(s.share)}</td>
              <td>{formatDuration(s.talkMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

// ── 3. pace ────────────────────────────────────────────────────────────────

const PACE_H = 120;
const PACE_AXIS_W = 30;
const PACE_TOP = 16;

function Pace({ segments, span, onSeek }: ChartInput) {
  const [box, width] = useWidth<HTMLDivElement>(280);
  const svg = useRef<SVGSVGElement | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const size = bucketSize(span);
  const buckets = useMemo(() => paceBuckets(segments, span, size), [segments, span, size]);
  const sum = paceSummary(buckets);
  const scale = niceScale(sum.peak?.wpm ?? 0, 3);
  const plotW = Math.max(40, width - PACE_AXIS_W);
  const plotH = PACE_H - AXIS_H - PACE_TOP;
  const band = plotW / buckets.length;
  const barW = Math.max(1, Math.min(24, band - 2));
  const yOf = (v: number) => PACE_TOP + plotH - (v / scale.max) * plotH;
  const xOf = (ms: number) => PACE_AXIS_W + (ms / (buckets.length * size)) * plotW;
  const ticks = timeTicks(span, width < 320 ? 3 : 5);
  const sizeName = size < 60_000 ? `${size / 1000}-second` : `${size / 60_000}-minute`;

  const summary = sum.peak
    ? `Pace: ${sum.averageWpm} words per minute on average; busiest ${formatClock(sum.peak.startMs)}–${formatClock(sum.peak.endMs)} at ${sum.peak.wpm} per minute; ${sum.quiet} quiet ${sizeName} ${sum.quiet === 1 ? "stretch" : "stretches"}.`
    : "Pace: no words yet.";

  return (
    <figure className="chart-fig" data-testid="chart-pace">
      <figcaption className="chart-title">
        Pace
        <span className="chart-sub">
          Words per minute, per {sizeName} stretch · {sum.averageWpm} avg
        </span>
      </figcaption>
      <div className="chart-box" ref={box}>
        <svg ref={svg} role="img" aria-label={summary} width="100%" height={PACE_H} viewBox={`0 0 ${width} ${PACE_H}`}>
          {scale.ticks.map((t) => (
            <g key={t}>
              <line className="chart-grid" x1={PACE_AXIS_W} x2={width} y1={yOf(t)} y2={yOf(t)} />
              <text className="chart-axis" x={PACE_AXIS_W - 6} y={yOf(t)} textAnchor="end" dominantBaseline="central">
                {t}
              </text>
            </g>
          ))}
          {buckets.map((b, i) => {
            const h = Math.max(0, PACE_TOP + plotH - yOf(b.wpm));
            const x = PACE_AXIS_W + i * band + (band - barW) / 2;
            return (
              <g key={b.startMs}>
                {h > 0 && (
                  <path
                    className={`chart-pace-bar${hover !== null && hover !== i ? " dim" : ""}`}
                    d={columnPath(x, yOf(b.wpm), barW, h, Math.min(4, barW / 2))}
                    data-testid="pace-bar"
                  />
                )}
                <rect
                  className={`chart-hit${onSeek ? " seekable" : ""}`}
                  x={PACE_AXIS_W + i * band}
                  y={0}
                  width={band}
                  height={PACE_TOP + plotH}
                  onPointerMove={(e) => {
                    const p = pointerX(e, svg.current);
                    setHover(i);
                    setTip({
                      x: p.x,
                      y: p.y,
                      content: (
                        <>
                          <span className="mono">
                            {formatClock(b.startMs)}–{formatClock(b.endMs)}
                          </span>
                          <span>{b.words ? `${b.wpm} words/min · ${b.words.toLocaleString()} words` : "Quiet"}</span>
                          {onSeek && <span className="chart-tip-dim">Click to play from here</span>}
                        </>
                      ),
                    });
                  }}
                  onPointerLeave={() => {
                    setHover(null);
                    setTip(null);
                  }}
                  onClick={onSeek ? () => onSeek(b.startMs) : undefined}
                />
              </g>
            );
          })}
          {sum.peak && (
            <text
              className="chart-value"
              x={Math.min(width - 4, Math.max(PACE_AXIS_W + 4, PACE_AXIS_W + buckets.indexOf(sum.peak) * band + band / 2))}
              y={yOf(sum.peak.wpm) - 5}
              textAnchor="middle"
            >
              {sum.peak.wpm}
            </text>
          )}
          <line className="chart-baseline" x1={PACE_AXIS_W} x2={width} y1={PACE_TOP + plotH} y2={PACE_TOP + plotH} />
          {ticks.map((t, i) => (
            <text key={t} className="chart-axis" x={xOf(t)} y={PACE_H - 6} textAnchor={i === 0 ? "start" : "middle"}>
              {tickLabel(t)}
            </text>
          ))}
        </svg>
        <Tooltip tip={tip} width={width} />
      </div>
      <table className="visually-hidden-text">
        <caption>Words per minute over the meeting</caption>
        <thead>
          <tr>
            <th scope="col">From</th>
            <th scope="col">To</th>
            <th scope="col">Words per minute</th>
          </tr>
        </thead>
        <tbody>
          {buckets.map((b) => (
            <tr key={b.startMs}>
              <th scope="row">{formatClock(b.startMs)}</th>
              <td>{formatClock(b.endMs)}</td>
              <td>{b.wpm}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

// ── 4. tone by person ──────────────────────────────────────────────────────

const POLARITY_NAME: Record<Polarity, string> = { positive: "Positive", curious: "Curious", concerned: "Concerned" };
const TONE_ROW = 24;
const NEUTRAL_W = 84;

function ToneChart({ insights, stats, nameOf, colorOf }: ChartInput & { insights: Insights }) {
  const [box, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  const clip = useSvgId("tone-clip");
  const rows = useMemo(() => toneMix(insights.people, stats.speakers.map((s) => s.label)), [insights, stats]);
  if (!rows.length) return null;
  const labelW = Math.min(120, Math.max(72, width * 0.18));
  const plotW = Math.max(40, width - labelW - NEUTRAL_W);
  const height = rows.length * TONE_ROW;
  const gap = 2;
  const summary = `Tone by person, besides neutral: ${rows
    .map(
      (r) =>
        `${nameOf(r.label)} ${POLARITIES.map((p) => `${formatShare(r[p])} ${p}`).join(", ")} (${formatShare(r.neutral)} neutral)`,
    )
    .join("; ")}.`;

  return (
    <figure className="chart-fig chart-tone" data-testid="chart-tone">
      <figcaption className="chart-title">
        Tone by person
        <span className="chart-sub">From People insights, besides neutral speech</span>
      </figcaption>
      <ul className="chart-legend" aria-hidden="true">
        {POLARITIES.map((p) => (
          <li key={p}>
            <span className={`chart-key tone-${p}`} />
            <span className="chart-legend-name">{POLARITY_NAME[p]}</span>
          </li>
        ))}
      </ul>
      <div className="chart-box" ref={box}>
        <svg role="img" aria-label={summary} width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
          {rows.map((r, i) => {
            const y = i * TONE_ROW + 5;
            const h = TONE_ROW - 10;
            const parts = POLARITIES.filter((p) => r[p] > 0);
            const usable = plotW - gap * Math.max(0, parts.length - 1);
            let x = labelW;
            return (
              <g key={r.label} data-testid="tone-row">
                <circle cx={4} cy={y + h / 2} r={4} style={{ fill: colorOf(r.label) }} />
                <text className="chart-label" x={14} y={y + h / 2} dominantBaseline="central">
                  {truncate(nameOf(r.label), labelW > 100 ? 14 : 9)}
                </text>
                <clipPath id={`${clip}-${i}`}>
                  <rect x={labelW} y={y} width={plotW} height={h} rx={4} />
                </clipPath>
                <text className="chart-axis" x={width} y={y + h / 2} textAnchor="end" dominantBaseline="central">
                  {formatShare(r.neutral)} neutral
                </text>
                <g clipPath={`url(#${clip}-${i})`}>
                  {!parts.length && <rect className="chart-track" x={labelW} y={y} width={plotW} height={h} />}
                  {parts.map((p) => {
                    const w = r[p] * usable;
                    const at = x;
                    x += w + gap;
                    return (
                      <rect
                        key={p}
                        className={`tone-${p}`}
                        x={at}
                        y={y}
                        width={Math.max(1, w)}
                        height={h}
                        onPointerMove={(e) => {
                          const pt = pointerX(e, e.currentTarget.ownerSVGElement);
                          setTip({
                            x: pt.x,
                            y: pt.y,
                            content: (
                              <>
                                <span>{nameOf(r.label)}</span>
                                <span className="chart-tip-row">
                                  <span className={`chart-key tone-${p}`} />
                                  {formatShare(r[p])} {p}
                                </span>
                              </>
                            ),
                          });
                        }}
                        onPointerLeave={() => setTip(null)}
                      />
                    );
                  })}
                </g>
              </g>
            );
          })}
        </svg>
        <Tooltip tip={tip} width={width} />
      </div>
      <table className="visually-hidden-text">
        <caption>Tone by person</caption>
        <thead>
          <tr>
            <th scope="col">Person</th>
            {POLARITIES.map((p) => (
              <th key={p} scope="col">
                {POLARITY_NAME[p]}
              </th>
            ))}
            <th scope="col">Neutral overall</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row">{nameOf(r.label)}</th>
              {POLARITIES.map((p) => (
                <td key={p}>{formatShare(r[p])}</td>
              ))}
              <td>{formatShare(r.neutral)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

// ── the card ───────────────────────────────────────────────────────────────

type ChartInput = Omit<ConversationChartsProps, "durationMs" | "insights"> & { span: number };

export function ConversationCharts({ durationMs, insights, ...rest }: ConversationChartsProps) {
  const span = useMemo(() => chartSpan(rest.segments, durationMs), [rest.segments, durationMs]);
  if (!rest.segments.length || !rest.stats.speakers.length) return null;
  const input: ChartInput = { ...rest, span };
  return (
    <section className="card conversation-card" aria-labelledby="conversation-title" data-testid="conversation-card">
      <div className="card-head">
        <span className="section-icon violet" aria-hidden="true">
          <Icon name="wave" size={14} />
        </span>
        <h2 id="conversation-title">Conversation</h2>
        <span className="dim">
          {formatDuration(span)} · {rest.stats.speakers.length} {rest.stats.speakers.length === 1 ? "speaker" : "speakers"}
        </span>
      </div>
      <Timeline {...input} />
      <div className="chart-pair">
        <Share {...input} />
        <Pace {...input} />
      </div>
      {insights && insights.people.length > 0 && <ToneChart {...input} insights={insights} />}
    </section>
  );
}
