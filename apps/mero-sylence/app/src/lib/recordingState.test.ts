import { describe, expect, it } from "vitest";
import { AUDIO_PENDING_MS, audioPending } from "./recordingState";

const now = Date.parse("2026-12-03T12:00:00Z");
const endedAgo = (ms: number) => String(now - ms);
const call = { audio: null, live: false, platform: "meet", endedAt: endedAgo(30_000) };

describe("a recording still on its way", () => {
  it("is pending for a recorded call that just ended without audio", () => {
    expect(audioPending(call, now)).toBe(true);
  });

  it("is not pending once the audio is there, while live, for an uploaded file, or long after", () => {
    expect(audioPending({ ...call, audio: { blob: "b", mime: "audio/mp4", size: 1, durationMs: 1 } }, now)).toBe(false);
    expect(audioPending({ ...call, live: true }, now)).toBe(false);
    expect(audioPending({ ...call, platform: "upload" }, now)).toBe(false);
    expect(audioPending({ ...call, endedAt: endedAgo(AUDIO_PENDING_MS + 1) }, now)).toBe(false);
    expect(audioPending({ ...call, endedAt: "0" }, now)).toBe(false);
    // A nanosecond clock reads the same.
    expect(audioPending({ ...call, endedAt: String((now - 30_000) * 1_000_000) }, now)).toBe(true);
  });
});
