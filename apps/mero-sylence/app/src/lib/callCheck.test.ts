import { describe, expect, it } from "vitest";
import { checkCall, devReport } from "./callCheck";
import type { DevEntry } from "./devlog";

const base = { id: "ab12", live: false, endedAt: "1", segments: 40, words: 900, durationMs: 600_000, audio: { blob: "b0", more: ["b1"], mime: "audio/webm", size: 18_700_000, durationMs: 590_000 } };
const at = "2026-12-05T10:00:00Z";

describe("saved correctly?", () => {
  it("is all green for an ended call with every line, a whole recording that plays and no failed request", () => {
    const checks = checkCall(base, 40, { url: "blob:x", loading: false, error: null }, []);
    expect(checks.map((c) => [c.id, c.status])).toEqual([
      ["ended", "ok"],
      ["transcript", "ok"],
      ["audio", "ok"],
      ["length", "ok"],
      ["plays", "ok"],
      ["requests", "ok"],
    ]);
    expect(checks.find((c) => c.id === "audio")!.note).toBe("18.7 MB in 2 parts, audio/webm.");
  });

  it("says what's wrong: no lines, an empty recording, lengths apart, a failed stream and failed requests", () => {
    const log: DevEntry[] = [{ at, kind: "upload", name: "audioPart", meeting: "ab12", ok: false, status: 413 }];
    const checks = checkCall({ ...base, segments: 0, audio: { ...base.audio, size: 0, durationMs: 60_000 } }, 0, { url: null, loading: false, error: "x" }, log);
    const by = Object.fromEntries(checks.map((c) => [c.id, c.status]));
    expect(by).toMatchObject({ transcript: "fail", audio: "fail", length: "warn", plays: "fail", requests: "fail" });
    expect(checkCall({ ...base, live: true, audio: null }, 40, null, []).map((c) => [c.id, c.status])).toEqual([
      ["ended", "warn"],
      ["transcript", "ok"],
      ["audio", "warn"],
      ["requests", "ok"],
    ]);
  });

  it("counts only the call's failed requests, not this page's own earlier checks", () => {
    const log: DevEntry[] = [
      { at, kind: "check", name: "saved correctly", meeting: "ab12", ok: false, code: "requests" },
      { at, kind: "call", name: "attachAudio", meeting: "ab12", ok: false, status: 422, code: "Refused" },
    ];
    expect(checkCall(base, 40, null, log).find((c) => c.id === "requests")!.note).toBe("1 failed; see the log below.");
    expect(checkCall(base, 40, null, log.slice(0, 1)).find((c) => c.id === "requests")!.status).toBe("ok");
  });

  it("says in plain words what each failed check means", () => {
    const log: DevEntry[] = [
      { at, kind: "call", name: "attachAudio", meeting: "ab12", ok: false },
      { at, kind: "upload", name: "audioPart", meeting: "ab12", ok: false },
    ];
    const checks = checkCall({ ...base, segments: 0, audio: { ...base.audio, size: 0 } }, 0, { url: null, loading: false, error: "x" }, log);
    expect(checks.flatMap((c) => (c.status === "fail" ? [c.problem] : []))).toEqual([
      "no transcript lines were saved",
      "the recording was saved empty",
      "the recording does not play back",
      "2 requests failed: see Get developer logs",
    ]);
    expect(checkCall(base, 40, null, log.slice(0, 1)).find((c) => c.id === "requests")).toMatchObject({ problem: "a request failed: see Get developer logs" });
  });

  it("builds a report with the call's shape and its log, and nothing private", () => {
    const log: DevEntry[] = [
      { at, kind: "call", name: "endMeeting", meeting: "ab12", ok: true, ms: 40 },
      { at, kind: "view", name: "listMeetings", ok: false, status: 503 },
    ];
    const r = devReport({ ...base, title: "Weekly sync with Ann", summary: "Ann agreed" } as never, [], "/0.0.14/", log);
    expect(r.call).toEqual({ id: "ab12", live: false, segments: 40, words: 900, durationMs: 600_000, audio: { size: 18_700_000, parts: 2, mime: "audio/webm", durationMs: 590_000 } });
    expect(r.log).toHaveLength(1);
    expect(r.otherFailures).toEqual([log[1]]);
    expect(JSON.stringify(r)).not.toMatch(/Weekly sync|Ann/);
  });
});
