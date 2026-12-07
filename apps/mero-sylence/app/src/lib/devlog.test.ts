import { afterEach, describe, expect, it } from "vitest";
import { DEVLOG_MAX, clearDevlog, describeError, entries, meetingOf, record, scrub, track } from "./devlog";

afterEach(clearDevlog);

describe("developer logs", () => {
  it("keeps a request's method, call, time and outcome, never its arguments or answer", async () => {
    await track("call", "attachAudio", "ab12", async () => ({ secret: "the transcript" }), { parts: 2 });
    await expect(
      track("view", "audio", "ab12", async () => {
        throw Object.assign(new Error('no such stream for "Weekly sync"'), { status: 404, code: "NOT_FOUND" });
      }),
    ).rejects.toThrow();
    const [ok, failed] = entries();
    expect(ok).toMatchObject({ kind: "call", name: "attachAudio", meeting: "ab12", ok: true, detail: { parts: 2 } });
    expect(typeof ok!.ms).toBe("number");
    expect(failed).toMatchObject({ kind: "view", name: "audio", ok: false, status: 404, code: "NOT_FOUND", error: "no such stream for …" });
    expect(JSON.stringify(entries())).not.toMatch(/transcript|Weekly sync/);
  });

  it("scrubs quoted text, links, emails, long ids and numbers out of errors", () => {
    expect(scrub('the model answered 400: {"error":"Ann said hi"} at https://x.example/v1?k=1 for ann@example.com')).toBe(
      "the model answered 400: {…:…} at <url> for <email>",
    );
    expect(scrub("token pl_TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT and 12345678")).toBe("token <id> and <n>");
    expect(scrub("x".repeat(400)).length).toBeLessThanOrEqual(160);
    expect(describeError(Object.assign(new Error("Refused"), { appCode: "Refused" }))).toEqual({ code: "Refused", error: "Refused" });
  });

  it("names a call only by its random id", () => {
    expect(meetingOf({ meetingId: "0a1b2c" })).toBe("0a1b2c");
    expect(meetingOf({ meetingId: "Weekly sync" })).toBeUndefined();
    expect(meetingOf(null)).toBeUndefined();
  });

  it("keeps the latest entries only", () => {
    for (let i = 0; i < DEVLOG_MAX + 10; i++) record({ kind: "event", name: `e${i}`, ok: true });
    const all = entries();
    expect(all).toHaveLength(DEVLOG_MAX);
    expect(all[0]!.name).toBe("e10");
  });
});
