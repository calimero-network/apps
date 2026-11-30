import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { activeIndex } from "./lib/playback";
import type { SegmentView } from "./generated/client";

/**
 * The recording's playback state, shared by the player and the transcript.
 *
 * The current time changes about four times a second while playing, so it is
 * not React state: it lives in a small store. The player bar reads it with
 * `usePlayerTime`; the transcript reads only the playing line's index
 * (`usePlayingIndex`), which re-renders it once per line, not once per tick.
 */
/**
 * What the player says when the page's own security policy refuses to play a
 * recording held in memory (a node from before pages could: no `media-src`).
 * The browser reports it as an unsupported format, so the policy's own
 * violation report is what tells the two apart.
 */
export const PLAYBACK_BLOCKED = "the node serving this page doesn't allow playback yet; it needs a Calimero update";

/** A refused `blob:` media load, as `securitypolicyviolation` reports it. */
export function isBlockedMedia(e: Pick<SecurityPolicyViolationEvent, "effectiveDirective" | "blockedURI">): boolean {
  return e.effectiveDirective === "media-src" && e.blockedURI.startsWith("blob");
}

export function usePlayer() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const time = useRef(0);
  const listeners = useRef(new Set<() => void>());
  const [durationMs, setDurationMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRateState] = useState(1);
  const [error, setError] = useState<string | null>(null);
  /** The browser refused the recording's format (it may still decode it: see `useRecording`'s `playAsWav`). */
  const [unsupported, setUnsupported] = useState(false);
  /** Someone played or sought: until then no line is "playing". */
  const [engaged, setEngaged] = useState(false);
  /** A seek asked for before the audio could take it, and whether to play after it. */
  const pending = useRef<{ ms: number; play: boolean } | null>(null);
  const rateRef = useRef(1);
  /** The page's policy refused to play a recording: not the format's fault. */
  const blocked = useRef(false);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onViolation = (e: SecurityPolicyViolationEvent) => {
      if (!isBlockedMedia(e)) return;
      blocked.current = true;
      setUnsupported(false);
      setError(PLAYBACK_BLOCKED);
    };
    document.addEventListener("securitypolicyviolation", onViolation);
    return () => document.removeEventListener("securitypolicyviolation", onViolation);
  }, []);

  const setTime = useCallback((ms: number) => {
    if (ms === time.current) return;
    time.current = ms;
    for (const fn of listeners.current) fn();
  }, []);
  const subscribe = useCallback((fn: () => void) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);
  const getTime = useCallback(() => time.current, []);

  const seek = useCallback(
    (ms: number, play = false) => {
      const a = audioRef.current;
      setEngaged(true);
      setTime(Math.max(0, ms));
      if (!a || a.readyState < 1) {
        pending.current = { ms, play };
        return;
      }
      a.currentTime = Math.max(0, ms / 1000);
      if (play) void a.play().catch(() => undefined);
    },
    [setTime],
  );

  const toggle = useCallback(() => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) void a.play().catch(() => undefined);
    else a.pause();
  }, []);

  const skip = useCallback(
    (deltaMs: number) => {
      const a = audioRef.current;
      if (!a) return;
      a.currentTime = Math.max(0, Math.min(a.duration || Infinity, a.currentTime + deltaMs / 1000));
      setTime(a.currentTime * 1000);
    },
    [setTime],
  );

  const setRate = useCallback((r: number) => {
    rateRef.current = r;
    setRateState(r);
    if (audioRef.current) audioRef.current.playbackRate = r;
  }, []);

  /** Props for the `<audio>` element. */
  const bind = useMemo(
    () => ({
      ref: audioRef,
      onTimeUpdate: (e: { currentTarget: HTMLAudioElement }) => setTime(e.currentTarget.currentTime * 1000),
      onSeeked: (e: { currentTarget: HTMLAudioElement }) => setTime(e.currentTarget.currentTime * 1000),
      onLoadedMetadata: (e: { currentTarget: HTMLAudioElement }) => {
        const a = e.currentTarget;
        if (Number.isFinite(a.duration)) setDurationMs(a.duration * 1000);
        a.playbackRate = rateRef.current;
        setError(null);
        setUnsupported(false);
        const p = pending.current;
        pending.current = null;
        if (p) {
          a.currentTime = p.ms / 1000;
          if (p.play) void a.play().catch(() => undefined);
        }
      },
      onDurationChange: (e: { currentTarget: HTMLAudioElement }) => {
        const d = e.currentTarget.duration;
        if (Number.isFinite(d)) setDurationMs(d * 1000);
      },
      onError: (e: { currentTarget: HTMLAudioElement }) => {
        const code = e.currentTarget.error?.code;
        setPlaying(false);
        // Refused by the page's policy (reported just before or after): converting the format won't help.
        if (blocked.current) {
          setUnsupported(false);
          setError(PLAYBACK_BLOCKED);
          return;
        }
        setUnsupported(code === 4);
        setError(
          code === 4
            ? "this browser cannot play this recording's format"
            : code === 2
              ? "the network stopped while reading it"
              : "the browser could not play it",
        );
      },
      onPlay: () => {
        setEngaged(true);
        setPlaying(true);
      },
      onPause: () => setPlaying(false),
      onEnded: () => setPlaying(false),
    }),
    [setTime],
  );

  return useMemo(
    () => ({ bind, subscribe, getTime, durationMs, playing, engaged, rate, error, unsupported, seek, toggle, skip, setRate }),
    [bind, subscribe, getTime, durationMs, playing, engaged, rate, error, unsupported, seek, toggle, skip, setRate],
  );
}

export type PlayerState = ReturnType<typeof usePlayer>;

/** The current time, ms; re-renders the caller on every tick. Only the player bar should use it. */
export function usePlayerTime(player: Pick<PlayerState, "subscribe" | "getTime">): number {
  return useSyncExternalStore(player.subscribe, player.getTime, player.getTime);
}

/** The index in `byStart` of the line being said; re-renders the caller only when it changes. */
export function usePlayingIndex(
  player: Pick<PlayerState, "subscribe" | "getTime">,
  byStart: readonly Pick<SegmentView, "startMs" | "endMs">[],
  enabled: boolean,
): number {
  const snapshot = useCallback(() => (enabled ? activeIndex(byStart, player.getTime()) : -1), [enabled, byStart, player]);
  return useSyncExternalStore(player.subscribe, snapshot, snapshot);
}
