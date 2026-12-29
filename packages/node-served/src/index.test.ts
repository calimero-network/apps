import { describe, expect, it } from "vitest";
import { isServedByNode, nodeBasename } from "./index";

const LABEL = "a".repeat(52);

describe("isServedByNode", () => {
  it("accepts a node's app host and the desktop's app origins", () => {
    for (const url of [
      `http://${LABEL}.localhost:2428/0.0.1/`,
      `https://${LABEL}.apps.example/0.0.1/`,
      "https://crm.hyperfeed.me/0.0.1/",
      `calimero-app://${LABEL}/0.0.1/`,
      `http://calimero-app.${LABEL}/0.0.1/`,
    ]) {
      expect(isServedByNode(new URL(url))).toBe(true);
    }
  });

  it("rejects every other origin", () => {
    for (const url of [
      "http://localhost:5173/",
      "https://mero-kv-store.vercel.app/",
      `http://${"a".repeat(51)}.localhost/`,
      `http://${"a".repeat(53)}.localhost/`,
      `http://${LABEL}/`,
      "https://hyperfeed.me/",
      "https://www.hyperfeed.me/apps",
      "https://crm.hyperfeed.me.evil.example/",
      `calimero-app://${"a".repeat(51)}/`,
      `http://calimero-app.${LABEL}.evil.example/`,
    ]) {
      expect(isServedByNode(new URL(url))).toBe(false);
    }
  });
});

describe("nodeBasename", () => {
  it("is the version prefix when served by a node", () => {
    for (const url of [
      `http://${LABEL}.localhost:2428/0.0.1/projects/1`,
      `calimero-app://${LABEL}/0.0.1/`,
      `http://calimero-app.${LABEL}/0.0.1`,
    ]) {
      expect(nodeBasename(new URL(url), "/")).toBe("/0.0.1/");
    }
  });

  it("is the dev base everywhere else", () => {
    expect(nodeBasename(new URL("http://localhost:5173/projects/1"), "/")).toBe("/");
  });
});
