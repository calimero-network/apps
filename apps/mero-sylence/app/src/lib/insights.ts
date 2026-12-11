import type { EmotionShare, InsightsInput, PersonInsight } from "../generated/client";
import type { SpeakerStats, TalkStats } from "./stats";

/**
 * People insights, the model-free half: how the emotion model's per-sentence
 * scores become a tone and emotion shares per person, which of their
 * sentences are the key points, the profile sentence, and the optional
 * Smart notes pass (prompt and parsing). Pure and deterministic;
 * `insights.test.ts` pins each part.
 */

export type Tone = "enthusiastic" | "positive" | "neutral" | "curious" | "concerned" | "frustrated";

export const TONES: readonly Tone[] = ["enthusiastic", "positive", "neutral", "curious", "concerned", "frustrated"];

/** The 28 GoEmotions labels, by the tone they read as. */
export const TONE_GROUPS: Record<string, Tone> = {
  excitement: "enthusiastic",
  joy: "enthusiastic",
  admiration: "enthusiastic",
  optimism: "enthusiastic",
  approval: "positive",
  gratitude: "positive",
  love: "positive",
  amusement: "positive",
  caring: "positive",
  pride: "positive",
  relief: "positive",
  desire: "positive",
  curiosity: "curious",
  confusion: "curious",
  realization: "curious",
  surprise: "curious",
  nervousness: "concerned",
  fear: "concerned",
  sadness: "concerned",
  disappointment: "concerned",
  remorse: "concerned",
  embarrassment: "concerned",
  grief: "concerned",
  disapproval: "concerned",
  anger: "frustrated",
  annoyance: "frustrated",
  disgust: "frustrated",
  neutral: "neutral",
};

/**
 * The tone an emotion label reads as. Cloud AI stores tone names
 * (`concerned`), the local model GoEmotions labels (`fear`); both map here.
 * Anything else reads as neutral.
 */
export function toneOf(label: string): Tone {
  if ((TONES as readonly string[]).includes(label)) return label as Tone;
  return Object.hasOwn(TONE_GROUPS, label) ? TONE_GROUPS[label]! : "neutral";
}

/** The contract's limits (logic/src/lib.rs). */
export const LIMITS = {
  keyPoints: 8,
  keyPoint: 400,
  emotions: 8,
  emotion: 40,
  profile: 1_000,
  tone: 40,
  label: 100,
  model: 100,
  people: 50,
} as const;

/** Emotions kept per person, neutral included. */
export const TOP_EMOTIONS = 6;

/**
 * When a sentence carries an emotion: its probability reaches the label's
 * threshold. These are the per-label thresholds that give the best F1 on
 * GoEmotions, as published on the model card of
 * SamLowe/roberta-base-go_emotions (measured on the full-precision model; the
 * q8 ONNX build this app runs scores close to it). Tune them here; a label
 * not listed uses `DEFAULT_THRESHOLD`.
 */
export const EMOTION_THRESHOLDS: Readonly<Record<string, number>> = {
  admiration: 0.25,
  amusement: 0.45,
  anger: 0.15,
  annoyance: 0.1,
  approval: 0.3,
  caring: 0.4,
  confusion: 0.55,
  curiosity: 0.25,
  desire: 0.25,
  disappointment: 0.4,
  disapproval: 0.3,
  disgust: 0.2,
  embarrassment: 0.1,
  excitement: 0.35,
  fear: 0.4,
  gratitude: 0.45,
  grief: 0.05,
  joy: 0.4,
  love: 0.25,
  nervousness: 0.25,
  optimism: 0.2,
  pride: 0.1,
  realization: 0.15,
  relief: 0.05,
  remorse: 0.1,
  sadness: 0.4,
  surprise: 0.15,
  neutral: 0.25,
};

/** The threshold of a label the table does not list. */
export const DEFAULT_THRESHOLD = 0.3;

export const thresholdOf = (label: string): number => (Object.hasOwn(EMOTION_THRESHOLDS, label) ? EMOTION_THRESHOLDS[label]! : DEFAULT_THRESHOLD);

/** Below this share of sentences carrying any emotion, a person's tone reads as neutral. */
const TONE_FLOOR = 0.15;

/** The fewest words a sentence needs to be scored: shorter ones carry little the model can read. */
export const MIN_SENTENCE_WORDS = 4;

