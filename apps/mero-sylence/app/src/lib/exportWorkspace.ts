import { makeZip } from "client-zip";
import type { ActionView, FolderView, Insights, MeroSylenceApi, MeetingView, SegmentView } from "../generated/client";
import { displayName } from "./people";
import {
  PAGE,
  fileSlug,
  formatDuration,
  formatWhen,
  keyName,
  platformName,
  recordingExtension,
  speakerKey,
  toMarkdown,
  toMillis,
} from "./transcript";
import { VIEWER_CSS as viewerCss } from "./exportViewer/viewerCss";
import viewerJs from "./exportViewer/viewer.js?raw";

/**
 * "Export workspace": every meeting of a workspace as a .zip that opens offline in any
 * browser. Inside:
 *
 * ```
 * index.html               the meetings, searchable, by collection
 * meetings/<slug>.html     one meeting: player, transcript, summary, actions, people
 * transcripts/<slug>.md    the same Markdown as the meeting page's Download
 * audio/<slug>.<ext>       the recording as uploaded, stored uncompressed
 * assets/viewer.css|js     the read-only viewer
 * manifest.json            every file's SHA-256
 * ```
 *
 * Each page carries its own data as JSON in a `<script type="application/json">` (a
 * `file://` page cannot `fetch`), and its CSP allows nothing from the network.
 *
 * The archive is streamed: entries are made one meeting at a time while the zip is being
 * written, so only one recording is held at once. Without a file to stream into (no
 * `showSaveFilePicker`), the archive becomes a download, split into parts that each stay
 * under {@link BLOB_PART_LIMIT}.
 */

/** What the export reads: the workspace's views. */
export type ExportSource = Pick<MeroSylenceApi, "listMeetings" | "transcript" | "listActions" | "insights" | "listFolders" | "folderMeetings">;

export interface ExportProgress {
  /** Meetings written so far (all parts). */
  done: number;
  total: number;
  /** Bytes of zip written so far (all parts). */
  bytes: number;
  /** The meeting being read, if any. */
  current: string | null;
  /** 1-based part being written, and how many there are. */
  part: number;
  parts: number;
}

export interface ExportOptions {
  client: ExportSource;
  /** A meeting's recording (the player's checked read: `recordingBlob`). */
  audio: (meeting: MeetingView) => Promise<Blob>;
  workspaceName: string;
  /** Who the recorder of a meeting is called, as the meeting page names them. */
  recorderName: (recorder: string) => string;
  signal?: AbortSignal;
  onProgress?: (p: ExportProgress) => void;
  /** The export's time (tests). */
  now?: Date;
}

/** A collection with the meetings in it. */
export interface ExportCollection {
  id: string;
  name: string;
  kind: string;
  meetingIds: string[];
}

/** A download fallback's largest part: browsers refuse a Blob much past 2 GB. */
export const BLOB_PART_LIMIT = 1_900_000_000;

/** What an archive's text (pages, Markdown) is guessed to add per meeting, for planning parts. */
const TEXT_PER_MEETING = 256 * 1024;
const TEXT_PER_SEGMENT = 400;

/** How the meeting page names a meeting's recorder: your own name or "You", else theirs. */
export function recorderNameOf(recorder: string, me: string, nameOf: (account: string) => string | null): string {
  return recorder === me ? (nameOf(recorder) ?? "You") : displayName(recorder, null, nameOf(recorder));
}

/** A file stem per meeting, unique in the archive: a title used twice gets `-2`, `-3`, … */
export function uniqueSlugs(meetings: readonly Pick<MeetingView, "id" | "title">[]): Map<string, string> {
  const used = new Set<string>();
  const out = new Map<string, string>();
  for (const m of meetings) {
    const base = fileSlug(m.title);
    let slug = base;
    for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
    used.add(slug);
    out.set(m.id, slug);
  }
  return out;
}

