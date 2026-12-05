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

/**
 * Asks Cloud AI for a meeting's summary once, when {@link shouldAutoSummarize} says so.
 * With Cloud AI credits on, `canAfford` says first whether the balance covers the run:
 * when it doesn't, nothing is asked and the meeting is not marked tried, so the summary
 * is written once the person tops up.
 */
export function useAutoSummary(opts: {
  meetingId: string;
  live: boolean;
  summary: string;
  canEdit: boolean;
  lines: number;
  complete: boolean;
  busy: boolean;
  run: (o: { engine: AnalyzeWith }) => Promise<void>;
  /** Cloud AI credits: whether the balance covers this meeting's run (`lib/billing.ts`). */
  canAfford?: () => Promise<boolean>;
}): void {
  const { meetingId, live, summary, canEdit, lines, complete, busy, run, canAfford } = opts;
  useEffect(() => {
    const engine = getAnalyzeWith();
    if (!shouldAutoSummarize({ live, summary, canEdit, lines, complete, engine, busy, tried: wasTried(meetingId) })) return;
    if (!canAfford) {
      markTried(meetingId);
      void run({ engine: "cloud" });
      return;
    }
    let cancelled = false;
    void canAfford().then((ok) => {
      if (!ok || cancelled || wasTried(meetingId)) return;
      markTried(meetingId);
      void run({ engine: "cloud" });
    });
    return () => {
      cancelled = true;
    };
  }, [meetingId, live, summary, canEdit, lines, complete, busy, run, canAfford]);
}
