/**
 * The lens of an "Interview analysis" folder: every call in it read against
 * the folder's brief (the role, what it needs, what to look for, questions and
 * weighted criteria), then compared. Nothing is transcribed again: it reads
 * the saved transcript and speaker labels.
 *
 * Per call, for the candidate (one speaker label; `guessCandidate` when nobody
 * picked one):
 * - Attitude, with no language model (`attitudeOf`): the emotion model's
 *   per-line scores (go_emotions, the one Analyze uses) grouped into
 *   positive, neutral, nervous and negative shares, plus talk stats (talk
 *   share, answer length, fillers). Deterministic.
 * - Knowledge, with Qwen2.5-1.5B on this laptop (WebGPU) in small steps:
 *   (1) find the question→answer pairs (`pairsPrompt`, or `pairQuestions`
 *   from the turns when the answer does not read), (2) grade each answer
 *   against the brief, 0–5 with a quoted line and a reason (`gradePrompt`).
 *   With Cloud AI the contract grades the whole call in one request
 *   (`reviewWithAi`, logic/src/lens.rs); attitude is still this page's.
 * The contract stores each review and works out `knowledge` and `overall`
 * (a weighted sum: attitude, knowledge, the brief's weighted criteria). A
 * review whose `lensKey` (brief, candidate, transcript) still matches is not
 * read again, so adding a call reads only that one.
 *
 * Over all reviews: the contract ranks by score; the model only writes why the
 * best fit fits and each candidate's main risk (`rankPrompt`, `parseRank`);
 * without an answer the top score stands with a plain reason.
 *
 * Model answers are read by `objectIn`, which survives prose, code fences,
 * `<think>`, trailing commas, single quotes and an answer cut off mid-object.
 */
import type { Brief, FolderMeeting, MeetingView, Review, ReviewInput, SegmentView } from "../generated/client";
import type { ChatMessage } from "../../../extension/src/lib/notes";
import type { Workspace } from "../useWorkspace";
import { formatClock, speakerKey } from "./transcript";
import { aiFailureOf, explainAiFailure, explainError } from "./analyzeWith";
import type { AiFailure } from "../../../extension/src/lib/cloudAi";

/** The limits the contract holds a brief to (logic/src/lib.rs). */
export const BRIEF_LIMITS = {
  role: 120,
  text: 2_000,
  questions: 12,
  question: 300,
  criteria: 8,
  criterion: 120,
  weight: 5,
} as const;

export const MAX_ANSWERS = 12;
export const MAX_QUOTES = 3;
const MAX_NOTE = 600;
const MAX_QUOTE = 300;

/** Transcript characters one local request carries: the small writer's window holds about this much with the brief. */
export const LOCAL_TEXT_CHARS = 6_000;
/** Tokens a local answer may take: one review in JSON. */
export const LOCAL_ANSWER_TOKENS = 900;

export const EMPTY_BRIEF: Brief = { role: "", needs: "", lookFor: "", questions: [], criteria: [] };

/** Whether a brief says enough to judge against. */
export function briefReady(b: Brief): boolean {
  return Boolean(b.role.trim() && (b.needs.trim() || b.lookFor.trim() || b.questions.length || b.criteria.length));
}

// ── keys ─────────────────────────────────────────────────────────────────────