/** One scored sentence: the emotion model's probabilities for it. */
export interface ScoredSentence {
  /** Emotion label → probability, as the model gave them. */
  scores: Record<string, number>;
}

export interface EmotionSummary {
  tone: Tone;
  /**
   * Largest first, thousandths, summing to at most 1000. `neutral` is the
   * mean neutral probability; the other labels share the rest by how many
   * sentences carried them (`emotionProfile` reads it back).
   */
  emotions: EmotionShare[];
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/**
 * The sentences of a line worth scoring for emotion: at least
 * `MIN_SENTENCE_WORDS` words, and not filler ("Yeah, okay, right.").
 */
export function emotionSentences(text: string): string[] {
  return sentencesOf(text).filter((s) => wordCount(s) >= MIN_SENTENCE_WORDS && !NOTHING.test(s));
}

/**
 * One person's scored sentences → their tone and emotion shares.
 *
 * - Expressiveness is 1 − the mean neutral probability; it is stored as the
 *   `neutral` share (the mean neutral probability, in thousandths).
 * - The mix is non-neutral only: a sentence counts for each label whose
 *   probability reaches that label's threshold (`EMOTION_THRESHOLDS`), and the
 *   labels share the rest of the 1000 by those counts. When no sentence
 *   reaches a threshold, the summed probabilities stand in for the counts.
 * - The tone is the tone group with the most counted sentences, once at least
 *   `TONE_FLOOR` of the sentences carry an emotion.
 */
export function aggregateEmotions(sentences: readonly ScoredSentence[]): EmotionSummary {
  const scored = sentences.filter((s) => Object.keys(s.scores).length > 0);
  if (!scored.length) return { tone: "neutral", emotions: [] };

  let neutral = 0;
  let carrying = 0;
  const hits = new Map<string, number>();
  const soft = new Map<string, number>();
  for (const { scores } of scored) {
    let carries = false;
    for (const [label, p] of Object.entries(scores)) {
      if (!Number.isFinite(p) || p <= 0) continue;
      if (label === "neutral") {
        neutral += p;
        continue;
      }
      soft.set(label, (soft.get(label) ?? 0) + p);
      if (p >= thresholdOf(label)) {
        hits.set(label, (hits.get(label) ?? 0) + 1);
        carries = true;
      }
    }
    if (carries) carrying += 1;
  }
  const neutralShare = Math.floor(Math.min(1, neutral / scored.length) * 1000);
  const rest = 1000 - neutralShare;
  // The kept labels share all of the rest, so reading the list back gives the same expressiveness.
  const kept = [...(hits.size ? hits : soft)]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, neutralShare > 0 ? TOP_EMOTIONS - 1 : TOP_EMOTIONS);
  const counted = kept.reduce((a, [, n]) => a + n, 0);

  const emotions: EmotionShare[] = kept
    .map(([label, n]) => ({ label: cut(label, LIMITS.emotion), share: Math.floor((n / counted) * rest) }))
    .filter((e) => e.share > 0);
  if (neutralShare > 0) emotions.push({ label: "neutral", share: neutralShare });
  emotions.sort((a, b) => b.share - a.share || a.label.localeCompare(b.label));

  let tone: Tone = "neutral";
  if (hits.size && carrying / scored.length >= TONE_FLOOR) {
    const groups = new Map<Tone, number>();
    for (const [label, n] of hits) {
      const g = toneOf(label);
      if (g !== "neutral") groups.set(g, (groups.get(g) ?? 0) + n);
    }
    const top = [...groups].sort((a, b) => b[1] - a[1] || TONES.indexOf(a[0]) - TONES.indexOf(b[0]))[0];
    if (top) tone = top[0];
  }
  return { tone, emotions };
}

// ── Reading emotions back ───────────────────────────────────────────────────

export type Expressiveness = "low" | "medium" | "high";

/** Expressiveness below `LOW_EXPRESSIVENESS` reads as low, from `HIGH_EXPRESSIVENESS` as high. */
export const LOW_EXPRESSIVENESS = 0.2;
export const HIGH_EXPRESSIVENESS = 0.4;

export const expressivenessLevel = (x: number): Expressiveness => (x < LOW_EXPRESSIVENESS ? "low" : x < HIGH_EXPRESSIVENESS ? "medium" : "high");

