import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEV_EXTENSION_ID, EXTENSION_IDS, captureSignInIntent, extensionId, memoryStorage, nativeApproveCallback, nativeCallback } from "./native";

describe("the extension's callbacks", () => {
  it("are URLs on the extension's chromiumapp.org origin", () => {
    expect(nativeCallback(DEV_EXTENSION_ID)).toBe("https://ljpjgindjakdpmbpjdcpadihhnaemocf.chromiumapp.org/signed-in");
    expect(nativeApproveCallback(DEV_EXTENSION_ID)).toBe("https://ljpjgindjakdpmbpjdcpadihhnaemocf.chromiumapp.org/approved");
  });

  it("go to the listed id the extension gave, never another", async () => {
    const store = "kbcdaamhachiaddmfnmhegpaiinonaho";
    const s = memoryStorage();
    captureSignInIntent({ hash: `#native-sign-in&state=s&key=k&ext=${store}` }, s as unknown as Storage);
    expect(await extensionId(s, null)).toBe(store);
    captureSignInIntent({ hash: "#native-sign-in&state=s&key=k&ext=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, s as unknown as Storage);
    expect(await extensionId(s, null)).toBe(DEV_EXTENSION_ID);
  });

  it("without an id, go to the first listed build installed", async () => {
    const s = memoryStorage();
    expect(await extensionId(s, async (id) => id === DEV_EXTENSION_ID)).toBe(DEV_EXTENSION_ID);
    expect(await extensionId(s, async () => true)).toBe(EXTENSION_IDS[0]);
    expect(await extensionId(s, async () => false)).toBe(DEV_EXTENSION_ID);
  });

  it("name the id the extension's manifest key pins", () => {
    const pinned = resolve(__dirname, "../../extension/extension-id.txt");
    let id: string | null = null;
    try {
      id = readFileSync(pinned, "utf8").trim();
    } catch {
      /* the extension is not in this checkout */
    }
    if (id !== null) expect(DEV_EXTENSION_ID).toBe(id);
  });
});

describe("memoryStorage", () => {
  it("keeps values for the page only", () => {
    const s = memoryStorage();
    expect(s.getItem("k")).toBeNull();
    s.setItem("k", "v");
    expect(s.getItem("k")).toBe("v");
    s.removeItem("k");
    expect(s.getItem("k")).toBeNull();
  });
});
