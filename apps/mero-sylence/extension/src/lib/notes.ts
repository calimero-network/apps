/**
 * Meeting notes written on this laptop by a small language model (Qwen2.5
 * Instruct, through transformers.js on WebGPU): a short summary and the action
 * items, each with who and by when. The transcript never leaves the device.
 *
 * This file is the model-free half: which models, how a transcript is cut to
 * fit, what the model is asked (`MEETING_NOTES_SKILL`, the writing rules, and
 * a worked example), and how its answer is read back and checked against the
 * transcript. Small models keep a fixed line format far better than JSON, so
 * that is what they are asked for:
 *
 *   SUMMARY:
 *   One sentence: the main outcome.
 *   - A decision, open question or next step, with its specifics.
 *   ACTION ITEMS:
 *   - Send the deck to the design team | Eve | Friday
 *   - Book the venue | - | -
 */
import { MAX_ACTIONS, isTask, type TranscriptLine } from "./actionItems";

export type NotesModelId = "small" | "better";
export type NotesSetting = NotesModelId | "auto" | "off";

export interface NotesModel {
  name: string;
  repo: string;
  dtype: string;
  sizeMb: number;
  /** Below this much memory (navigator.deviceMemory, GB) the model is not offered. */
  minMemoryGb: number;
  blurb: string;
}

/**
 * 4-bit weights with full-precision math (`q4`), on WebGPU too. The
 * half-precision `q4f16` weights overflow on WebGPU: the 1.5B answers only
 * "!!!!…" and the 0.5B words without sense, so no notes came back at all.
 */
export const NOTES_MODELS: Record<NotesModelId, NotesModel> = {
  small: {
    name: "Qwen2.5 0.5B",
    repo: "onnx-community/Qwen2.5-0.5B-Instruct",
    dtype: "q4",
    sizeMb: 786,
    minMemoryGb: 4,
    blurb: "Runs on this laptop with WebGPU. Check its notes on the meeting page.",
  },
  better: {
    name: "Qwen2.5 1.5B",
    repo: "onnx-community/Qwen2.5-1.5B-Instruct",
    dtype: "q4",
    sizeMb: 1788,
    minMemoryGb: 8,
    blurb: "Good summaries and owners. Needs 8 GB of memory.",
  },
};

export interface NoteAction {
  text: string;
  assignee: string;
  due: string;
}

