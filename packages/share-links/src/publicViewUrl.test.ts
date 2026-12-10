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

  it("encodes the method so it cannot change the route", () => {
    expect(publicViewUrl("https://n", "a", "x?args=1/../b", {})).toBe(
      "https://n/apps/a/public/x%3Fargs%3D1%2F..%2Fb?args=%7B%7D",
    );
  });

  it("sends no arguments as an empty object", () => {
    expect(publicViewUrl("https://n", "a", "m", undefined)).toBe("https://n/apps/a/public/m?args=%7B%7D");
  });
});
