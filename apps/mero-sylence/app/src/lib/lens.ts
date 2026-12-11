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
 * - Knowledge and the brief's criteria, with Cloud AI: the contract grades
 *   the whole call in one request (`reviewWithAi`, logic/src/lens.rs). A
 *   laptop model is too weak to grade answers, so there is no local lens.
 * The contract stores each review and works out `knowledge` and `overall`
 * (a weighted sum: attitude, knowledge, the brief's weighted criteria). A
 * review whose `lensKey` (brief, candidate, transcript) still matches is not
 * read again, so adding a call reads only that one.
 *
 * Over all reviews: the contract ranks by score; the model only writes why the
 * best fit fits and each candidate's main risk (`rankWithAi`); without an
 * answer the top score stands with a plain reason.
 */
import type { Brief, FolderMeeting, MeetingView, Review, SegmentView } from "../generated/client";
import type { Workspace } from "../useWorkspace";
import { speakerKey } from "./transcript";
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