/** The meetings split into archives that each stay under `limit` bytes (by recording size). */
export function planParts<M extends Pick<MeetingView, "audio" | "segments">>(meetings: readonly M[], limit = BLOB_PART_LIMIT): M[][] {
  const parts: M[][] = [];
  let part: M[] = [];
  let size = 0;
  for (const m of meetings) {
    const guess = (m.audio?.size ?? 0) + TEXT_PER_MEETING + m.segments * TEXT_PER_SEGMENT;
    if (part.length && size + guess > limit) {
      parts.push(part);
      part = [];
      size = 0;
    }
    part.push(m);
    size += guess;
  }
  if (part.length || !parts.length) parts.push(part);
  return parts;
}

/** The archive's file name: `sylence-<workspace>-<date>.zip`, with `-part-2-of-3` when split. */
export function archiveName(workspaceName: string, now: Date, part = 1, parts = 1): string {
  const day = now.toISOString().slice(0, 10);
  const ws = fileSlug(workspaceName || "workspace").replace(/^meeting$/, "workspace");
  return `sylence-${ws}-${day}${parts > 1 ? `-part-${part}-of-${parts}` : ""}.zip`;
}

function aborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException("The export was cancelled.", "AbortError");
}

/** Whether `e` is the export being cancelled. */
export function isCancel(e: unknown): boolean {
  return e instanceof Error && e.name === "AbortError";
}

/** Every line of a meeting's transcript, page by page. */
async function readTranscript(client: ExportSource, meetingId: string, signal?: AbortSignal): Promise<SegmentView[]> {
  const out: SegmentView[] = [];
  let from: number | null = 0;
  while (from !== null) {
    aborted(signal);
    const page = await client.transcript({ meetingId, fromSeq: from, limit: PAGE }, { signal });
    out.push(...page.segments);
    // A page that does not move on would loop for ever.
    from = page.next !== null && page.next > from ? page.next : null;
  }
  return out;
}

/** The workspace's collections and the meetings in each. */
export async function readCollections(client: ExportSource, signal?: AbortSignal): Promise<ExportCollection[]> {
  const folders: FolderView[] = await client.listFolders({ signal });
  const out: ExportCollection[] = [];
  for (const f of folders) {
    aborted(signal);
    const rows = await client.folderMeetings({ folderId: f.id }, { signal });
    out.push({ id: f.id, name: f.name, kind: f.kind, meetingIds: rows.map((r) => r.meeting.id) });
  }
  return out;
}

// ── pages ──────────────────────────────────────────────────────────────────

