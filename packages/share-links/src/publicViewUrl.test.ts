import { describe, expect, it } from "vitest";
import { publicViewUrl } from "./publicViewUrl";

describe("publicViewUrl", () => {
  it("puts the arguments in the query string, encoded", () => {
    expect(publicViewUrl("https://node.example", "app 1", "getShared", { token: "a.b" })).toBe(
      `https://node.example/apps/app%201/public/getShared?args=${encodeURIComponent('{"token":"a.b"}')}`,
    );
  });

  it("drops trailing slashes of the node url", () => {
    expect(publicViewUrl("https://node.example//", "a", "getShared", {})).toBe(
      "https://node.example/apps/a/public/getShared?args=%7B%7D",
    );
  });
});
