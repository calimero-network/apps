import { useCallback, useEffect, useState } from "react";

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

/**
 * What to tell you about a message nothing has picked up, from what the feed
 * knows instead of a guess: no agent has reported in, or one has but has not
 * reached your message yet.
 */
export function notPickedUp(live: boolean): string {
  return live
    ? "Your agent is connected but hasn't picked this up yet. It checks for waiting messages every 30 seconds."
    : "Nothing picked this up: no agent is connected to this feed. Turn on Recommendations in Settings → Controls, then write again, and Hyperfeed answers you.";
}
