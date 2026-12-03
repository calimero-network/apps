import { useEffect } from "react";
import { getAnalyzeWith, type AnalyzeWith } from "./analyzeWith";
import { scopedKey } from "./workspaceStore";

/** Lines a call needs before a summary is worth writing. */
export const AUTO_SUMMARY_MIN_LINES = 3;

const triedKey = (meetingId: string) => scopedKey(`auto-summary:${meetingId}`);

/**
 * Whether the page writes this meeting's summary by itself: an ended call with
 * a whole transcript and no summary yet, opened by someone who may write it,
 * with Cloud AI chosen (nothing to download, so nothing to approve), and not
 * tried before in this browser. A model on this laptop needs the person's yes
 * to download, so it stays a button.
 */
export function shouldAutoSummarize(m: {
  live: boolean;
  summary: string;
  canEdit: boolean;
  lines: number;
  complete: boolean;
  engine: AnalyzeWith;
  busy: boolean;
  tried: boolean;
}): boolean {
  return !m.live && !m.summary.trim() && m.canEdit && m.complete && m.lines >= AUTO_SUMMARY_MIN_LINES && m.engine === "cloud" && !m.busy && !m.tried;
}

function wasTried(meetingId: string): boolean {
  try {
    return localStorage.getItem(triedKey(meetingId)) === "1";
  } catch {
    return false;
  }
}

function markTried(meetingId: string): void {
  try {
    localStorage.setItem(triedKey(meetingId), "1");
  } catch {
    /* tried for this page only */
  }
}

/** Asks Cloud AI for a meeting's summary once, when {@link shouldAutoSummarize} says so. */
export function useAutoSummary(opts: {
  meetingId: string;
  live: boolean;
  summary: string;
  canEdit: boolean;
  lines: number;
  complete: boolean;
  busy: boolean;
  run: (o: { engine: AnalyzeWith }) => Promise<void>;
}): void {
  const { meetingId, live, summary, canEdit, lines, complete, busy, run } = opts;
  useEffect(() => {
    const engine = getAnalyzeWith();
    if (!shouldAutoSummarize({ live, summary, canEdit, lines, complete, engine, busy, tried: wasTried(meetingId) })) return;
    markTried(meetingId);
    void run({ engine: "cloud" });
  }, [meetingId, live, summary, canEdit, lines, complete, busy, run]);
}
