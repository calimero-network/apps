import { describe, expect, it } from "vitest";
import { carePill } from "./theme";

const ai = (over = {}) => ({ on: true, available: true, error: "", ...over });

describe("the header's pill", () => {
  it("is not red on a feed whose recommendations work without an agent", () => {
    expect(carePill(false, "", ai())).toMatchObject({ label: "Recommendations on", tone: "pill-good" });
  });

  it("says when recommendations are off, or fail and why", () => {
    expect(carePill(false, "", ai({ on: false }))).toMatchObject({ label: "Recommendations off", tone: "" });
    const failing = carePill(false, "", ai({ error: "the model took too long" }));
    expect(failing).toMatchObject({ label: "Recommendations failing", tone: "pill-wait" });
    expect(failing.title).toContain("the model took too long");
  });

  it("is red only when nothing can look after the feed", () => {
    expect(carePill(false, "", ai({ available: false }))).toMatchObject({ label: "No agent connected", tone: "pill-bad" });
    expect(carePill(false, "", null).tone).toBe("pill-bad");
  });

  it("puts a pause first, then a live agent", () => {
    expect(carePill(true, "agent@studio", ai()).label).toBe("Agent paused");
    expect(carePill(false, "agent@studio", ai())).toMatchObject({ label: "Agent live", title: "agent@studio" });
  });
});