/** FNV-1a, 64 bits, as 16 hex digits: a stable cache key, not a secret. */
export function hash64(text: string): string {
  let h = 0xcbf29ce484222325n;
  const bytes = new TextEncoder().encode(text);
  for (const b of bytes) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

/** The brief in a fixed form: the same brief always hashes the same. */
export function canonicalBrief(b: Brief): string {
  return JSON.stringify([
    b.role.trim(),
    b.needs.trim(),
    b.lookFor.trim(),
    b.questions.map((q) => q.trim()),
    b.criteria.map((c) => [c.name.trim(), c.weight]),
  ]);
}

/**
 * A call's review key: the brief, who the candidate is and the transcript's
 * shape (lines, words, its last line, redone or not). A review whose key
 * matches is current; anything else changed makes it stale.
 */
export function lensKey(brief: Brief, candidate: string, meeting: Pick<MeetingView, "id" | "segments" | "words" | "nextSeq" | "revised">): string {
  return `v1-${hash64(JSON.stringify([canonicalBrief(brief), candidate, meeting.id, meeting.segments, meeting.words, meeting.nextSeq, meeting.revised]))}`;
}

/** The comparison's key: the brief and every review it compared. */
export function reportKey(brief: Brief, reviews: readonly Pick<Review, "meetingId" | "key">[]): string {
  const keys = reviews.map((r) => `${r.meetingId}:${r.key}`).sort();
  return `v1-${hash64(JSON.stringify([canonicalBrief(brief), keys]))}`;
}

// ── who the candidate is ─────────────────────────────────────────────────────

export interface CandidateGuess {
  /** The speaker label, or null when the call has nobody but the recorder. */
  label: string | null;
  /** More than one person could be the candidate: the page asks to pick. */
  ambiguous: boolean;
  /** Every speaker label with their words, most first. */
  speakers: { label: string; words: number }[];
}

/**
 * Who the candidate of a call probably is: the speaker who talks most and is
 * not the recorder (`you`) and not a member of the workspace (by name).
 * Ambiguous when the runner-up talks nearly as much, when every speaker is a
 * member, or when the only voice left is `others` (several people mixed).
 */
export function guessCandidate(
  segments: readonly Pick<SegmentView, "speaker" | "name" | "text">[],
  memberNames: readonly string[],
  aliases: ReadonlyMap<string, string> = new Map(),
): CandidateGuess {
  const words = new Map<string, number>();
  for (const s of segments) {
    const label = speakerKey(s.speaker, s.name);
    words.set(label, (words.get(label) ?? 0) + s.text.split(/\s+/).filter(Boolean).length);
  }
  const speakers = [...words].map(([label, w]) => ({ label, words: w })).sort((a, b) => b.words - a.words || a.label.localeCompare(b.label));
  const members = new Set(memberNames.map((n) => n.trim().toLowerCase()).filter(Boolean));
  const isMember = (label: string) => members.has((aliases.get(label) ?? label).toLowerCase()) || members.has(label.toLowerCase());
  const outside = speakers.filter((s) => s.label !== "you" && !isMember(s.label));
  const pool = outside.length ? outside : speakers.filter((s) => s.label !== "you");
  const top = pool[0];
  if (!top) return { label: null, ambiguous: false, speakers };
  const next = pool[1];
  const close = next !== undefined && next.words >= top.words * 0.75;
  return { label: top.label, ambiguous: close || !outside.length || top.label === "others", speakers };
}

// ── attitude, without a language model ───────────────────────────────────────

/** How go_emotions' 28 labels count for attitude. Anything unlisted is neutral. */
export const ATTITUDE_GROUPS: Record<string, "positive" | "nervous" | "negative"> = {
  admiration: "positive",
  amusement: "positive",
  approval: "positive",
  caring: "positive",
  curiosity: "positive",
  desire: "positive",
  excitement: "positive",
  gratitude: "positive",
  joy: "positive",
  love: "positive",
  optimism: "positive",
  pride: "positive",
  relief: "positive",
  realization: "positive",
  nervousness: "nervous",
  fear: "nervous",
  embarrassment: "nervous",
  confusion: "nervous",
  anger: "negative",
  annoyance: "negative",
  disgust: "negative",
  disapproval: "negative",
  disappointment: "negative",
  sadness: "negative",
  remorse: "negative",
  grief: "negative",
};

const FILLERS = /\b(?:um+|uh+|erm+|hmm+|you know|i mean|kind of|sort of|like)\b/gi;

export interface AttitudeSignals {
  /** Shares of the candidate's words, 0–1, by their lines' strongest emotion; null without the emotion model. */
  tone: { positive: number; neutral: number; nervous: number; negative: number } | null;
  /** The candidate's share of all words in the call, 0–1. */
  talkShare: number;
  /** Words per answer turn. */
  wordsPerTurn: number;
  /** Fillers per 100 words. */
  fillers: number;
}

/**
 * The signals attitude is read from: `scores` are the emotion model's per-line
 * label scores for `lines` (same order), or null when it did not run.
 */
export function attitudeSignals(
  segments: readonly Pick<SegmentView, "speaker" | "name" | "text">[],
  candidate: string,
  scores: readonly Record<string, number>[] | null,
): AttitudeSignals {
  let all = 0;
  let mine = 0;
  let turns = 0;
  let fillers = 0;
  let previous: string | null = null;
  const tone = { positive: 0, neutral: 0, nervous: 0, negative: 0 };
  let toned = 0;
  let k = 0;
  for (const s of segments) {
    const n = s.text.split(/\s+/).filter(Boolean).length;
    all += n;
    const label = speakerKey(s.speaker, s.name);
    if (label !== candidate) {
      previous = label;
      continue;
    }
    mine += n;
    if (previous !== candidate) turns += 1;
    previous = label;
    fillers += s.text.match(FILLERS)?.length ?? 0;
    const sc = scores?.[k++];
    if (sc) {
      let best = "neutral";
      let top = -1;
      for (const [l, v] of Object.entries(sc)) if (v > top) [best, top] = [l, v];
      tone[ATTITUDE_GROUPS[best] ?? "neutral"] += n;
      toned += n;
    }
  }
  return {
    tone: scores && toned ? { positive: tone.positive / toned, neutral: tone.neutral / toned, nervous: tone.nervous / toned, negative: tone.negative / toned } : null,
    talkShare: all ? mine / all : 0,
    wordsPerTurn: turns ? mine / turns : 0,
    fillers: mine ? (fillers / mine) * 100 : 0,
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Attitude, 0–100, and why, from the signals alone: 60 to start; positive
 * tone up to +25, nervous down to -30, negative down to -35; talking under a
 * fifth (or a third) of the call, very short answers and many fillers cost a
 * little; long, full answers add a little. The same signals give the same score.
 */
export function attitudeOf(sig: AttitudeSignals): { score: number; note: string } {
  let score = 60;
  const parts: string[] = [];
  if (sig.tone) {
    score += 25 * sig.tone.positive - 30 * sig.tone.nervous - 35 * sig.tone.negative;
    parts.push(`Tone: ${pct(sig.tone.positive)} positive, ${pct(sig.tone.neutral)} neutral, ${pct(sig.tone.nervous)} nervous, ${pct(sig.tone.negative)} negative.`);
  } else {
    parts.push("Tone not read (talk stats only).");
  }
  if (sig.talkShare < 0.2) score -= 15;
  else if (sig.talkShare < 0.33) score -= 8;
  else if (sig.talkShare > 0.85) score -= 5;
  if (sig.wordsPerTurn < 8) score -= 10;
  else if (sig.wordsPerTurn < 15) score -= 4;
  else if (sig.wordsPerTurn >= 25) score += 5;
  if (sig.fillers > 6) score -= 10;
  else if (sig.fillers > 3) score -= 5;
  parts.push(`Talks ${pct(sig.talkShare)} of the call, about ${Math.round(sig.wordsPerTurn)} words an answer, ${sig.fillers.toFixed(1)} fillers per 100 words.`);
  return { score: Math.max(0, Math.min(100, Math.round(score))), note: parts.join(" ") };
}

// ── prompts ──────────────────────────────────────────────────────────────────

/** The brief as the model reads it (`lens::brief_text`). */
export function briefText(b: Brief): string {
  const lines = [`Role: ${b.role.trim() || "-"}`];
  if (b.needs.trim()) lines.push(`What the role needs: ${b.needs.trim()}`);
  if (b.lookFor.trim()) lines.push(`What to look for: ${b.lookFor.trim()}`);
  if (b.questions.length) lines.push("Questions or topics the interview should cover:", ...b.questions.map((q) => `- ${q.trim()}`));
  if (b.criteria.length) lines.push("Criteria (weight 1 to 5):", ...b.criteria.map((c) => `- ${c.name.trim()} (weight ${c.weight})`));
  return lines.join("\n");
}

/** One transcript line as the model reads it (`lens::line`). */
export function lensLine(seq: number, startMs: number, speaker: string, text: string): string {
  return `[${seq}] ${formatClock(startMs)} ${speaker}: ${text.trim()}`;
}

type Line = Pick<SegmentView, "seq" | "startMs" | "speaker" | "name" | "text">;

/** A question put to the candidate and their answer: line numbers and words. */
export interface QaPair {
  question: string;
  /** The line the question was asked on. */
  q: number;
  /** The candidate's answer lines. */
  a: number[];
}

/**
 * Question→answer pairs from the turns alone: each run of other people's lines
 * followed by the candidate's; the question is the run's last line ending in
 * "?" (else its last line), the answer the candidate's lines up to the next
 * question. Answers under 8 words are small talk and dropped.
 */
export function pairQuestions(segments: readonly Line[], candidate: string): QaPair[] {
  const out: QaPair[] = [];
  let asked: Line | null = null;
  let lastOther: Line | null = null;
  let current: QaPair | null = null;
  let words = 0;
  const close = () => {
    if (current && words >= 8) out.push(current);
    current = null;
    words = 0;
  };
  for (const s of segments) {
    if (!s.text.trim()) continue;
    if (speakerKey(s.speaker, s.name) === candidate) {
      const from = asked ?? lastOther;
      if (!current && from) current = { question: from.text.trim().slice(0, 300), q: from.seq, a: [] };
      if (current) {
        current.a.push(s.seq);
        words += s.text.split(/\s+/).filter(Boolean).length;
      }
      asked = null;
      lastOther = null;
    } else {
      if (current) close();
      lastOther = s;
      if (s.text.trim().endsWith("?")) asked = s;
    }
  }
  close();
  return out;
}

/** At most `max` pairs, the longest answers, back in call order. */
export function pickPairs(pairs: readonly QaPair[], max = MAX_ANSWERS): QaPair[] {
  if (pairs.length <= max) return [...pairs];
  return [...pairs]
    .sort((x, y) => y.a.length - x.a.length || x.q - y.q)
    .slice(0, max)
    .sort((x, y) => x.q - y.q);
}

/**
 * The lines to show the model, within `budget` characters: all of them when
 * they fit, else sampled evenly across the call, each cut to 300 characters.
 */
export function fitLensLines(segments: readonly Line[], shownName: (label: string) => string, budget = LOCAL_TEXT_CHARS): string[] {
  let lines = segments.filter((s) => s.text.trim()).map((s) => lensLine(s.seq, s.startMs, shownName(speakerKey(s.speaker, s.name)), s.text));
  const size = (xs: string[]) => xs.reduce((n, x) => n + x.length + 1, 0);
  if (size(lines) <= budget) return lines;
  lines = lines.map((l) => (l.length > 300 ? `${l.slice(0, 299)}…` : l));
  while (lines.length > 1 && size(lines) > budget) {
    const room = Math.max(1, Math.floor((budget / size(lines)) * lines.length));
    const step = lines.length / room;
    const picked: string[] = [];
    for (let i = 0; i < room; i++) picked.push(lines[Math.floor(i * step)]!);
    lines = picked.length < lines.length ? picked : lines.slice(0, -1);
  }
  return lines;
}

/** Step 1: find the questions put to the candidate in one chunk of the call. */
export function pairsPrompt(candidateName: string, chunk: string): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You read part of an interview transcript. Each line is `[N] m:ss Speaker: text`; N is the line number.",
        `The candidate is ${candidateName}; everyone else is an interviewer.`,
        "List every real question an interviewer asked that the candidate then answered. Skip small talk and logistics.",
        'Reply with one JSON object and nothing else: {"pairs": [{"question": "the question in a few words", "q": N of the question line, "a": [N of each candidate answer line]}]}',
      ].join("\n"),
    },
    { role: "user", content: chunk },
  ];
}

