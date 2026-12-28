import { useCallback, useEffect, useState } from "react";
import type { AiView } from "./hyperfeedTypes";

export type Theme = "light" | "dark";

const KEY = "hyperfeed:theme";

/** The theme you picked, else light: the glass look starts light, whatever the system prefers. */
function initial(): Theme {
  try {
    const saved = window.localStorage.getItem(KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Storage can be off (private windows); light still applies.
  }
  return "light";
}

/** Light or dark, on `<html data-theme>`, remembered on this device. */
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(initial);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(KEY, theme);
    } catch {
      // Not remembered; it still applies now.
    }
  }, [theme]);
  return [theme, useCallback(() => setTheme((t) => (t === "dark" ? "light" : "dark")), [])];
}

/** How recently an agent must have reported in to count as running. */
export const AGENT_LIVE_MS = 90_000;

/** Whether any agent has reported in to this feed recently enough to count as running. */
export function agentLive(agents: { seen_at: number }[] | undefined, now = Date.now()): boolean {
  return (agents ?? []).some((a) => now - a.seen_at < AGENT_LIVE_MS);
}

/** Hyperfeed's own thinking, as far as the header and the hints need it; `null` on a feed made before it. */
type Ai = Pick<AiView, "on" | "available" | "error"> | null | undefined;

/** Whether Hyperfeed's own recommendations are on and have a model to ask. */
const aiAnswers = (ai: Ai): boolean => Boolean(ai?.on && ai.available);

/**
 * The header's pill: who looks after your feed now. A feed needs no agent, so
 * it is red only when nothing can look after it.
 */
export function carePill(paused: boolean, agent: string, ai: Ai): { label: string; tone: string; title: string } {
  if (paused) return { label: "Agent paused", tone: "pill-wait", title: "Writes wait for you" };
  if (agent) return { label: "Agent live", tone: "pill-good", title: agent };
  if (aiAnswers(ai)) {
    return ai?.error
      ? { label: "Recommendations failing", tone: "pill-wait", title: `The last request failed: ${ai.error}` }
      : { label: "Recommendations on", tone: "pill-good", title: "Hyperfeed reads what needs you and recommends what to do" };
  }
  if (ai?.available) return { label: "Recommendations off", tone: "", title: "Turn them on in Settings → Controls" };
  return { label: "No agent connected", tone: "pill-bad", title: "This feed has no Confidential Inference to ask, and no agent has reported in" };
}

/**
 * What to tell you about a message nothing has picked up, from what the feed
 * knows instead of a guess: an agent is there but has not reached it, Hyperfeed
 * itself has not, or nothing is there to answer.
 */
export function notPickedUp(live: boolean, ai: Ai): string {
  if (live) return "Your agent is connected but hasn't picked this up yet. It checks for waiting messages every 30 seconds.";
  if (aiAnswers(ai)) return "Hyperfeed hasn't picked this up yet. If it stays like this, write again.";
  return ai?.available
    ? "Nothing picked this up: no agent is connected to this feed. Turn on Recommendations in Settings → Controls, then write again, and Hyperfeed answers you."
    : "Nothing picked this up: no agent is connected to this feed, and it has no Confidential Inference to ask.";
}