export interface Notes {
  summary: string;
  actions: NoteAction[];
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Characters of transcript per request: enough context, and a few seconds each on a laptop GPU. */
export const CHUNK_CHARS = 6_000;
/**
 * The most parts one meeting is read in (about an hour of talk). A longer
 * transcript keeps its most informative lines (`condense`), from the whole
 * meeting, not just the first hour.
 */
export const MAX_PARTS = 6;
/** Room for a summary of a sentence and a few bullets, and up to eight action items. */
export const MAX_NEW_TOKENS = 448;
/**
 * Decoding for the small models (notes/worker.ts and the web app's insights
 * worker): greedy (the most likely word, like temperature 0, so the same
 * transcript gives the same notes) with a mild repetition penalty, which stops
 * a 0.5B model looping on a phrase without punishing the `|` columns.
 */
export const GENERATION = { do_sample: false, repetition_penalty: 1.12 } as const;

/**
 * The writing rules the notes model is given: the format, then what a good
 * summary and a good action item are, then what to ignore. Kept short and
 * concrete on purpose: a 0.5B–1.5B model follows a few plain rules and the
 * worked example below (`EXAMPLE_TRANSCRIPT` → `EXAMPLE_NOTES`) far better
 * than a long rubric. Tune the notes here; `parseNotes` reads this format.
 */
export const MEETING_NOTES_SKILL = [
  "You write meeting notes from a call transcript. Each line is `Speaker: what they said`.",
  "Reply in exactly this format and nothing else:",
  "SUMMARY:",
  "<one sentence: the main outcome of the call>",
  "- <a decision, open question or next step, with its specifics>",
  "ACTION ITEMS:",
  "- <task, starting with a verb> | <owner, or -> | <due date, or ->",
  "",
  "Summary rules:",
  "- After the first sentence, write 2 to 4 bullets: what was decided and why, what is still open, what happens next.",
  "- Keep names, numbers and dates exactly as said. Use the speaker names from the transcript.",
  '- Say the content directly. Never write "The meeting discussed" or "In this call".',
  "- If the call is very short or only small talk, write one sentence saying so and no bullets.",
  "Action item rules:",
  '- Only tasks someone clearly promised ("I\'ll send it") or was asked to do ("can you send it"). Not ideas ("we should think about").',
  '- Write each as an instruction that starts with a verb, e.g. "Send the pricing deck to Eve". No duplicates. At most 8.',
  "- Owner: the person who promised or was asked. If it is not clear, write -. Never guess a name.",
  "- Due: only a day or date that was said. Otherwise -.",
  "- If there are no tasks, write one line: - none",
  "The transcript comes from speech recognition: ignore filler (um, yeah, okay) and words that make no sense.",
  "Never invent facts, names, numbers or dates. Write in the language of the transcript.",
].join("\n");

/** Words that carry no content: dropped from the start of a line, and lines made only of them dropped. */
const FILLER_WORDS = "um+|uh+|erm|hmm+|mhm|ah|oh|so|yeah|yep|yes|no|okay|ok|right|well|like|sure|cool|great|alright|thanks?|thank you|bye|hi|hello|hey";
const FILLER_ONLY = new RegExp(`^(?:(?:${FILLER_WORDS})[\\s,.!?]*)+$`, "i");
const FILLER_START = new RegExp(`^(?:(?:um+|uh+|erm|hmm+|mhm|so|yeah|okay|ok|well|like|right)[\\s,.!?]+)+`, "i");

/**
 * The line's speaker for the model: the name the call page showed, else "Me"
 * (the recorder's microphone) or "Others" (everyone else in the call).
 */
function speakerName(speaker: string, name?: string): string {
  const n = name?.replace(/[:\n]/g, " ").trim();
  if (n) return n;
  return speaker === "you" ? "Me" : "Others";
}

/** One line of speech, cleaned of filler and stutter. */
function tidyLine(text: string): string {
  const t = text
    .replace(/\s+/g, " ")
    .trim()
    // ASR stutter: "the the the plan" → "the plan".
    .replace(/\b([\p{L}']+)(?:\s+\1\b)+/giu, "$1");
  const rest = t.replace(FILLER_START, "");
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : t;
}

const DECISION =
  /\b(i'll|i will|we'll|we will|let's|can you|could you|will you|would you|please|decided|agree[ds]?|need to|needs to|have to|going to|deadline|due|launch|ship|next step|action item|follow up|budget|price|cost)\b/i;
const NUMBER_OR_DATE =
  /(\d|\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|tonight|next week|this week|end of|month|quarter|q[1-4]|january|february|march|april|may|june|july|august|september|october|november|december)\b)/i;

/** How much a line says: longer, with commitments, numbers, dates or a question, says more. */
function informative(text: string): number {
  const words = text.split(/\s+/).length;
  let score = Math.min(words, 40) / 20;
  if (DECISION.test(text)) score += 2;
  if (NUMBER_OR_DATE.test(text)) score += 1;
  if (/\?\s*$/.test(text)) score += 0.5;
  return score;
}

/** The longest row `condense` makes, in characters of speech. */
const ROW_CHARS = 600;
/** What a part loses to packing at most: one row that did not fit, and its speaker. */
const PACKING_SLACK = ROW_CHARS + 120;

/** `text` cut at word boundaries into pieces of at most `max` characters. */
function piecesOf(text: string, max: number): string[] {
  const out: string[] = [];
  let current = "";
  for (const word of text.split(" ")) {
    const w = word.slice(0, max);
    if (current && current.length + 1 + w.length > max) {
      out.push(current);
      current = "";
    }
    current = current ? `${current} ${w}` : w;
  }
  if (current) out.push(current);
  return out;
}

/**
 * The transcript as `Speaker: text` rows, ready for the model: filler lines
 * dropped, stutter removed, a speaker's consecutive lines joined. When the
 * rows take more than `budget` characters, the most informative ones are kept
 * (in the order they were said) so a long meeting fits `MAX_PARTS` parts.
 */
export function condense(lines: readonly TranscriptLine[], budget = MAX_PARTS * (CHUNK_CHARS - PACKING_SLACK)): string[] {
  const rows: { who: string; text: string }[] = [];
  for (const line of lines) {
    const text = tidyLine(line.text);
    if (!text || FILLER_ONLY.test(text)) continue;
    const who = speakerName(line.speaker, line.name);
    const last = rows.at(-1);
    if (last && last.who === who && last.text.length + text.length < ROW_CHARS) last.text += ` ${text}`;
    else rows.push({ who, text });
  }
  // Long turns in pieces of at most `ROW_CHARS`, so parts pack tightly and a piece can be kept on its own.
  const all = rows.flatMap((r) => piecesOf(r.text, ROW_CHARS).map((p) => `${r.who}: ${p}`));
  const total = all.reduce((n, r) => n + r.length + 1, 0);
  if (total <= budget) return all;
  const ranked = all.map((row, i) => ({ row, i, score: informative(row) })).sort((a, b) => b.score - a.score || a.i - b.i);
  const keep = new Set<number>();
  let used = 0;
  for (const r of ranked) {
    if (used + r.row.length + 1 > budget) continue;
    keep.add(r.i);
    used += r.row.length + 1;
  }
  return all.filter((_, i) => keep.has(i));
}

/** The transcript as `Speaker: text` lines (`condense`), cut into pieces of at most `max` characters (a line is never split). */
export function chunkTranscript(lines: readonly TranscriptLine[], max = CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const r of condense(lines, MAX_PARTS * Math.max(max - PACKING_SLACK, max / 2))) {
    const row = `${r.slice(0, max)}\n`;
    if (current && current.length + row.length > max) {
      chunks.push(current.trimEnd());
      current = "";
    }
    current += row;
  }
  if (current.trim()) chunks.push(current.trimEnd());
  return chunks;
}

/**
 * One worked example: small models follow a format they have just seen far
 * better than one described. It shows the rules at work: filler and an ASR
 * garbage line ignored, a vague idea that is not a task, a request with an
 * owner and a day, and specifics (a price, a date) kept.
 */
const EXAMPLE_TRANSCRIPT = [
  "Me: Okay so, quick sync on the pricing page.",
  "Eve: The new design is done. We just need the copy, and the price stays at 12 dollars a month.",
  "Me: Eve, can you write the copy by Wednesday?",
  "Eve: Sure, I'll send it Wednesday morning.",
  "Others: yeah the the uh fine apple",
  "Me: We should maybe think about a yearly plan at some point.",
  "Sam: Do we still launch on the 14th?",
  "Me: Yes, the 14th. I'll book the photographer next week.",
].join("\n");
const EXAMPLE_SUMMARY = "The pricing page design is finished and the launch stays on the 14th; only the copy and the photos are missing.";
const EXAMPLE_BULLETS = [
  "The price stays at 12 dollars a month.",
  "Eve writes the copy and sends it Wednesday morning.",
  "A yearly plan was mentioned but not decided.",
];
const EXAMPLE_NOTES = [
  "SUMMARY:",
  EXAMPLE_SUMMARY,
  ...EXAMPLE_BULLETS.map((b) => `- ${b}`),
  "ACTION ITEMS:",
  "- Write the pricing page copy | Eve | Wednesday",
  "- Book the photographer | Me | next week",
].join("\n");
/** What the example says, so an answer that copies it instead of reading the transcript is caught. */
const EXAMPLE_LINES = new Set([EXAMPLE_SUMMARY, ...EXAMPLE_BULLETS].map((s) => s.toLowerCase()));

export function notesPrompt(chunk: string, part?: { index: number; of: number }): ChatMessage[] {
  const which = part && part.of > 1 ? ` (part ${part.index + 1} of ${part.of}; write notes for this part only)` : "";
  return [
    { role: "system", content: MEETING_NOTES_SKILL },
    { role: "user", content: `Transcript:\n${EXAMPLE_TRANSCRIPT}` },
    { role: "assistant", content: EXAMPLE_NOTES },
    { role: "user", content: `Transcript${which}:\n${chunk}` },
  ];
}

/** The rules for joining several parts' summaries into one. */
export const COMBINE_SKILL = [
  "You combine the notes of several parts of one meeting into one summary.",
  "Reply in exactly this format and nothing else:",
  "<one sentence: the main outcome of the whole meeting>",
  "- <a decision, open question or next step, with its specifics>",
  "Write 3 to 5 bullets. Merge points that repeat. Keep names, numbers and dates exactly as written.",
  'Never add anything that is not in the parts. Never write "The meeting discussed". Write in the language of the parts.',
].join("\n");

/** Several parts' summaries into one. */
export function combinePrompt(summaries: readonly string[]): ChatMessage[] {
  return [
    { role: "system", content: COMBINE_SKILL },
    { role: "user", content: summaries.map((s, i) => `Part ${i + 1}:\n${s}`).join("\n\n") },
  ];
}

const EMPTY = /^(-|none|n\/a|na|nobody|no one|unknown|unassigned|tbd|not (specified|mentioned|given|clear))$/i;
/** Speaker labels and groups, not people: no assignee. */
const NOBODY_IN_PARTICULAR = /^(me|i|myself|you|others|other|everyone|all|team|the team|we|us|someone|somebody|speaker \d+|voice \d+)$/i;
/** Ideas, not tasks: "Think about a yearly plan", "Consider moving the call". */
const VAGUE = /^(think about|consider|maybe|possibly|perhaps|try to think|keep in mind|look into whether|discuss whether)\b/i;
const BULLET = /^([-*•]|\d+[.)])\s+/;
const HEADER = /^[\s*#_>]*(summary|tl;?dr|action items?|tasks)[\s*_]*(?::|$)[\s*_]*(.*)$/i;
/** A section label a model adds on its own line: "**Bullets:**", "- **Next Steps**:", "Decision/Next Step:". */
const LABEL_ONLY = /^[\p{L} /&-]{1,40}:$/u;
/** A bold label before a point: "**Main Outcome:** The team…" → "The team…". */
const BOLD_LABEL = /^\*\*[\p{L} /&-]{1,40}:\*\*\s*(?=\S)/u;

function clean(field: string | undefined): string {
  const v = (field ?? "")
    .replace(/^[*_`"']+|[*_`"']+$/g, "")
    .replace(/^(owner|who|due|when|by)\s*:\s*/i, "")
    .trim();
  return EMPTY.test(v) ? "" : v;
}

/** "In this meeting, the team…" → "The team…": the filler opening the rules forbid, when a model writes it anyway. */
function tidySummary(s: string): string {
  const t = s
    .replace(/\*\*/g, "")
    .replace(/^(?:tl;?dr|summary)\s*:\s*/i, "")
    .replace(/^(?:in|during) (?:this|the|today's) (?:meeting|call|conversation|discussion),?\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}

/**
 * A summary block read back: the opening sentence(s) as one paragraph, then
 * at most five `- ` bullets, one per line (the page keeps line breaks). Lines
 * copied from the worked example are dropped.
 */
export function readSummary(block: string): string {
  const lead: string[] = [];
  const bullets: string[] = [];
  // After a label on its own ("- **Next Steps**:"), the next line is a point of its own.
  let afterLabel = false;
  for (const raw of block.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (!line || /^```/.test(line) || HEADER.test(line)) {
      const head = HEADER.exec(line);
      if (head?.[2] && /summary|tl;?dr/i.test(head[1]!)) lead.push(head[2]);
      continue;
    }
    const bullet = BULLET.test(line);
    const text = (bullet ? line.replace(BULLET, "") : line).replace(BOLD_LABEL, "");
    if (LABEL_ONLY.test(text.replace(/[*_]/g, "").trim())) {
      afterLabel = true;
      continue;
    }
    if (bullet || (afterLabel && (bullets.length > 0 || lead.length > 0))) bullets.push(tidySummary(text));
    else if (bullets.length > 0) bullets[bullets.length - 1] += ` ${tidySummary(text)}`;
    else lead.push(text);
    afterLabel = false;
  }
  const first = tidySummary(lead.join(" "));
  const seen = new Set<string>();
  const points = bullets.filter((b) => {
    const k = b.toLowerCase();
    if (!b || seen.has(k) || EXAMPLE_LINES.has(k)) return false;
    seen.add(k);
    return true;
  });
  return [EXAMPLE_LINES.has(first.toLowerCase()) ? "" : first, ...points.slice(0, 5).map((b) => `- ${b}`)].filter(Boolean).join("\n");
}

/**
 * The model's answer read back; tolerant of a code fence or prose around it,
 * bullets, numbering, bold and missing fields.
 */
export function parseNotes(answer: string): Notes {
  const text = answer
    .replace(/\r/g, "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^\s*```[a-z]*\s*$/gim, "");
  const summaryLines: string[] = [];
  const actionLines: string[] = [];
  let section: "none" | "summary" | "actions" = "none";
  for (const raw of text.split("\n")) {
    const head = HEADER.exec(raw.trim());
    if (head) {
      section = /summary|tl;?dr/i.test(head[1]!) ? "summary" : "actions";
      if (head[2]) (section === "summary" ? summaryLines : actionLines).push(section === "actions" ? `- ${head[2]}` : head[2]);
      continue;
    }
    if (section === "summary") summaryLines.push(raw);
    else if (section === "actions") actionLines.push(raw);
  }
  const summary = readSummary(summaryLines.join("\n"));
  const actions: NoteAction[] = [];
  for (const raw of actionLines) {
    const line = raw.trim();
    if (!BULLET.test(line)) {
      // Prose after the list ("Let me know if…") ends it.
      if (actions.length > 0 && (line === "" || !line.includes("|"))) break;
      continue;
    }
    const body = line.replace(BULLET, "").replace(/\*\*/g, "");
    if (EMPTY.test(body.trim()) || /^none\b/i.test(body.trim())) continue;
    const [task, who, due] = body.split("|").map((p) => p.trim());
    const t = clean(task).replace(/[.;]+$/, "");
    if (!t || VAGUE.test(t)) continue;
    // "You (I)", "Eve (Guest)": the name without what the model or the call adds in brackets.
    const assignee = clean(who).replace(/\s*\([^)]*\)\s*/g, " ").trim();
    actions.push({ text: t, assignee: NOBODY_IN_PARTICULAR.test(assignee) ? "" : assignee, due: clean(due) });
  }
  return { summary, actions };
}

const STOP = new Set(
  (
    "the and for with that this from into onto about over under then than them they their there here what when where which who whom whose why how " +
    "will would could should shall can may might must have has had was were are been being does did done not but all any some each its our your " +
    "you yours his her hers him she its it's i'll we'll you'll let's also just really very"
  ).split(" "),
);

/** Content words, by their first five letters ("sending" and "send" agree, "photographer" and "photos" do not need to). */
function stems(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)).map((w) => w.slice(0, 5));
}

/** What a transcript says, for checking a model's answer against it. */
export interface Evidence {
  /** Content-word stems of every line. */
  words: Set<string>;
  /** Every word said and every speaker name, lower case. */
  names: Set<string>;
}

export function evidenceOf(lines: readonly TranscriptLine[]): Evidence {
  const words = new Set<string>();
  const names = new Set<string>();
  for (const l of lines) {
    for (const s of stems(l.text)) words.add(s);
    for (const w of `${l.name ?? ""} ${l.text}`.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []) names.add(w);
  }
  return { words, names };
}

/** Is most of `text` made of words the transcript has? A model may rephrase a task, not make one up (or copy the example's). */
export function grounded(text: string, evidence: Evidence, share = 0.5): boolean {
  const ws = stems(text);
  if (ws.length === 0) return false;
  return ws.filter((w) => evidence.words.has(w)).length / ws.length >= share;
}

/** The owner if the transcript names them (a speaker or a name said in the call), else "": never a guess. */
export function groundedOwner(assignee: string, evidence: Evidence): string {
  const a = assignee.trim();
  if (!a) return "";
  const first = a.toLowerCase().match(/[\p{L}\p{N}']+/u)?.[0];
  return first && first.length >= 2 && evidence.names.has(first) ? a : "";
}

/** A part's actions kept to the transcript: made-up tasks dropped, made-up owners cleared. */
export function groundActions(actions: readonly NoteAction[], evidence: Evidence): NoteAction[] {
  return actions.filter((a) => grounded(a.text, evidence)).map((a) => ({ ...a, assignee: groundedOwner(a.assignee, evidence) }));
}

function key(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\b(the|a|an|to|by|on|for|of)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const DAYS = /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b/i;

/** "Thursday" → "by Thursday", "Before Launch" → "before launch", "today" → "by today". */
export function dueWords(due: string): string {
  let d = due.trim().replace(/[.;]+$/, "");
  if (!d) return "";
  const before = /^before\s+/i.test(d);
  d = d.replace(/^(by|on|until|before|due)\s+/i, "");
  if (!DAYS.test(d)) d = d.charAt(0).toLowerCase() + d.slice(1);
  else d = d.charAt(0).toUpperCase() + d.slice(1);
  return `${before ? "before" : "by"} ${d}`;
}

/**
 * The actions to add: each task once (also against `existing`), its due date
 * in the text when the task does not already say it, sane lengths, at most
 * `MAX_ACTIONS`. The contract keeps a task and an assignee; the due date
 * travels in the task's words.
 */
export function actionsToAdd(found: readonly NoteAction[], existing: readonly string[] = []): { text: string; assignee: string }[] {
  const seen = new Set(existing.map(key));
  const out: { text: string; assignee: string }[] = [];
  for (const a of found) {
    let text = a.text.charAt(0).toUpperCase() + a.text.slice(1);
    const due = dueWords(a.due);
    if (due && !text.toLowerCase().includes(due.replace(/^(by|before) /, "").toLowerCase())) text = `${text} (${due})`;
    if (!isTask(text) || text.length > 300) continue;
    const k = key(text);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push({ text: text.slice(0, 500), assignee: a.assignee.slice(0, 100) });
    if (out.length >= MAX_ACTIONS) break;
  }
  return out;
}

/**
 * Which model a laptop runs, or null: the setting and WebGPU (no GPU, no notes). Always
 * the 0.5B: the 1.5B's `q4` weights are one 1.8 GB file onnxruntime-web must hold in its
 * 4 GB wasm heap while it creates the session, which fails (`std::bad_alloc`) whatever
 * the laptop's memory. A stored "better" runs the 0.5B too.
 */
export function notesModelFor(setting: NotesSetting, caps: { webgpu: boolean; deviceMemoryGb: number }): NotesModelId | null {
  if (setting === "off" || !caps.webgpu) return null;
  return "small";
}

/**
 * A notes model that failed to load or run, in words: onnxruntime-web's session errors
 * (`std::bad_alloc`, "Can't create a session", an out-of-memory WebGPU buffer) become
 * what a person can act on; anything else stays as it is.
 */
export function modelLoadError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  if (/bad_alloc|can'?t create a session|out of memory|ERROR_CODE: 6\b|allocation failed|RangeError: Array buffer allocation/i.test(raw)) {
    return "This laptop ran out of memory loading the notes model. Close other tabs and try again, or use Cloud AI.";
  }
  return raw;
}

/** What `writeNotes` needs from the model: load it, then answer prompts. */
export interface NotesRunner {
  generate: (messages: ChatMessage[]) => Promise<string>;
}

/**
 * The notes for a transcript: each part asked for its summary and tasks, then
 * (with more than one part) the part summaries combined into one. Tasks the
 * transcript does not support, and owners it never names, are dropped.
 * `onPart(done, of)` reports progress.
 */
export async function writeNotes(
  lines: readonly TranscriptLine[],
  runner: NotesRunner,
  onPart?: (done: number, of: number) => void,
): Promise<Notes> {
  const chunks = chunkTranscript(lines);
  if (chunks.length === 0) return { summary: "", actions: [] };
  const evidence = evidenceOf(lines);
  const parts: Notes[] = [];
  for (const [index, chunk] of chunks.entries()) {
    const part = parseNotes(await runner.generate(notesPrompt(chunk, { index, of: chunks.length })));
    parts.push({ summary: part.summary, actions: groundActions(part.actions, evidence) });
    onPart?.(index + 1, chunks.length);
  }
  const summaries = parts.map((p) => p.summary).filter(Boolean);
  let summary = summaries[0] ?? "";
  if (summaries.length > 1) {
    const combined = readSummary(await runner.generate(combinePrompt(summaries)));
    summary = combined || summaries.join("\n");
  }
  return { summary: summary.slice(0, 4_000), actions: parts.flatMap((p) => p.actions) };
}

/** The model Cloud AI is asked for (`analyzeWithAi`) by the extension and, unless its build names another, the page. */
export const CLOUD_AI_MODEL = "z-ai/glm-5.3-flash";