/** Reads step 1's answer: pairs whose lines exist, the question by someone else and the answer by the candidate. */
export function parsePairs(answer: string, lines: readonly Line[], candidate: string): QaPair[] | null {
  const o = objectIn(answer);
  const list = o && Array.isArray(o.pairs) ? o.pairs : null;
  if (!list) return null;
  const by = new Map(lines.map((l) => [l.seq, l]));
  const out: QaPair[] = [];
  for (const p of list) {
    if (!isObj(p)) continue;
    const q = lineOf(p.q ?? p.question_line ?? p.line);
    const qLine = q === null ? undefined : by.get(q);
    if (!qLine || speakerKey(qLine.speaker, qLine.name) === candidate) continue;
    const a = (Array.isArray(p.a) ? p.a : [p.a]).map((x) => lineOf(x)).filter((n): n is number => {
      const l = n === null ? undefined : by.get(n);
      return !!l && speakerKey(l.speaker, l.name) === candidate;
    });
    if (!a.length) continue;
    out.push({ question: cut(field(p, ["question", "topic"]) || qLine.text, 300), q: qLine.seq, a: [...new Set(a)].sort((x, y) => x - y) });
  }
  return out;
}

/** Step 2: grade one answer against the brief, 0–5, with a quoted line and why. */
export function gradePrompt(brief: Brief, candidateName: string, pair: QaPair, lines: readonly Line[], shownName: (label: string) => string): ChatMessage[] {
  const by = new Map(lines.map((l) => [l.seq, l]));
  const show = (n: number) => {
    const l = by.get(n);
    return l ? lensLine(l.seq, l.startMs, shownName(speakerKey(l.speaker, l.name)), l.text.length > 600 ? `${l.text.slice(0, 599)}…` : l.text) : "";
  };
  const criteria = brief.criteria.length ? brief.criteria.map((c) => c.name).join(", ") : "none";
  return [
    {
      role: "system",
      content: [
        "You grade one interview answer for a hiring team, against the brief below. Be fair and strict: grade correctness, depth and specifics.",
        "Score 0 (wrong or no real answer) to 5 (correct, deep, specific). Quote the candidate's own words from one answer line, with its line number N. Never invent quotes.",
        `For each criterion the answer shows evidence of (${criteria}), give a 0–5 score; leave out the others.`,
        `\nThe brief:\n${briefText(brief)}`,
        '\nReply with one JSON object and nothing else: {"score": 0-5, "line": N, "evidence": "the quote", "reason": "one sentence", "criteria": {"criterion name": 0-5}}',
      ].join("\n"),
    },
    { role: "user", content: `The candidate is ${candidateName}.\n\nQuestion:\n${show(pair.q)}\n\nAnswer:\n${pair.a.map(show).filter(Boolean).join("\n")}` },
  ];
}

