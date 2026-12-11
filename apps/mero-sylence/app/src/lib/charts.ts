import type { PersonInsight, SegmentView } from "../generated/client";
import { toneOf, type Tone } from "./insights";
import type { SpeakerStats } from "./stats";

/**
 * The Conversation card's pure half: time axes, the pace buckets, talk-share
 * segments and the tone mix per person. `charts.test.ts` pins each part.
 */

type Timed = Pick<SegmentView, "startMs" | "endMs">;
type Line = Pick<SegmentView, "startMs" | "endMs" | "text">;

const MINUTE = 60_000;

/** The meeting's length for the charts: the recording's, or the last line's end if that runs later. */
export function chartSpan(lines: readonly Timed[], durationMs: number): number {
  return lines.reduce((n, l) => Math.max(n, l.endMs), Math.max(0, durationMs)) || 1;
}

/** Tick steps for a time axis, ms: 15 s up to 2 h. */
const TIME_STEPS = [15_000, 30_000, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, 60 * MINUTE, 120 * MINUTE];

/** Clean tick times from 0 to `spanMs`: the smallest step that keeps at most `max` ticks. */
export function timeTicks(spanMs: number, max = 6): number[] {
  const step = TIME_STEPS.find((s) => Math.floor(spanMs / s) + 1 <= max) ?? TIME_STEPS[TIME_STEPS.length - 1]!;
  const ticks: number[] = [];
  for (let t = 0; t <= spanMs; t += step) ticks.push(t);
  return ticks;
}

/** A tick label: `0`, `45s`, `12m`, `1h`, `1h 30m`. */
export function tickLabel(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s === 0) return "0";
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** Bucket sizes for the pace chart, ms. */
const BUCKETS = [30_000, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE];

/** The smallest bucket that splits `spanMs` into at most `max` buckets. */
export function bucketSize(spanMs: number, max = 30): number {
  return BUCKETS.find((b) => Math.ceil(spanMs / b) <= max) ?? BUCKETS[BUCKETS.length - 1]!;
}

export interface PaceBucket {
  startMs: number;
  endMs: number;
  words: number;
  /** Words per minute over the whole bucket, silences included. */
  wpm: number;
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/**
 * Words spoken per bucket of the meeting: each line's words are spread over
 * the buckets its time covers. A bucket with no words is a silence.
 */
export function paceBuckets(lines: readonly Line[], spanMs: number, sizeMs = bucketSize(spanMs)): PaceBucket[] {
  const count = Math.max(1, Math.ceil(spanMs / sizeMs));
  const words = new Array<number>(count).fill(0);
  for (const line of lines) {
    const n = wordCount(line.text);
    if (!n) continue;
    const from = Math.max(0, line.startMs);
    const to = Math.max(from, line.endMs);
    if (to === from) {
      words[Math.min(count - 1, Math.floor(from / sizeMs))]! += n;
      continue;
    }
    for (let i = Math.floor(from / sizeMs); i < count && i * sizeMs < to; i++) {
      const overlap = Math.min(to, (i + 1) * sizeMs) - Math.max(from, i * sizeMs);
      if (overlap > 0) words[i]! += (n * overlap) / (to - from);
    }
  }
  return words.map((w, i) => {
    const startMs = i * sizeMs;
    const endMs = Math.min(spanMs, (i + 1) * sizeMs);
    const rounded = Math.round(w);
    return { startMs, endMs, words: rounded, wpm: Math.round(w / (Math.max(endMs - startMs, 1) / MINUTE)) };
  });
}

/** A clean axis top above `value` (1, 2, 2.5 or 5 × 10ⁿ) and its ticks, 0 included. */
export function niceScale(value: number, maxTicks = 4): { max: number; ticks: number[] } {
  if (!(value > 0)) return { max: 1, ticks: [0, 1] };
  const rough = value / maxTicks;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s * maxTicks >= value)!;
  const max = Math.ceil(value / step) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= max + step / 1e6; t += step) ticks.push(Math.round(t * 1e6) / 1e6);
  return { max, ticks };
}