export interface EmotionProfile {
  /** 1 − the neutral share of all listed emotions, 0–1; null with no emotions. */
  expressiveness: number | null;
  /** The non-neutral emotions, renormalised to sum to 1, largest first. */
  mix: { label: string; share: number }[];
  /** Each non-neutral tone's share of all the person's speech, 0–1 (the mix scaled by expressiveness). */
  tones: Partial<Record<Tone, number>>;
}

/**
 * A stored emotion list read back as expressiveness and a non-neutral mix.
 * The same for both engines: on-device lists hold GoEmotions labels, Cloud
 * AI's hold tone names (`toneOf` maps both), and either may list `neutral`.
 */
export function emotionProfile(emotions: readonly EmotionShare[]): EmotionProfile {
  let neutral = 0;
  let emotive = 0;
  const kept: { label: string; share: number }[] = [];
  for (const e of emotions) {
    const share = Number.isFinite(e.share) ? Math.max(0, e.share) : 0;
    if (!share) continue;
    if (toneOf(e.label) === "neutral") neutral += share;
    else {
      emotive += share;
      kept.push({ label: e.label, share });
    }
  }
  const total = neutral + emotive;
  const tones: Partial<Record<Tone, number>> = {};
  for (const k of kept) {
    const t = toneOf(k.label);
    tones[t] = (tones[t] ?? 0) + k.share / total;
  }
  return {
    expressiveness: total ? emotive / total : null,
    mix: kept.map((k) => ({ label: k.label, share: k.share / emotive })).sort((a, b) => b.share - a.share || a.label.localeCompare(b.label)),
    tones,
  };
}

/** Lines a person needs before they are compared with the others. */
export const MIN_LINES_TO_COMPARE = 5;
/** A tone stands out when the person's share of speech in it is at least this much above the others' mean… */
const STAND_OUT_GAP = 0.05;
/** …and at least this many times it. */
const STAND_OUT_RATIO = 1.5;

/**
 * For each person, the tone where they stand out most against the meeting:
 * their share of speech in that tone against the mean of the other people
 * compared. Only people with `MIN_LINES_TO_COMPARE` lines and some emotions
 * are compared, and only when there are at least two. Person label → tone.
 */
export function standsOut(people: readonly { label: string; emotions: readonly EmotionShare[]; lines: number }[]): Map<string, Tone> {
  const out = new Map<string, Tone>();
  const compared = people
    .filter((p) => p.lines >= MIN_LINES_TO_COMPARE && p.emotions.length > 0)
    .map((p) => ({ label: p.label, tones: emotionProfile(p.emotions).tones }));
  if (compared.length < 2) return out;
  for (const me of compared) {
    const others = compared.filter((p) => p !== me);
    let best: { tone: Tone; gap: number } | null = null;
    for (const tone of TONES) {
      if (tone === "neutral") continue;
      const mine = me.tones[tone] ?? 0;
      const mean = others.reduce((n, p) => n + (p.tones[tone] ?? 0), 0) / others.length;
      const gap = mine - mean;
      if (gap < STAND_OUT_GAP || mine < mean * STAND_OUT_RATIO) continue;
      if (!best || gap > best.gap) best = { tone, gap };
    }
    if (best) out.set(me.label, best.tone);
  }
  return out;
}

// ── Key points ──────────────────────────────────────────────────────────────

export interface TextLine {
  label: string;
  startMs: number;
  text: string;
}

export interface KeyPoint {
  text: string;
  startMs: number;
}

const STOP = new Set(
  (
    "a an the and or but if then so of to in on at for from by with about as is are was were be been being am i you he she it we they me him her us them my your our their this that these those there here " +
    "do does did done have has had will would can could should shall may might must not no yes just really very like um uh oh okay ok yeah right well also too all any some more most what which who when where why how " +
    "get got go going gonna wanna kind sort thing things lot bit maybe actually basically literally stuff know think mean say said see"
  ).split(" "),
);