export interface Grade {
  score: number;
  note: string;
  quote: { seq: number; startMs: number; text: string } | null;
  /** How sure the grade is, 0–100 (`confidence`): its quote held up, was dropped, or none was given. */
  confidence: number;
  criteria: { name: string; score: number }[];
}

/**
 * How sure an answer's grade is, 0–100 (`lens::confidence`): 100 with its
 * evidence checked, less for each quote that did not hold up, 50 with no
 * evidence at all.
 */
export function confidence(kept: number, dropped: number): number {
  if (kept === 0 && dropped === 0) return 50;
  const lost = dropped * 30;
  return kept === 0 ? Math.max(0, 20 - Math.floor(lost / 10)) : Math.max(0, 100 - lost);
}

/** Reads step 2's answer; null when it has no score. The quote must be one of the answer's lines. */
export function parseGrade(answer: string, brief: Brief, pair: QaPair, lines: readonly Line[]): Grade | null {
  const o = objectIn(answer);
  if (!o) return null;
  const score = scoreOf(o.score);
  if (score === null) return null;
  const by = new Map(lines.map((l) => [l.seq, l]));
  const seq = lineOf(o.line ?? o.seq);
  const at = seq !== null && pair.a.includes(seq) ? by.get(seq) : undefined;
  const text = cut(field(o, ["evidence", "quote"]).replace(/^"|"$/g, ""), MAX_QUOTE);
  const quote = at && text ? { seq: at.seq, startMs: at.startMs, text } : null;
  const given = isObj(o.criteria) ? Object.entries(o.criteria) : [];
  const criteria: Grade["criteria"] = [];
  for (const c of brief.criteria) {
    const hit = given.find(([n]) => norm(n) === norm(c.name)) ?? given.find(([n]) => norm(n) && (norm(n).includes(norm(c.name)) || norm(c.name).includes(norm(n))));
    const sc = hit ? scoreOf(hit[1]) : null;
    if (sc !== null) criteria.push({ name: c.name, score: sc });
  }
  return { score, note: cut(field(o, ["reason", "why", "note"]), MAX_NOTE), quote, confidence: confidence(quote ? 1 : 0, text && !quote ? 1 : 0), criteria };
}

/** The grades of one call as a review draft: each criterion the mean of the grades that scored it. */
export function draftFromGrades(pairs: readonly QaPair[], grades: readonly (Grade | null)[], brief: Brief, attitude: { score: number; note: string } | null): ReviewDraft {
  const answers: ReviewDraft["answers"] = [];
  const crit = new Map<string, number[]>();
  pairs.forEach((p, i) => {
    const g = grades[i];
    if (!g) return;
    answers.push({ question: cut(p.question, MAX_NOTE) || "Question", score: g.score, note: g.note, confidence: g.confidence, quotes: g.quote ? [g.quote] : [] });
    for (const c of g.criteria) crit.set(c.name, [...(crit.get(c.name) ?? []), c.score]);
  });
  const criteria = brief.criteria.flatMap((c) => {
    const xs = crit.get(c.name);
    return xs?.length ? [{ name: c.name, score: Math.round(xs.reduce((a, b) => a + b, 0) / xs.length), note: `From ${xs.length} ${xs.length === 1 ? "answer" : "answers"}.` }] : [];
  });
  const sorted = [...answers].sort((a, b) => b.score - a.score);
  const summary = answers.length
    ? `Answered ${answers.length} ${answers.length === 1 ? "question" : "questions"}; strongest on “${sorted[0]!.question}” (${sorted[0]!.score}/100)${answers.length > 1 ? `, weakest on “${sorted.at(-1)!.question}” (${sorted.at(-1)!.score}/100)` : ""}.`
    : "No answer to a question could be graded.";
  return { attitude, answers, criteria, risk: "", summary };
}

