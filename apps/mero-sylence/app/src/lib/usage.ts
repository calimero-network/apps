/**
 * Usage, for the Profile page: how many runs the models on this device have
 * finished (kept in this browser only, never written to the workspace), and
 * the figures the workspace's meetings add up to.
 */
import type { MeetingView } from "../generated/client";

/** Where this browser keeps its local run counts. */
export const USAGE_KEY = "sylence:usage:v1";

/** The local model runs that are counted. */
export const LOCAL_RUN_KINDS = ["transcription", "summary", "actions", "analyze"] as const;
export type LocalRunKind = (typeof LOCAL_RUN_KINDS)[number];
export type LocalRuns = Record<LocalRunKind, number>;

/** How each kind reads on the page. */
export const LOCAL_RUN_NAMES: Readonly<Record<LocalRunKind, string>> = {
  transcription: "Transcriptions",
  summary: "Summaries",
  actions: "Action items",
  analyze: "People insights",
};

type Store = Pick<Storage, "getItem" | "setItem">;

function storage(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

const zero = (): LocalRuns => ({ transcription: 0, summary: 0, actions: 0, analyze: 0 });

/** The runs this browser counted; zeros when none were, or the store can't be read. */
export function readLocalRuns(store: Store | null = storage()): LocalRuns {
  const runs = zero();
  try {
    const raw = JSON.parse(store?.getItem(USAGE_KEY) ?? "null") as { runs?: Record<string, unknown> } | null;
    for (const kind of LOCAL_RUN_KINDS) {
      const n = Number(raw?.runs?.[kind]);
      if (Number.isFinite(n) && n > 0) runs[kind] = Math.floor(n);
    }
  } catch {
    /* a damaged entry counts as nothing */
  }
  return runs;
}

/** Counts one finished local run of `kind` in this browser. */
export function countLocalRun(kind: LocalRunKind, store: Store | null = storage()): void {
  if (!store) return;
  const runs = readLocalRuns(store);
  runs[kind] += 1;
  try {
    store.setItem(USAGE_KEY, JSON.stringify({ runs }));
  } catch {
    /* full or blocked: the count is for the person only */
  }
}

export interface Activity {
  meetings: number;
  /** Their length together, ms. */
  durationMs: number;
  words: number;
  openActions: number;
}

/** What the meetings add up to. */
export function activityOf(meetings: readonly Pick<MeetingView, "durationMs" | "words" | "openActions">[]): Activity {
  let durationMs = 0;
  let words = 0;
  let openActions = 0;
  for (const m of meetings) {
    durationMs += Math.max(0, m.durationMs || 0);
    words += Math.max(0, m.words || 0);
    openActions += Math.max(0, m.openActions || 0);
  }
  return { meetings: meetings.length, durationMs, words, openActions };
}

/** "0 h", "0.5 h", "12 h", "1,250 h". */
export function hoursOf(ms: number): string {
  const h = ms / 3_600_000;
  if (h === 0) return "0 h";
  return `${h < 10 ? Number(h.toFixed(1)).toLocaleString("en-US") : Math.round(h).toLocaleString("en-US")} h`;
}

/** "0 B", "820 KB", "12.4 MB", "1.6 GB", in steps of 1,000. */
export function bytesOf(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let unit = 0;
  while (n >= 1000 && unit < units.length - 1) {
    n /= 1000;
    unit += 1;
  }
  return `${unit === 0 || n >= 100 ? Math.round(n) : Number(n.toFixed(1))} ${units[unit]}`;
}