export interface PaceSummary {
  /** The busiest bucket, or null with no words at all. */
  peak: PaceBucket | null;
  /** Buckets with no words. */
  quiet: number;
  /** Words per minute over the whole meeting. */
  averageWpm: number;
}

export function paceSummary(buckets: readonly PaceBucket[]): PaceSummary {
  let peak: PaceBucket | null = null;
  let words = 0;
  for (const b of buckets) {
    words += b.words;
    if (b.words > 0 && (!peak || b.wpm > peak.wpm)) peak = b;
  }
  const span = buckets.length ? buckets[buckets.length - 1]!.endMs - buckets[0]!.startMs : 0;
  return {
    peak,
    quiet: buckets.filter((b) => b.words === 0).length,
    averageWpm: span > 0 ? Math.round(words / (span / MINUTE)) : 0,
  };
}

export interface ShareSegment {
  label: string;
  talkMs: number;
  share: number;
  /** Where the segment starts along the bar, 0–1. */
  from: number;
}

/** The talk-share bar: speakers in `stats` order (biggest first), laid end to end. */
export function shareSegments(speakers: readonly SpeakerStats[]): ShareSegment[] {
  let from = 0;
  return speakers
    .filter((s) => s.talkMs > 0)
    .map((s) => {
      const seg = { label: s.label, talkMs: s.talkMs, share: s.share, from };
      from += s.share;
      return seg;
    });
}

/** A non-neutral tone collapsed to one polarity: warm, inquisitive, or concerned. */
export type Polarity = "positive" | "curious" | "concerned";

export const POLARITIES: readonly Polarity[] = ["positive", "curious", "concerned"];

const POLARITY_OF: Record<Tone, Polarity | null> = {
  enthusiastic: "positive",
  positive: "positive",
  neutral: null,
  curious: "curious",
  concerned: "concerned",
  frustrated: "concerned",
};

export interface ToneMix {
  label: string;
  /** Shares of the person's non-neutral emotions, 0–1, summing to 1 (all 0 when every emotion is neutral). */
  positive: number;
  curious: number;
  concerned: number;
  /** The neutral share of all the person's listed emotions, 0–1. */
  neutral: number;
}

/**
 * Each analysed person's non-neutral emotions as a positive / curious /
 * concerned mix, with the neutral share beside it, in `order` (unknown people
 * last). Most speech is neutral, so leaving it out of the mix keeps a calm
 * speaker's shape visible. People with no emotions are left out.
 */
export function toneMix(people: readonly PersonInsight[], order: readonly string[] = []): ToneMix[] {
  const rank = (label: string) => {
    const i = order.indexOf(label);
    return i < 0 ? order.length : i;
  };
  return people
    .map((p) => {
      const mass: Record<Polarity, number> = { positive: 0, curious: 0, concerned: 0 };
      let neutral = 0;
      for (const e of p.emotions) {
        const share = Math.max(0, e.share);
        const polarity = POLARITY_OF[toneOf(e.label)];
        if (polarity) mass[polarity] += share;
        else neutral += share;
      }
      const emotive = mass.positive + mass.curious + mass.concerned;
      const total = emotive + neutral;
      return {
        label: p.label,
        total,
        positive: emotive ? mass.positive / emotive : 0,
        curious: emotive ? mass.curious / emotive : 0,
        concerned: emotive ? mass.concerned / emotive : 0,
        neutral: total ? neutral / total : 0,
      };
    })
    .filter((m) => m.total > 0)
    .sort((a, b) => rank(a.label) - rank(b.label))
    .map(({ total: _t, ...m }) => m);
}

/** The speaker label speaking at `ms` (the line covering it, else null). */
export function speakerAt<T extends Timed>(lines: readonly T[], labelOf: (l: T) => string, ms: number): string | null {
  for (const l of lines) if (l.startMs <= ms && ms <= l.endMs) return labelOf(l);
  return null;
}
