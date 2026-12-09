import { vi } from "vitest";
import { withRoutes } from "@calimero-apps/connect/testing";

import type { AppEvent } from "../generated/client";
import { sylenceClient } from "../sylenceApi";
import { AUDIO_PART_BYTES, type EventListener, type Workspace } from "../useWorkspace";

/** A contract method's fake: its ABI arguments in, its wire answer out (or a throw). */
export type Handler = (args: Record<string, unknown>) => unknown;

/**
 * A workspace over the real `MeroSylenceClient`, on a fake transport that
 * answers each contract method from `handlers` (by its ABI name). Every call
 * and view is recorded in `sent`. `emit` delivers an app event to whatever
 * subscribed, as the node's stream would.
 */
export function fakeWorkspace(handlers: Record<string, Handler>, app = "app-sylence-1") {
  const sent: { method: string; args: Record<string, unknown> }[] = [];
  const answer = async (_app: string, method: string, args: Record<string, unknown> = {}) => {
    sent.push({ method, args });
    const handler = handlers[method];
    if (!handler) throw new Error(`no fake for ${method}`);
    return { index: 1, result: await handler(args), events: [] };
  };
  const call = vi.fn(answer);
  const view = vi.fn(answer);
  const client = sylenceClient(withRoutes({ call, view }), app);
  const listeners = new Set<EventListener>();
  /** The recordings sent, by meeting id. */
  const stored = new Map<string, Uint8Array>();
  const workspace: Workspace = {
    client,
    version: 0,
    act: async (fn) => fn(client),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    blobs: {
      appId: app,
      // As the real one: the parts go up (here: kept by meeting), then `attachAudio` names them.
      upload: vi.fn(async (meetingId: string, bytes: Uint8Array, mime: string, durationMs: number) => {
        stored.set(meetingId, bytes.slice());
        const parts = Math.max(1, Math.ceil(bytes.byteLength / AUDIO_PART_BYTES));
        const m = await client.attachAudio({ meetingId, parts, mime, durationMs });
        return m?.audio ?? { blob: String(stored.size).padStart(64, "0"), mime, size: bytes.byteLength, durationMs };
      }),
      download: vi.fn(async (meetingId: string) => {
        const bytes = stored.get(meetingId);
        if (!bytes) throw new Error("this meeting has no recording");
        return bytes.slice().buffer as ArrayBuffer;
      }),
    },
  };
  const emit = (event: AppEvent) => {
    for (const fn of listeners) fn(event);
  };
  return { workspace, sent, call, view, emit, stored };
}

/** A meeting as the contract answers it, with `over` laid on top. */
export function meeting(over: Partial<import("../sylenceApi").MeetingView> = {}): import("../sylenceApi").MeetingView {
  return {
    id: "aa11",
    title: "Weekly sync",
    platform: "meet",
    url: "https://meet.google.com/abc-defg-hij",
    model: "whisper-large-v3-turbo",
    language: "en",
    recorder: "bob",
    startedAt: String(Date.UTC(2026, 10, 23, 13, 5)),
    endedAt: String(Date.UTC(2026, 10, 23, 13, 35)),
    durationMs: 1_800_000,
    summary: "",
    segments: 2,
    words: 9,
    nextSeq: 2,
    revised: false,
    live: false,
    openActions: 1,
    audio: null,
    speakerNames: [],
    speakers: [],
    notified: false,
    ...over,
  };
}