// ── reading answers ──────────────────────────────────────────────────────────

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Repairs a model's near-JSON: smart quotes, single quotes, unquoted keys, trailing commas, a cut-off end. */
export function repairJson(text: string): string {
  let s = text
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,\s*([}\]])/g, "$1")
    .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
  // 'single quoted' strings, when the text has no double-quoted ones.
  if (!s.includes('"') || /:\s*'/.test(s)) s = s.replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_, inner: string) => JSON.stringify(inner));
  // Close what a cut-off answer left open: an open string, then brackets.
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (const c of s) {
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") stack.push("}");
    else if (c === "[") stack.push("]");
    else if (c === "}" || c === "]") stack.pop();
  }
  if (inString) s += '"';
  s = s.replace(/,\s*$/, "").replace(/:\s*$/, ": null");
  return s + stack.reverse().join("");
}

/** The JSON object in a model's answer, or null: tolerant of `<think>`, fences, prose and broken JSON. */
export function objectIn(answer: string): Obj | null {
  const text = answer.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").replace(/```(?:json)?/gi, "");
  const start = text.indexOf("{");
  if (start < 0) return null;
  const end = text.lastIndexOf("}");
  const candidates = [end > start ? text.slice(start, end + 1) : "", text.slice(start)];
  for (const c of candidates) {
    if (!c) continue;
    for (const attempt of [c, repairJson(c)]) {
      try {
        const v = JSON.parse(attempt) as unknown;
        if (isObj(v)) return v;
      } catch {
        /* the next attempt */
      }
    }
  }
  return null;
}

const textOf = (v: Json | undefined): string => {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(textOf).filter(Boolean).join("\n");
  if (isObj(v)) return textOf(v.text);
  return "";
};
const field = (o: Obj, keys: string[]) => {
  for (const k of keys) if (k in o) return textOf(o[k]);
  return "";
};
const cut = (s: string, n: number) => s.trim().slice(0, n);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A 0–5 score (or "4/5", "8/10", a percentage) as 0–100; null when it is none (`lens::score_of`). */
export function scoreOf(v: Json | undefined): number | null {
  let p: number;
  if (typeof v === "number") p = v >= 0 && v <= 5 ? (v / 5) * 100 : v;
  else if (typeof v === "string") {
    const t = v.trim();
    if (t.endsWith("%")) p = Number.parseFloat(t);
    else if (t.includes("/")) {
      const [a, b] = t.split("/").map((x) => Number.parseFloat(x.trim()));
      p = b && b > 0 ? (a! / b) * 100 : Number.NaN;
    } else {
      const n = Number(t);
      p = n >= 0 && n <= 5 ? (n / 5) * 100 : n;
    }
  } else if (isObj(v)) return scoreOf(v.score);
  else return null;
  return Number.isFinite(p) && p >= 0 && p <= 100 ? Math.round(p) : null;
}

