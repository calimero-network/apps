import { describe, expect, it } from "vitest";
import { b64ToBytes, b64url, bytesToB64, fromHex, planFiles, presenceHex, presenceValue, size, toHex } from "./util";

describe("encodings", () => {
  it("round-trips hex and base64", () => {
    const bytes = Uint8Array.from([0, 1, 127, 128, 255]);
    expect(toHex(bytes)).toBe("00017f80ff");
    expect(Array.from(fromHex("00017F80ff"))).toEqual(Array.from(bytes));
    expect(Array.from(b64ToBytes(bytesToB64(bytes)))).toEqual(Array.from(bytes));
  });

  it("writes the args header as base64url without padding", () => {
    expect(b64url(JSON.stringify({ name: "a.pdf" }))).toBe("eyJuYW1lIjoiYS5wZGYifQ");
    expect(b64url("??>")).not.toMatch(/[+/=]/);
  });

  it("encodes presence as JSON hex, and reads it back", () => {
    const state = { conv: "3", writing: "note" };
    expect(presenceValue(presenceHex(state))).toEqual(state);
    expect(presenceHex(null)).toBeNull();
    expect(presenceValue("zz")).toBeNull();
    expect(presenceValue(null)).toBeNull();
  });

  it("formats sizes", () => {
    expect([size(512), size(3 * 1024), size(1.4 * 1048576)]).toEqual(["512 B", "3 KB", "1.4 MB"]);
  });
});

describe("planFiles", () => {
  it("sends small files inline and large ones in pieces", () => {
    expect(planFiles([1000, 600 * 1024, 2000])).toEqual({ inline: [0, 2], pieces: [1] });
  });

  it("moves to pieces once the inline total would pass 256 KiB", () => {
    expect(planFiles([150 * 1024, 150 * 1024])).toEqual({ inline: [0], pieces: [1] });
  });

  it("refuses more than five files, or one over 10 MB", () => {
    expect(() => planFiles([1, 1, 1, 1, 1, 1])).toThrow("At most 5 files");
    expect(() => planFiles([1, 11 * 1024 * 1024])).toThrow("File 2 is over 10 MB");
  });
});