const CSP = [
  "default-src 'self' file:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
].join("; ");

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** JSON safe inside a `<script>`: no `</script>`, no `<!--` (it is read by JSON.parse, never run). */
export function scriptJson(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

/** A viewer page: no markup of its own, the viewer draws it from the inlined data. */
export function page(kind: "index" | "meeting", title: string, root: "" | "../", data: unknown): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="${root}assets/viewer.css">
</head>
<body data-page="${kind}">
<noscript><p class="noscript">This page needs JavaScript to show the meeting. The transcript is also in the transcripts folder as Markdown.</p></noscript>
<div id="app"></div>
<script type="application/json" id="sylence-data">${scriptJson(data)}</script>
<script src="${root}assets/viewer.js"></script>
</body>
</html>
`;
}

export interface IndexMeeting {
  slug: string;
  title: string;
  when: string;
  startedAt: number;
  duration: string;
  platform: string;
  summary: string;
  people: string[];
  actions: number;
  openActions: number;
  hasAudio: boolean;
  collections: string[];
}

interface MeetingRead {
  meeting: MeetingView;
  slug: string;
  segments: SegmentView[];
  actions: ActionView[];
  insights: Insights | null;
  recorderName: string;
  speakerOf: (s: SegmentView) => string;
}

function speakersOf(read: MeetingRead): { name: string; lines: number; talkMs: number }[] {
  const by = new Map<string, { name: string; lines: number; talkMs: number }>();
  for (const s of read.segments) {
    const name = read.speakerOf(s);
    const row = by.get(name) ?? { name, lines: 0, talkMs: 0 };
    row.lines += 1;
    row.talkMs += Math.max(0, s.endMs - s.startMs);
    by.set(name, row);
  }
  return [...by.values()].sort((a, b) => b.talkMs - a.talkMs);
}

function meetingPageData(read: MeetingRead, ctx: { workspace: string; exportedAt: string; audioFile: string | null; audioNote: string; collections: string[] }) {
  const m = read.meeting;
  const aliases = new Map(m.speakerNames.map((a) => [a.label, a.name]));
  return {
    v: 1,
    workspace: ctx.workspace,
    exportedAt: ctx.exportedAt,
    meeting: {
      title: m.title,
      when: formatWhen(m.startedAt, "en-GB"),
      platform: platformName(m.platform),
      duration: m.durationMs ? formatDuration(m.durationMs) : "",
      summary: m.summary.trim(),
    },
    audio: ctx.audioFile ? { src: `../audio/${ctx.audioFile}`, mime: m.audio?.mime ?? "" } : null,
    audioNote: ctx.audioNote,
    markdown: `../transcripts/${read.slug}.md`,
    collections: ctx.collections,
    segments: read.segments.map((s) => ({ startMs: s.startMs, speaker: read.speakerOf(s), text: s.text })),
    speakers: speakersOf(read),
    actions: read.actions.map((a) => ({ text: a.text, assignee: a.assignee, done: a.done })),
    people: (read.insights?.people ?? []).map((p) => ({
      name: keyName(p.label, read.recorderName, aliases),
      tone: p.tone,
      profile: p.profile,
      keyPoints: p.keyPoints,
      // Saved in thousandths; the viewer takes a fraction.
      emotions: p.emotions.map((e) => ({ label: e.label, share: e.share / 1000 })),
    })),
  };
}

// ── the archive ────────────────────────────────────────────────────────────

export interface ZipEntry {
  name: string;
  input: Uint8Array | Blob;
  lastModified: Date;
}

const encoder = new TextEncoder();

async function sha256(data: Uint8Array | Blob): Promise<string> {
  // `isView`, not `instanceof`: a test DOM's Uint8Array is another realm's.
  const bytes = ArrayBuffer.isView(data) ? (data as Uint8Array<ArrayBuffer>) : await (data as Blob).arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface PartContext {
  options: ExportOptions;
  slugs: Map<string, string>;
  collections: ExportCollection[];
  part: number;
  parts: number;
  /** Called once a meeting's files are all handed to the zip. */
  onMeetingDone: () => void;
  onMeeting: (title: string | null) => void;
  /** Meetings whose recording could not be read (the export goes on without it). */
  missingAudio: string[];
}

/**
 * The entries of one archive, made as the zip asks for them: the assets, then each
 * meeting (Markdown, page, recording), then the index and the manifest.
 */
export async function* archiveEntries(meetings: readonly MeetingView[], ctx: PartContext): AsyncGenerator<ZipEntry> {
  const { options, slugs, collections } = ctx;
  const { client, signal } = options;
  const now = options.now ?? new Date();
  const exportedAt = formatWhen(now.getTime(), "en-GB");
  const hashes: Record<string, string> = {};
  const entry = async (name: string, input: Uint8Array | Blob, lastModified = now): Promise<ZipEntry> => {
    hashes[name] = await sha256(input);
    return { name, input, lastModified };
  };
  const text = (name: string, body: string, lastModified?: Date) => entry(name, encoder.encode(body), lastModified);
  const collectionsOf = (id: string) => collections.filter((c) => c.meetingIds.includes(id)).map((c) => c.name);

  yield await text("assets/viewer.css", viewerCss);
  yield await text("assets/viewer.js", viewerJs);

  const index: IndexMeeting[] = [];
  for (const m of meetings) {
    aborted(signal);
    ctx.onMeeting(m.title);
    const slug = slugs.get(m.id) ?? fileSlug(m.title);
    const started = new Date(toMillis(m.startedAt) || now.getTime());
    const [segments, actions, insights] = await Promise.all([
      readTranscript(client, m.id, signal),
      client.listActions({ meetingId: m.id }, { signal }),
      client.insights({ meetingId: m.id }, { signal }),
    ]);
    const recorderName = options.recorderName(m.recorder);
    const aliases = new Map(m.speakerNames.map((a) => [a.label, a.name]));
    const speakerOf = (s: SegmentView) => keyName(speakerKey(s.speaker, s.name), recorderName, aliases);
    const read: MeetingRead = { meeting: m, slug, segments, actions, insights, recorderName, speakerOf };

    yield await text(`transcripts/${slug}.md`, toMarkdown(m, segments, actions, recorderName, undefined, speakerOf), started);

    // The recording first, so the page knows whether it has one.
    let audioFile: string | null = null;
    let audioNote = "";
    let audio: Blob | null = null;
    if (m.audio) {
      try {
        audio = await options.audio(m);
        audioFile = `${slug}.${recordingExtension(m.audio.mime || audio.type)}`;
      } catch {
        aborted(signal);
        audioNote = "The recording could not be read when this was exported.";
        ctx.missingAudio.push(m.title);
      }
    } else {
      audioNote = "This meeting has no recording.";
    }
    const cols = collectionsOf(m.id);
    const data = meetingPageData(read, { workspace: options.workspaceName, exportedAt, audioFile, audioNote, collections: cols });
    yield await text(`meetings/${slug}.html`, page("meeting", `${m.title} · Sylence`, "../", data), started);
    if (audio && audioFile) {
      yield await entry(`audio/${audioFile}`, audio, started);
      audio = null;
    }
    index.push({
      slug,
      title: m.title,
      when: formatWhen(m.startedAt, "en-GB"),
      startedAt: toMillis(m.startedAt),
      duration: m.durationMs ? formatDuration(m.durationMs) : "",
      platform: platformName(m.platform),
      summary: m.summary.trim(),
      people: data.speakers.map((s) => s.name),
      actions: actions.length,
      openActions: actions.filter((a) => !a.done).length,
      hasAudio: !!audioFile,
      collections: cols,
    });
    ctx.onMeetingDone();
  }
  ctx.onMeeting(null);
  aborted(signal);

  const inPart = new Set(meetings.map((m) => m.id));
  const indexData = {
    v: 1,
    workspace: options.workspaceName,
    exportedAt,
    part: ctx.parts > 1 ? { n: ctx.part, of: ctx.parts } : null,
    meetings: index,
    collections: collections
      .map((c) => ({ name: c.name, kind: c.kind, slugs: c.meetingIds.filter((id) => inPart.has(id)).map((id) => slugs.get(id)!) }))
      .filter((c) => c.slugs.length),
  };
  const title = `${options.workspaceName || "Workspace"} · Sylence`;
  yield await text("index.html", page("index", title, "", indexData));
  const manifest = {
    format: "sylence-workspace-export",
    version: 1,
    workspace: options.workspaceName,
    exportedAt: now.toISOString(),
    part: ctx.part,
    parts: ctx.parts,
    algorithm: "SHA-256",
    files: hashes,
  };
  yield await text("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Where an archive goes: one writable stream per archive (part). */
export interface ArchiveSink {
  open(name: string, part: number, parts: number): Promise<WritableStream<Uint8Array>>;
}

export interface ExportResult {
  meetings: number;
  bytes: number;
  parts: string[];
  /** Titles of meetings whose recording was left out. */
  missingAudio: string[];
}

/**
 * Exports the workspace into `sink`: one archive when `split` is false (a file being
 * streamed to), else as many as {@link planParts} needs. Throws an `AbortError` when
 * `options.signal` aborts; whatever was being written is abandoned.
 */
export async function exportWorkspace(options: ExportOptions, sink: ArchiveSink, split = false): Promise<ExportResult> {
  const { client, signal } = options;
  const now = options.now ?? new Date();
  aborted(signal);
  const [meetings, collections] = await Promise.all([client.listMeetings({ signal }), readCollections(client, signal)]);
  const slugs = uniqueSlugs(meetings);
  const parts = split ? planParts(meetings) : [meetings];
  const progress: ExportProgress = { done: 0, total: meetings.length, bytes: 0, current: null, part: 1, parts: parts.length };
  let told = 0;
  const tell = () => {
    told = progress.bytes;
    options.onProgress?.({ ...progress });
  };
  tell();
  const names: string[] = [];
  const missingAudio: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    aborted(signal);
    progress.part = i + 1;
    const name = archiveName(options.workspaceName, now, i + 1, parts.length);
    const ctx: PartContext = {
      options: { ...options, now },
      slugs,
      collections,
      part: i + 1,
      parts: parts.length,
      missingAudio,
      onMeeting: (title) => {
        progress.current = title;
        tell();
      },
      onMeetingDone: () => {
        progress.done += 1;
        tell();
      },
    };
    const zip = makeZip(archiveEntries(parts[i]!, ctx), { buffersAreUTF8: true });
    const counted = zip.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          progress.bytes += chunk.byteLength;
          if (progress.bytes - told >= 1024 * 1024) tell();
          out.enqueue(chunk);
        },
      }),
    );
    const target = await sink.open(name, i + 1, parts.length);
    // On abort, pipeTo cancels the zip (which stops reading) and aborts the target.
    await counted.pipeTo(target, signal ? { signal } : {});
    tell();
    names.push(name);
  }
  return { meetings: meetings.length, bytes: progress.bytes, parts: names, missingAudio };
}

// ── where it goes ──────────────────────────────────────────────────────────

interface SaveFilePicker {
  showSaveFilePicker?: (options: {
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<{ createWritable(): Promise<WritableStream<Uint8Array>> }>;
}

/** Whether this browser can stream into a file the person picks (Chrome, Edge). */
export function canPickFile(win: unknown = globalThis): boolean {
  return typeof (win as SaveFilePicker).showSaveFilePicker === "function";
}

/**
 * Asks where to save, while the click that started the export still counts as one
 * (the picker needs it). `null`: the person closed the picker.
 */
export async function pickFileSink(suggestedName: string, win: unknown = globalThis): Promise<ArchiveSink | null> {
  const picker = (win as SaveFilePicker).showSaveFilePicker!;
  let handle: Awaited<ReturnType<typeof picker>>;
  try {
    handle = await picker({ suggestedName, types: [{ description: "Zip archive", accept: { "application/zip": [".zip"] } }] });
  } catch (e) {
    if (isCancel(e)) return null;
    throw e;
  }
  return { open: () => handle.createWritable() };
}

/**
 * Collects each archive as a Blob and hands it to the browser as a download (`save`) as
 * soon as it is complete. Chunks are gathered into Blobs every few MB, which the browser
 * may keep on disk.
 */
export function downloadSink(save: (blob: Blob, name: string) => void): ArchiveSink {
  return {
    open: async (name) => {
      const pieces: Blob[] = [];
      let pending: Uint8Array[] = [];
      let pendingBytes = 0;
      const flush = () => {
        if (pending.length) pieces.push(new Blob(pending as BlobPart[]));
        pending = [];
        pendingBytes = 0;
      };
      return new WritableStream<Uint8Array>({
        write(chunk) {
          pending.push(chunk);
          pendingBytes += chunk.byteLength;
          if (pendingBytes >= 8 * 1024 * 1024) flush();
        },
        close() {
          flush();
          save(new Blob(pieces, { type: "application/zip" }), name);
        },
        abort() {
          pending = [];
          pieces.length = 0;
        },
      });
    },
  };
}