const FILLER = /^(?:(?:um+|uh+|so|yeah|yes|okay|ok|right|well|like|oh|hmm+|mhm|sure|cool|great|thanks?|thank you|bye|hi|hello)[\s,.!?]*)+$/i;
const DECISION = /\b(we'll|we will|let's|let us|decided|decide|agree[ds]?|need to|needs to|plan(?:ned|ning)?|going to|will be|should|must|deadline|launch|ship|next step|action)\b/i;
const NUMBER_OR_DATE =
  /\b(\d[\d,.:%]*|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|tonight|week|month|quarter|q[1-4]|january|february|march|april|may|june|july|august|september|october|november|december)\b/i;

function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).filter((w) => w.length > 2 && !STOP.has(w));
}

/** A transcript line cut into sentences. */
export function sentencesOf(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}"'])/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both += 1;
  return both / (a.size + b.size - both);
}

/** Document frequency over the meeting's lines: computed once, shared by every person. */
export interface Background {
  df: Map<string, number>;
  n: number;
}

export function backgroundOf(all: readonly TextLine[]): Background {
  const df = new Map<string, number>();
  for (const l of all) for (const w of new Set(tokens(l.text))) df.set(w, (df.get(w) ?? 0) + 1);
  return { df, n: Math.max(1, all.length) };
}

/**
 * Up to `max` key points for one speaker, from their lines (`mine`), with the
 * whole meeting (`all`) as the background the words are weighed against. In
 * the order they were said.
 */