const lineOf = (v: Json | undefined): number | null => {
  if (typeof v === "number" && Number.isInteger(v) && v >= 0) return v;
  if (typeof v === "string") {
    const n = Number.parseInt(v.trim().replace(/^[[#]+/, ""), 10);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }
  return null;
};

export type ReviewDraft = Omit<ReviewInput, "key" | "candidate" | "name" | "model">;

// ── the comparison ───────────────────────────────────────────────────────────

/** The reviews in the contract's order: overall, then knowledge, then attitude, then name (`lens::rank`). */
export function rankReviews<T extends Pick<Review, "overall" | "knowledge" | "attitude" | "name" | "meetingId">>(reviews: readonly T[]): T[] {
  const n = (v: number | null | undefined) => v ?? -1;
  return [...reviews].sort(
    (a, b) =>
      b.overall - a.overall ||
      n(b.knowledge) - n(a.knowledge) ||
      n(b.attitude?.score) - n(a.attitude?.score) ||
      a.name.localeCompare(b.name) ||
      a.meetingId.localeCompare(b.meetingId),
  );
}

export const LOCAL_RANK_RULES = [
  "You help a hiring team compare the candidates it interviewed for one role. They are listed in score order; the scores (0 to 100) were computed from each interview. Do not change the order.",
  "Write why the best fit fits the role, in two or three sentences comparing them with the others, and each candidate's main risk for this role in one sentence. Use only the scores, notes and evidence given. It is a recommendation for the team, not a decision.",
].join("\n");

/** The comparison request: the brief, then the candidates tagged C1, C2, … in ranked order, with their evidence. */
export function rankPrompt(brief: Brief, ranked: readonly Review[], titles: ReadonlyMap<string, string>): ChatMessage[] {
  const rows = ranked.map((r, i) => {
    const crit = r.criteria.map((c) => `${c.name} ${c.score}`).join(", ");
    const evidence = r.answers
      .flatMap((a) => a.quotes.slice(0, 1).map((q) => `- ${a.question} (${a.score}): "${q.text}"`))
      .slice(0, 4);
    return [
      `C${i + 1}: ${r.name} (call "${titles.get(r.meetingId) ?? ""}"). Overall ${r.overall}/100, attitude ${r.attitude?.score ?? "-"}, knowledge ${r.knowledge ?? "-"}${crit ? `; criteria: ${crit}` : ""}.`,
      `Summary: ${r.summary || "-"}`,
      ...(evidence.length ? ["Evidence:", ...evidence] : []),
    ].join("\n");
  });
  return [
    {
      role: "system",
      content: `${LOCAL_RANK_RULES}\n\nThe brief:\n${briefText(brief)}\n\nReply with one JSON object and nothing else: {"best": "C1", "reason": "...", "risks": {"C1": "...", "C2": "..."}}`,
    },
    { role: "user", content: rows.join("\n\n") },
  ];
}

export interface RankAnswer {
  /** Index into the ranked list, or null when the answer names nobody there. */
  best: number | null;
  reason: string;
  /** Each candidate's main risk by index ("" when not given). */
  risks: string[];
}

function tagIndex(tag: string, ranked: readonly Pick<Review, "name">[]): number | null {
  const n = Number.parseInt(tag.trim().replace(/^c/i, ""), 10);
  if (Number.isInteger(n) && n >= 1 && n <= ranked.length && /^c?\s*\d+$/i.test(tag.trim())) return n - 1;
  if (!norm(tag)) return null;
  const i = ranked.findIndex((r) => norm(r.name) === norm(tag));
  return i >= 0 ? i : null;
}

/** The comparison's answer: the best fit, why, and each candidate's risk (`lens::parse_rank`). */
export function parseRank(answer: string, ranked: readonly Pick<Review, "name">[]): RankAnswer {
  const risks = ranked.map(() => "");
  const o = objectIn(answer);
  if (!o) return { best: null, reason: "", risks };
  const r = o.risks ?? o.risk;
  if (isObj(r)) {
    for (const [tag, v] of Object.entries(r)) {
      const i = tagIndex(tag, ranked);
      if (i !== null) risks[i] = cut(textOf(v), MAX_NOTE);
    }
  } else if (Array.isArray(r)) {
    r.forEach((item, n) => {
      const i = isObj(item) ? tagIndex(field(item, ["candidate", "tag", "id", "name"]), ranked) : n < ranked.length ? n : null;
      if (i !== null) risks[i] = cut(isObj(item) ? field(item, ["risk", "text", "note"]) : textOf(item), MAX_NOTE);
    });
  }
  return { best: tagIndex(field(o, ["best", "bestFit", "best_fit", "pick", "candidate"]), ranked), reason: cut(field(o, ["reason", "why", "summary"]), 1_000), risks };
}

/** Why the top score is the best fit, when no model said (`lens::fallback_reason`). */
export function fallbackReason(ranked: readonly Pick<Review, "name" | "overall">[]): string {
  const [top, next] = ranked;
  if (!top) return "";
  if (!next) return `${top.name} is the only candidate reviewed so far, at ${top.overall}/100.`;
  return `${top.name} has the highest overall score (${top.overall}/100, next ${next.name} at ${next.overall}/100). Read the evidence before deciding.`;
}

// ── running it ───────────────────────────────────────────────────────────────

/** One call to read: its folder entry and the candidate's label someone picked (null: guessed from the transcript). */
export interface LensCall {
  item: FolderMeeting;
  candidate: string | null;
}

/** How a speaker label of a meeting reads: the name given to it, "Interviewer" for the recorder, "Others" for the mixed channel. */
export function labelName(meeting: Pick<MeetingView, "speakerNames">, label: string): string {
  const alias = meeting.speakerNames.find((a) => a.label === label)?.name;
  return alias || (label === "you" ? "Interviewer" : label === "others" ? "Others" : label);
}

export interface LensProgress {
  /** Steps done of all, for the bar. */
  done: number;
  of: number;
  /** What is happening, in words. */
  step: string;
}

export interface LensOutcome {
  read: number;
  /** Calls whose review was current and not read again. */
  cached: number;
  failed: { meetingId: string; title: string; reason: string }[];
  /** The comparison was saved. */
  compared: boolean;
  /** Why Cloud AI didn't compare the candidates, so the scores' order stands. */
  uncompared?: string;
}

/** What the runners need from the page. */
export interface LensDeps {
  folderId: string;
  brief: Brief;
  calls: readonly LensCall[];
  reviews: readonly Review[];
  /** Read every call again, current or not. */
  force?: boolean;
  /** Read only this call (again, current or not); the comparison still covers them all. */
  only?: string;
  readTranscript: (meetingId: string) => Promise<SegmentView[]>;
  /** The workspace's members' names: never the candidate when guessing. */
  memberNames?: readonly string[];
  /** The emotion model's label scores per text; a failure leaves attitude to talk stats. */
  classify?: (texts: string[]) => Promise<Record<string, number>[]>;
  act: Workspace["act"];
  onProgress?: (p: LensProgress) => void;
  live?: () => boolean;
}

/**
 * The calls that need a new review: none yet, or one whose key no longer
 * matches (the brief, the picked candidate or the transcript changed). A call
 * left to the guess keeps the candidate its review guessed. `force` reads them all.
 */
export function callsToRead(brief: Brief, calls: readonly LensCall[], reviews: readonly Pick<Review, "meetingId" | "key" | "candidate">[], force = false): LensCall[] {
  const have = new Map(reviews.map((r) => [r.meetingId, r]));
  return calls.filter((c) => {
    const r = have.get(c.item.meeting.id);
    return force || !r || r.key !== lensKey(brief, c.candidate ?? r.candidate, c.item.meeting);
  });
}

/** The calls a run reads: `only` that one, else those `callsToRead` names. */
export function callsForRun(brief: Brief, calls: readonly LensCall[], reviews: readonly Pick<Review, "meetingId" | "key" | "candidate">[], force = false, only?: string): LensCall[] {
  return only ? calls.filter((c) => c.item.meeting.id === only) : callsToRead(brief, calls, reviews, force);
}

/** The candidate of a call: the one picked, else the guess from its transcript. */
export function candidateOf(call: LensCall, segments: readonly SegmentView[], memberNames: readonly string[] = []): { label: string; name: string } {
  const m = call.item.meeting;
  const label = call.candidate || guessCandidate(segments, memberNames, new Map(m.speakerNames.map((a) => [a.label, a.name]))).label;
  if (!label) throw new Error("nobody but the recorder speaks in this call");
  return { label, name: labelName(m, label) };
}

export class LensStopped extends Error {}

/** Attitude for one call: the emotion model on the candidate's lines when it runs, talk stats always. */
async function attitudeFor(segments: readonly SegmentView[], candidate: string, classify: LensDeps["classify"]) {
  let scores: Record<string, number>[] | null = null;
  const mine = segments.filter((s) => speakerKey(s.speaker, s.name) === candidate).map((s) => s.text);
  if (classify && mine.length) {
    try {
      scores = await classify(mine);
    } catch {
      scores = null;
    }
  }
  return attitudeOf(attitudeSignals(segments, candidate, scores));
}

const shownNameOf = (meeting: Pick<MeetingView, "speakerNames">) => (label: string) => labelName(meeting, label);

/** Characters of transcript one pair-finding request carries. */
export const PAIRS_CHUNK_CHARS = 4_000;

/**
 * Reads every call on this laptop: attitude from the emotion model and talk
 * stats, then the writer (`generate`, Qwen2.5-1.5B) finds the question→answer
 * pairs chunk by chunk and grades each answer; then it compares. A call that
 * yields no grade is reported and skipped; the others still count.
 */
export async function runLensLocally(deps: LensDeps & { model: string; generate: (messages: ChatMessage[]) => Promise<string> }): Promise<LensOutcome> {
  const { folderId, brief, calls, reviews, force, only, model, generate, readTranscript, memberNames = [], classify, act, onProgress, live = () => true } = deps;
  const check = () => {
    if (!live()) throw new LensStopped();
  };
  const todo = callsForRun(brief, calls, reviews, force, only);
  const outcome: LensOutcome = { read: 0, cached: calls.length - todo.length, failed: [], compared: false };
  const saved = new Map(reviews.map((r) => [r.meetingId, r]));
  const of = todo.length + 1;
  for (let i = 0; i < todo.length; i++) {
    const call = todo[i]!;
    const m = call.item.meeting;
    const step = (what: string, f = 0) => onProgress?.({ done: i + f, of, step: `“${m.title}”: ${what}` });
    try {
      step("reading the transcript");
      const segments = await readTranscript(m.id);
      check();
      const who = candidateOf(call, segments, memberNames);
      if (!segments.some((s) => speakerKey(s.speaker, s.name) === who.label)) throw new Error("the candidate says nothing in this call");
      step("reading the tone");
      const attitude = await attitudeFor(segments, who.label, classify);
      check();
      const shown = shownNameOf(m);
      // (1) The questions put to the candidate, a chunk at a time; the turns when the model's answer does not read.
      const lines = fitLensLines(segments, shown, 1_000_000);
      const chunks: string[] = [];
      let chunk: string[] = [];
      for (const l of lines) {
        if (chunk.join("\n").length + l.length > PAIRS_CHUNK_CHARS && chunk.length) {
          chunks.push(chunk.join("\n"));
          chunk = [];
        }
        chunk.push(l.length > 600 ? `${l.slice(0, 599)}…` : l);
      }
      if (chunk.length) chunks.push(chunk.join("\n"));
      let pairs: QaPair[] = [];
      let read = true;
      for (let c = 0; c < chunks.length; c++) {
        step(`finding the questions (${c + 1}/${chunks.length})`, (c / chunks.length) * 0.3);
        const found = parsePairs(await generate(pairsPrompt(who.name, chunks[c]!)), segments, who.label);
        check();
        if (found === null) read = false;
        else pairs.push(...found);
      }
      if (!read || !pairs.length) {
        const turns = pairQuestions(segments, who.label);
        const seen = new Set(pairs.map((p) => p.q));
        pairs = [...pairs, ...turns.filter((p) => !seen.has(p.q))].sort((a, b) => a.q - b.q);
      }
      pairs = pickPairs(pairs);
      // (2) Each answer graded against the brief.
      const grades: (Grade | null)[] = [];
      for (let k = 0; k < pairs.length; k++) {
        step(`grading answer ${k + 1} of ${pairs.length}`, 0.3 + (k / pairs.length) * 0.7);
        grades.push(parseGrade(await generate(gradePrompt(brief, who.name, pairs[k]!, segments, shown)), brief, pairs[k]!, segments));
        check();
      }
      const draft = draftFromGrades(pairs, grades, brief, attitude);
      const review = await act((c) =>
        c.saveReview({ folderId, meetingId: m.id, review: { ...draft, key: lensKey(brief, who.label, m), candidate: who.label, name: who.name, model } }),
      );
      saved.set(m.id, review);
      outcome.read += 1;
      if (!draft.answers.length) outcome.failed.push({ meetingId: m.id, title: m.title, reason: "no answer could be graded; only attitude was saved" });
    } catch (e) {
      if (e instanceof LensStopped) throw e;
      outcome.failed.push({ meetingId: m.id, title: m.title, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  check();
  const inFolder = new Set(calls.map((c) => c.item.meeting.id));
  const ranked = rankReviews([...saved.values()].filter((r) => inFolder.has(r.meetingId)));
  if (ranked.length) {
    onProgress?.({ done: todo.length, of, step: "Comparing the candidates" });
    const titles = new Map(calls.map((c) => [c.item.meeting.id, c.item.meeting.title]));
    let pick: RankAnswer = { best: null, reason: "", risks: ranked.map(() => "") };
    try {
      pick = parseRank(await generate(rankPrompt(brief, ranked, titles)), ranked);
      check();
    } catch (e) {
      if (e instanceof LensStopped) throw e;
      // The contract writes a plain reason from the scores.
    }
    const best = pick.best === null ? "" : ranked[pick.best]!.meetingId;
    const risks = ranked.flatMap((r, i) => (pick.risks[i] ? [{ meetingId: r.meetingId, text: pick.risks[i]! }] : []));
    await act((c) => c.saveReport({ folderId, report: { key: reportKey(brief, ranked), model, best, reason: best ? pick.reason : "", risks } }));
    outcome.compared = true;
  }
  onProgress?.({ done: of, of, step: "Done" });
  return outcome;
}

/** The Cloud AI requests' method names, as `ActionFailed` and `AiFailed` report them. */
const isReviewAction = (method: string) => /^ai_?review$/i.test(method);
const isRankAction = (method: string) => /^ai_?rank$/i.test(method);

/**
 * Reads every call with Cloud AI: attitude on this page as for a local run,
 * then the contract asks the model once per call (`reviewWithAi`), each
 * answer saved as it arrives (`LensChanged`), then once to compare
 * (`rankWithAi`). Waits up to `waitMs` for each stage; a refused request
 * (`ActionFailed`, or `AiFailed` after Cloud AI took it) is reported with its reason in words.
 */
export async function runLensWithCloudAi(
  deps: LensDeps & { model: string; subscribe: Workspace["subscribe"] | undefined; waitMs: number },
): Promise<LensOutcome> {
  const { folderId, brief, calls, reviews, force, only, model, readTranscript, memberNames = [], classify, act, subscribe, waitMs, onProgress, live = () => true } = deps;
  if (!model) throw new Error("No Cloud AI model is set (VITE_SYLENCE_AI_MODEL).");
  if (!subscribe) throw new Error("This page can't hear the workspace's events, so it can't wait for Cloud AI.");
  const check = () => {
    if (!live()) throw new LensStopped();
  };
  const todo = callsForRun(brief, calls, reviews, force, only);
  const outcome: LensOutcome = { read: 0, cached: calls.length - todo.length, failed: [], compared: false };
  const of = todo.length + 1;
  const waiting = new Set<string>();
  const title = new Map(calls.map((c) => [c.item.meeting.id, c.item.meeting.title]));
  const reasons: AiFailure[] = [];
  let failedCount = 0;
  let reviewsDone: () => void = () => undefined;
  let compared: (ok: boolean | AiFailure) => void = () => undefined;
  let started = false;
  // Failures carry no meeting id: once as many have failed as calls are still awaited, nothing more is coming.
  const settle = () => {
    if (started && waiting.size <= failedCount) reviewsDone();
  };
  const unsubscribe = subscribe((event) => {
    if (event.kind === "LensChanged" && event.data.folderId === folderId) {
      if (event.data.meetingId === "") compared(true);
      else if (waiting.delete(event.data.meetingId)) {
        outcome.read += 1;
        onProgress?.({ done: outcome.read, of, step: "Cloud AI is reading the calls" });
        settle();
      }
    }
    const failed = aiFailureOf(event);
    if (failed && isReviewAction(failed.method)) {
      reasons.push(failed.failure);
      failedCount += 1;
      settle();
    }
    if (failed && isRankAction(failed.method)) compared(failed.failure);
  });
  const within = <T,>(p: Promise<T>, fallback: T) => Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), waitMs))]);
  try {
    if (todo.length) {
      const allIn = new Promise<void>((resolve) => {
        reviewsDone = resolve;
      });
      for (let i = 0; i < todo.length; i++) {
        const c = todo[i]!;
        const m = c.item.meeting;
        onProgress?.({ done: i * 0.5, of, step: `“${m.title}”: reading the tone` });
        try {
          const segments = await readTranscript(m.id);
          check();
          const who = candidateOf(c, segments, memberNames);
          const attitude = await attitudeFor(segments, who.label, classify);
          check();
          waiting.add(m.id);
          await act((x) => x.reviewWithAi({ folderId, meetingId: m.id, candidate: who.label, name: who.name, attitude, model, key: lensKey(brief, who.label, m) }));
        } catch (e) {
          if (e instanceof LensStopped) throw e;
          waiting.delete(m.id);
          outcome.failed.push({ meetingId: m.id, title: m.title, reason: explainError(e) });
        }
        check();
      }
      started = true;
      onProgress?.({ done: outcome.read, of, step: "Cloud AI is reading the calls" });
      settle();
      if (waiting.size) await within(allIn, undefined);
      check();
      for (const id of waiting) {
        outcome.failed.push({
          meetingId: id,
          title: title.get(id) ?? "",
          reason: reasons.length ? explainAiFailure(reasons[0]!) : "No answer from Cloud AI yet for this call.",
        });
      }
    }
    if (outcome.read + outcome.cached > 0) {
      onProgress?.({ done: todo.length, of, step: "Cloud AI is comparing the candidates" });
      const done = new Promise<boolean | AiFailure>((resolve) => {
        compared = resolve;
      });
      const now = await act((x) => x.lensReviews({ folderId }));
      check();
      await act((x) => x.rankWithAi({ folderId, model, key: reportKey(brief, now) }));
      const result = await within(done, false);
      if (result === true) outcome.compared = true;
      else {
        // No comparison from Cloud AI: the scores' order stands, with a plain reason.
        await act((x) => x.saveReport({ folderId, report: { key: reportKey(brief, now), model: "scores", best: "", reason: "", risks: [] } }));
        outcome.compared = true;
        outcome.uncompared = typeof result === "object" ? explainAiFailure(result) : "Cloud AI didn't compare the candidates in time.";
      }
    }
    onProgress?.({ done: of, of, step: "Done" });
    return outcome;
  } finally {
    unsubscribe();
  }
}
