/**
 * What the models write for silence, music and noise, rather than speech:
 * bracketed tags, and Whisper's well-known phantom sign-offs on quiet audio.
 */
const TAG = /^\s*[[(（【][^\])）】]*[\])）】]\s*$/;
const PHANTOMS = [
  /^thanks? (you )?(so much )?for watching[.!]?$/i,
  /^please subscribe[.!]?$/i,
  /^subtitles by .*$/i,
  /^\.+$/,
  /^you$/i,
];

/** The text worth keeping from a model's answer, or "" for none. */
export function cleanTranscript(text: string): string {
  let t = text.replace(/\s+/g, " ").trim();
  // Tags inside a line ("[MUSIC] hello") are dropped, the words kept.
  t = t.replace(/\s*\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE|APPLAUSE|LAUGHTER)\]\s*/gi, " ").trim();
  if (!t || TAG.test(t)) return "";
  if (PHANTOMS.some((p) => p.test(t))) return "";
  return t;
}

/** Download progress over every file of a model: 0–1, and the file still loading. */
export function aggregateProgress(files: Map<string, { loaded: number; total: number }>): { fraction: number; file: string } {
  let loaded = 0;
  let total = 0;
  let file = "";
  for (const [name, f] of files) {
    loaded += Math.min(f.loaded, f.total);
    total += f.total;
    if (f.loaded < f.total) file = name;
  }
  return { fraction: total > 0 ? loaded / total : 0, file };
}

/** The longest a transcript line runs before it is cut, ms: long blocks are hard to read and to find a moment in. */
export const MAX_LINE_MS = 12_000;

/**
 * A line's text cut into pieces of at most about `maxMs` each, with its time
 * shared out by length: at sentence ends first, then at clause breaks
 * (`,` `;` `:` `—`), then between words (a model that writes no punctuation).
 * A line within `maxMs` comes back whole.
 */
export function splitLine(text: string, startMs: number, endMs: number, maxMs = MAX_LINE_MS): { startMs: number; endMs: number; text: string }[] {
  const span = Math.max(0, endMs - startMs);
  const clean = text.replace(/\s+/g, " ").trim();
  // A few words over a long stretch (pauses, a slow speaker) stay one line: each piece keeps 6 words or more.
  const parts = Math.min(Math.ceil(span / maxMs), Math.max(1, Math.floor(clean.split(" ").length / 6)));
  if (!clean || parts <= 1) return clean ? [{ startMs, endMs, text: clean }] : [];
  const pieces = cutText(clean, parts);
  const total = pieces.reduce((n, p) => n + p.length, 0) || 1;
  const out: { startMs: number; endMs: number; text: string }[] = [];
  let at = startMs;
  pieces.forEach((p, i) => {
    const end = i === pieces.length - 1 ? endMs : at + Math.round((span * p.length) / total);
    out.push({ startMs: at, endMs: Math.max(at, end), text: p });
    at = end;
  });
  return out;
}

/** `text` in about `parts` runs of similar length, cut at the strongest break near each target. */
function cutText(text: string, parts: number): string[] {
  const words = text.split(" ");
  if (words.length <= 1) return [text];
  const target = text.length / parts;
  const out: string[] = [];
  let cur: string[] = [];
  let len = 0;
  const strength = (w: string) => (/[.!?…]["')\]]*$/.test(w) ? 3 : /[,;:—–-]["')\]]*$/.test(w) ? 2 : 1);
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    cur.push(w);
    len += w.length + 1;
    if (out.length >= parts - 1 || i === words.length - 1) continue;
    // Near the target: a sentence end a little before it, a clause break at it, any word just past it.
    const s = strength(w);
    if ((len >= target * 0.7 && s === 3) || (len >= target * 0.9 && s >= 2) || len >= target * 1.1) {
      out.push(cur.join(" "));
      cur = [];
      len = 0;
    }
  }
  if (cur.length) out.push(cur.join(" "));
  return out;
}
