import type { MeetingView } from "../generated/client";
import { entries, type DevEntry } from "./devlog";

export type CheckStatus = "ok" | "warn" | "fail";

export type CallCheck = {
  id: string;
  label: string;
  /** What it found, in plain words (no private data). */
  note: string;
} & ({ status: Exclude<CheckStatus, "fail"> } | { status: "fail"; /** What failed, as the page's banner says it. */ problem: string });

/** What the page knows about the call's recording. */
export interface RecordingView {
  url: string | null;
  loading: boolean;
  error: string | null;
}

/**
 * Whether the call was saved correctly, from what the workspace answered and what this
 * page loaded: ended, every transcript line here, the recording attached whole and
 * playing, the lengths agreeing, and no failed request for it.
 */
export function checkCall(
  m: Pick<MeetingView, "id" | "live" | "endedAt" | "segments" | "durationMs" | "audio">,
  loadedLines: number,
  recording: RecordingView | null,
  log: readonly DevEntry[] = entries(),
): CallCheck[] {
  const out: CallCheck[] = [];
  out.push(
    m.live
      ? { id: "ended", label: "Call ended", status: "warn", note: "Still recording, or the recorder never sent Stop." }
      : { id: "ended", label: "Call ended", status: "ok", note: "The workspace has it as ended." },
  );
  if (m.segments === 0) {
    out.push({
      id: "transcript",
      label: "Transcript saved",
      status: "fail",
      note: "The workspace holds no transcript lines for this call.",
      problem: "no transcript lines were saved",
    });
  } else if (loadedLines < m.segments) {
    out.push({
      id: "transcript",
      label: "Transcript saved",
      status: "warn",
      note: `The workspace holds ${m.segments} lines; this page loaded ${loadedLines}.`,
    });
  } else {
    out.push({ id: "transcript", label: "Transcript saved", status: "ok", note: `${m.segments} lines, all loaded.` });
  }
  const a = m.audio;
  if (!a) {
    out.push({ id: "audio", label: "Recording attached", status: "warn", note: "No recording is attached to this call." });
  } else {
    const parts = 1 + (a.more?.length ?? 0);
    out.push(
      a.size > 0
        ? { id: "audio", label: "Recording attached", status: "ok", note: `${(a.size / 1_000_000).toFixed(1)} MB in ${parts} ${parts === 1 ? "part" : "parts"}, ${a.mime || "no type"}.` }
        : { id: "audio", label: "Recording attached", status: "fail", note: "The recording is attached but empty.", problem: "the recording was saved empty" },
    );
    if (m.durationMs > 0 && a.durationMs > 0) {
      const off = Math.abs(a.durationMs - m.durationMs) / m.durationMs;
      out.push(
        off <= 0.15
          ? { id: "length", label: "Lengths agree", status: "ok", note: "The recording and the call are about as long." }
          : {
              id: "length",
              label: "Lengths agree",
              status: "warn",
              note: `The recording is ${Math.round(a.durationMs / 1000)} s and the call ${Math.round(m.durationMs / 1000)} s.`,
            },
      );
    }
    if (recording) {
      out.push(
        recording.url
          ? { id: "plays", label: "Recording plays", status: "ok", note: "It streamed back to this page." }
          : recording.error
            ? { id: "plays", label: "Recording plays", status: "fail", note: "It couldn't be streamed back; see the log below.", problem: "the recording does not play back" }
            : { id: "plays", label: "Recording plays", status: "warn", note: recording.loading ? "Still loading." : "Not loaded yet." },
      );
    }
  }
  // A `check` entry is this page's own earlier verdict, not a request.
  const failed = log.filter((e) => e.meeting === m.id && !e.ok && e.kind !== "check");
  out.push(
    failed.length
      ? {
          id: "requests",
          label: "Requests for this call",
          status: "fail",
          note: `${failed.length} failed; see the log below.`,
          problem: `${failed.length === 1 ? "a request" : `${failed.length} requests`} failed: see Get developer logs`,
        }
      : { id: "requests", label: "Requests for this call", status: "ok", note: "None failed in this browser." },
  );
  return out;
}

/** The report "Get developer logs" copies or downloads: no titles, names, transcripts or notes. */
export interface DevReport {
  generatedAt: string;
  page: { servedAt: string; online: boolean; browser: string };
  call: {
    id: string;
    live: boolean;
    segments: number;
    words: number;
    durationMs: number;
    audio: { size: number; parts: number; mime: string; durationMs: number } | null;
  };
  checks: CallCheck[];
  /** Everything kept for this call, oldest first. */
  log: DevEntry[];
  /** The latest failures elsewhere on this page (other calls, the page itself). */
  otherFailures: DevEntry[];
}

/** The browser and system, coarsely: "Chrome 131 · macOS". */
export function browserName(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): string {
  const b = /Edg\/(\d+)/.exec(ua) ? `Edge ${/Edg\/(\d+)/.exec(ua)![1]}` : /Chrome\/(\d+)/.exec(ua) ? `Chrome ${/Chrome\/(\d+)/.exec(ua)![1]}` : /Firefox\/(\d+)/.exec(ua) ? `Firefox ${/Firefox\/(\d+)/.exec(ua)![1]}` : /Safari\//.test(ua) ? "Safari" : "Other";
  const os = /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Android/.test(ua) ? "Android" : /Linux/.test(ua) ? "Linux" : /iPhone|iPad/.test(ua) ? "iOS" : "Other";
  return `${b} · ${os}`;
}

export function devReport(
  m: Pick<MeetingView, "id" | "live" | "segments" | "words" | "durationMs" | "audio">,
  checks: CallCheck[],
  servedAt: string,
  log: readonly DevEntry[] = entries(),
): DevReport {
  return {
    generatedAt: new Date().toISOString(),
    page: { servedAt, online: typeof navigator === "undefined" ? true : navigator.onLine, browser: browserName() },
    call: {
      id: m.id,
      live: m.live,
      segments: m.segments,
      words: m.words,
      durationMs: m.durationMs,
      audio: m.audio ? { size: m.audio.size, parts: 1 + (m.audio.more?.length ?? 0), mime: m.audio.mime, durationMs: m.audio.durationMs } : null,
    },
    checks,
    log: log.filter((e) => e.meeting === m.id),
    otherFailures: log.filter((e) => e.meeting !== m.id && !e.ok).slice(-30),
  };
}