export function keyPoints(
  mine: readonly TextLine[],
  all: readonly TextLine[] = mine,
  max = 5,
  background: Background = backgroundOf(all),
): KeyPoint[] {
  const { df, n } = background;

  const candidates: { text: string; startMs: number; score: number; words: Set<string>; order: number }[] = [];
  let order = 0;
  for (const line of mine) {
    for (const raw of sentencesOf(line.text)) {
      const text = raw.trim();
      const wordCount = text.split(/\s+/).length;
      if (wordCount < 5 || FILLER.test(text)) continue;
      const ws = tokens(text);
      if (ws.length < 2) continue;
      const salience = ws.reduce((s, w) => s + Math.log(1 + n / (df.get(w) ?? 1)), 0) / Math.sqrt(ws.length);
      const length = Math.min(1, wordCount / 14) - Math.max(0, (wordCount - 45) / 45);
      let score = salience + length * 1.5;
      if (DECISION.test(text)) score += 1.6;
      if (NUMBER_OR_DATE.test(text)) score += 0.8;
      if (/\?\s*$/.test(text)) score += 0.5;
      candidates.push({ text: cut(text, LIMITS.keyPoint), startMs: line.startMs, score, words: new Set(ws), order: order++ });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.order - b.order);
  const kept: typeof candidates = [];
  for (const c of candidates) {
    if (kept.length >= max) break;
    if (kept.some((k) => jaccard(k.words, c.words) >= 0.5)) continue;
    kept.push(c);
  }
  return kept.sort((a, b) => a.order - b.order).map(({ text, startMs }) => ({ text, startMs }));
}

// ── Profile ─────────────────────────────────────────────────────────────────

const TONE_WORDS: Record<Tone, string> = {
  enthusiastic: "Enthusiastic",
  positive: "Positive",
  neutral: "Even-toned",
  curious: "Curious",
  concerned: "Concerned",
  frustrated: "Frustrated",
};

/** A profile says "mostly <emotion>" when that emotion is at least this share of the non-neutral mix. */
const MOSTLY = 0.35;

const pct = (share: number) => (share > 0 && share < 0.005 ? "under 1%" : `${Math.round(share * 100)}%`);

/**
 * One or two plain sentences on how a person came across. `rank` is their
 * place by talk time (0 = the most), `people` how many spoke.
 */
export function profileFor(
  stats: Pick<SpeakerStats, "share" | "questions" | "turns" | "longestTurnMs" | "wpm">,
  tone: Tone,
  emotions: readonly EmotionShare[],
  keyPointCount: number,
  rank = 0,
  people = 1,
): string {
  const role =
    people <= 1
      ? `did all the talking`
      : rank === 0
        ? `talked the most (${pct(stats.share)} of the meeting)`
        : rank === people - 1 && stats.share < 0.15
          ? `spoke least (${pct(stats.share)} of the meeting)`
          : `spoke ${pct(stats.share)} of the meeting`;
  const first = `${TONE_WORDS[tone]} and ${role}`;
  const details: string[] = [];
  if (stats.questions > 0) details.push(`asked ${stats.questions} question${stats.questions === 1 ? "" : "s"}`);
  if (stats.longestTurnMs >= 60_000) details.push(`held the floor for up to ${Math.round(stats.longestTurnMs / 60_000)} min at a time`);
  if (stats.wpm >= 170) details.push("spoke fast");
  const top = emotionProfile(emotions).mix[0];
  if (top && top.share >= MOSTLY) details.push(`mostly ${top.label}`);
  let text = details.length ? `${first}; ${details.join(", ")}.` : `${first}.`;
  if (keyPointCount === 0 && stats.turns <= 2) text += " Said little of substance.";
  return cut(text, LIMITS.profile);
}

// ── The whole record ────────────────────────────────────────────────────────

export interface AnalyzedLine extends TextLine {
  words: number;
  /** The emotion model's scores for each of the line's `emotionSentences`; empty when none was classified. */
  sentences: ScoredSentence[];
}

export interface PersonDraft extends PersonInsight {
  /** Key points with where they were said, for the page. */
  points: KeyPoint[];
}

/** Every person's insights, ordered as `stats` orders them. */
export function buildPeople(lines: readonly AnalyzedLine[], stats: TalkStats): PersonDraft[] {
  const people = stats.speakers.slice(0, LIMITS.people);
  const background = backgroundOf(lines);
  const byLabel = new Map<string, AnalyzedLine[]>();
  for (const l of lines) {
    const list = byLabel.get(l.label);
    if (list) list.push(l);
    else byLabel.set(l.label, [l]);
  }
  return people.map((st, rank) => {
    const mine = byLabel.get(st.label) ?? [];
    const { tone, emotions } = aggregateEmotions(mine.flatMap((l) => l.sentences));
    const points = keyPoints(mine, lines, 5, background);
    return {
      label: cut(st.label, LIMITS.label),
      tone,
      profile: profileFor(st, tone, emotions, points.length, rank, people.length),
      emotions: emotions.slice(0, LIMITS.emotions),
      keyPoints: points.map((p) => p.text).slice(0, LIMITS.keyPoints),
      points,
    };
  });
}

/** The contract's `InsightsInput` from drafts (drops the page-only fields, applies the caps). */
export function toInput(people: readonly PersonDraft[], model: string): InsightsInput {
  return {
    model: cut(model, LIMITS.model),
    people: people.slice(0, LIMITS.people).map((p) => ({
      label: cut(p.label, LIMITS.label),
      tone: cut(p.tone, LIMITS.tone),
      profile: cut(p.profile.trim(), LIMITS.profile),
      emotions: p.emotions.slice(0, LIMITS.emotions).map((e) => ({ label: cut(e.label, LIMITS.emotion), share: Math.max(0, Math.min(1000, Math.round(e.share))) })),
      keyPoints: p.keyPoints
        .map((k) => cut(k.trim(), LIMITS.keyPoint))
        .filter(Boolean)
        .slice(0, LIMITS.keyPoints),
    })),
  };
}

/** `buildPeople` then `toInput`, in one. */
export function buildInsights(lines: readonly AnalyzedLine[], stats: TalkStats, model: string): InsightsInput {
  return toInput(buildPeople(lines, stats), model);
}

// ── Smart notes pass ────────────────────────────────────────────────────────

/** Characters of one person's lines a prompt carries. */
export const PERSON_CHARS = 5_000;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * The writing rules the Smart notes model (Qwen2.5 0.5B/1.5B on WebGPU) is
 * given for one person: the format, what a good profile and a good key point
 * are, and what to ignore. Short and concrete on purpose, with the worked
 * example below (`PERSON_EXAMPLE_*`): a small model copies a shown answer far
 * better than it follows a long rubric. Tune the profiles and key points here;
 * `parseLlm` reads this format.
 */
export const PERSON_INSIGHTS_SKILL = [
  "You write notes about one person in a meeting, from the lines they said.",
  "Reply in exactly this format and nothing else:",
  "PROFILE:",
  "<one sentence: their role in this meeting, from what they said>",
  "POINTS:",
  "- <one specific thing they raised>",
  "",
  "Rules:",
  "- Write 2 to 5 points. Each is one short sentence that starts with a verb or a noun.",
  "- A point is a position, a commitment, a concern or a question they raised. Keep their specifics: what, numbers, dates, names.",
  '- Never write generic traits like "is engaged", "communicates well" or "was positive".',
  "- The profile says what they did in this meeting (led, decided, asked, reported, objected), based on their lines.",
  "- The lines come from speech recognition: ignore filler (um, yeah, okay) and words that make no sense.",
  "- If they said nothing of substance, write one profile sentence saying so and no points.",
  "- Never invent facts, names, numbers or dates. Write in the language of the lines.",
].join("\n");

const PERSON_EXAMPLE_USER = [
  "Person: Eve",
  "Tone (from an emotion model): positive",
  "Share of talk time: 40%",
  "",
  "What they said:",
  "- The new pricing page design is done, we just need the copy.",
  "- I'll send the copy on Wednesday morning.",
  "- Uh yeah the the fine apple.",
  "- I'm worried 12 dollars a month is too low for teams.",
  "- Can we test the yearly plan with ten customers first?",
].join("\n");
const PERSON_EXAMPLE_ANSWER = [
  "PROFILE:",
  "Eve reported on the pricing page design, took on the copy and questioned the price.",
  "POINTS:",
  "- Pricing page design is done; only the copy is missing.",
  "- Will send the copy on Wednesday morning.",
  "- Worried 12 dollars a month is too low for teams.",
  "- Asked to test the yearly plan with ten customers first.",
].join("\n");

/** Generic traits, not points: "Is very engaged", "Communicates clearly", "Was positive throughout". */
const GENERIC =
  /\b(?:is|was|seems|seemed|appears|appeared|came across as|remained|stayed)\s+(?:very\s+|quite\s+|highly\s+)?(?:engaged|active|helpful|friendly|positive|enthusiastic|professional|knowledgeable|curious|collaborative|attentive|polite|supportive|involved)\b|\bcommunicat(?:es|ed|ing)\s+(?:well|clearly|effectively)\b|\b(?:actively\s+)?participated\b|\bcontributed to the (?:discussion|meeting|conversation)\b|\bshared (?:their|his|her) (?:thoughts|views|opinions|ideas)\b/i;

/** Speech that carries nothing: "Yeah.", "Okay, okay." */
const NOTHING = /^(?:(?:um+|uh+|erm|hmm+|mhm|ah|oh|so|yeah|yep|yes|no|okay|ok|right|well|like|sure|cool|great|alright|thanks?|thank you|bye|hi|hello|hey)[\s,.!?]*)+$/i;

/** How much a line says: longer, with commitments, numbers, dates or a question, says more. */
function informative(text: string): number {
  const words = text.split(/\s+/).length;
  let score = Math.min(words, 40) / 20;
  if (DECISION.test(text)) score += 2;
  if (NUMBER_OR_DATE.test(text)) score += 1;
  if (/\?\s*$/.test(text)) score += 0.5;
  return score;
}

/**
 * A person's lines for the prompt, at most `budget` characters: filler and
 * stutter out; when they do not all fit, the most informative lines from the
 * whole meeting, in the order they were said (not just the first ones).
 */
export function personLines(lines: readonly TextLine[], budget = PERSON_CHARS): string[] {
  const rows = lines
    .map((l) =>
      l.text
        .replace(/\s+/g, " ")
        .trim()
        .replace(/\b([\p{L}']+)(?:\s+\1\b)+/giu, "$1")
        // A line that imitates the answer format must not steer the answer.
        .replace(/\b(PROFILE|POINTS)\s*:/gi, "$1 -"),
    )
    .filter((t) => t && !NOTHING.test(t))
    .map((t) => `- ${t.slice(0, 600)}`);
  const total = rows.reduce((n, r) => n + r.length + 1, 0);
  if (total <= budget) return rows;
  const ranked = rows.map((row, i) => ({ row, i, score: informative(row) })).sort((a, b) => b.score - a.score || a.i - b.i);
  const keep = new Set<number>();
  let used = 0;
  for (const r of ranked) {
    if (used + r.row.length + 1 > budget) continue;
    keep.add(r.i);
    used += r.row.length + 1;
  }
  return rows.filter((_, i) => keep.has(i));
}

/** How a speaker label reads to the model: the recorder and the mixed "others" channel said in words. */
function personName(name: string): string {
  if (/^(you|me)$/i.test(name.trim())) return `${name} (the person who recorded the call)`;
  if (/^others?$/i.test(name.trim())) return `${name} (several other participants mixed together; describe them as a group)`;
  return name;
}

/** The prompt for one person; `hint` is what the emotion model and stats found. */
export function llmPrompt(name: string, lines: readonly TextLine[], hint: { tone: Tone; share: number }): ChatMessage[] {
  const body = personLines(lines).join("\n");
  return [
    { role: "system", content: PERSON_INSIGHTS_SKILL },
    { role: "user", content: PERSON_EXAMPLE_USER },
    { role: "assistant", content: PERSON_EXAMPLE_ANSWER },
    {
      role: "user",
      content: `Person: ${personName(name)}\nTone (from an emotion model): ${hint.tone}\nShare of talk time: ${pct(hint.share)}\n\nWhat they said:\n${body}`,
    },
  ];
}

/** Words that frame a point ("Asked to…", "Worried that…") rather than repeat what was said. */
const FRAMING = new Set(
  "asked asks raised raises reported reports said says suggested suggests proposed proposes worried worries concerned committed commits agreed agrees noted notes mentioned mentions explained explains offered offers promised promises pointed points questioned questions argued argues flagged flags confirmed confirms shared shares described describes wants wanted will would only missing".split(
    " ",
  ),
);

/** Content words by their first five letters, framing words left out. */
function stemsOf(text: string): string[] {
  return tokens(text)
    .filter((w) => !FRAMING.has(w))
    .map((w) => w.slice(0, 5));
}

/**
 * The model's answer read back; `null` when it is not in the format. Tolerates
 * a code fence, bold, and prose before or after the answer. Given `source`
 * (the person's own lines), a key point is kept only when most of its words
 * are words they said: the model may rephrase, not invent (nor copy the
 * worked example). Generic traits ("is engaged") are dropped.
 */
export function parseLlm(text: string, source?: readonly TextLine[]): { profile: string; keyPoints: string[] } | null {
  const said = source ? new Set(source.flatMap((l) => stemsOf(l.text))) : null;
  const grounded = (point: string) => {
    if (!said) return true;
    const ws = stemsOf(point);
    if (ws.length === 0) return false;
    return ws.filter((w) => said.has(w)).length / ws.length >= 0.6;
  };
  const cleaned = text
    .replace(/\r/g, "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^\s*```[a-z]*\s*$/gim, "")
    .replace(/\*\*/g, "");
  const m = /PROFILE\s*:\s*([\s\S]*?)\s*(?:KEY\s+)?POINTS\s*:\s*([\s\S]*)$/i.exec(cleaned.trim());
  if (!m) return null;
  const profile = (sentencesOf(m[1]!.replace(/\s+/g, " ").trim()).slice(0, 2).join(" ") || m[1]!).replace(/\s+/g, " ").trim();
  if (!profile) return null;
  const lines = m[2]!.split("\n").map((l) => l.trim());
  const bulleted = lines.some((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l));
  const points: string[] = [];
  let started = false;
  for (const line of lines) {
    if (!line) continue;
    const isBullet = /^(?:[-*•]|\d+[.)])\s*/.test(line);
    // Prose after the list ("I hope this helps!") ends it.
    if (bulleted && !isBullet) {
      if (started) break;
      continue;
    }
    started = true;
    points.push(line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim());
  }
  const seen = new Set<string>();
  const keyPoints = points
    .filter((l) => {
      const k = l.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "");
      if (l.length < 3 || /^none\.?$/i.test(l) || GENERIC.test(l) || seen.has(k) || !grounded(l)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, LIMITS.keyPoints)
    .map((l) => cut(l, LIMITS.keyPoint));
  return { profile: cut(profile, LIMITS.profile), keyPoints };
}

/** Does this action item belong to the person? Its assignee names them (any case). */
export function assignedTo(assignee: string, ...names: string[]): boolean {
  const a = assignee.trim().toLowerCase();
  if (!a) return false;
  return names.some((n) => {
    const x = n.trim().toLowerCase();
    return !!x && (a === x || a.split(/[\s,&/]+|\band\b/).includes(x) || x.split(/\s+/)[0] === a);
  });
}
