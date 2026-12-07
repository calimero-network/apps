import { describe, expect, it } from "vitest";
import { chosenTier, describeDevice, describeTime, recommendTier, uploadPlan, type DeviceInfo, type UploadPlan } from "./device";

const strong: DeviceInfo = {
  webgpu: true,
  maxBufferSize: 4 * 2 ** 30,
  memoryGb: 8,
  cores: 10,
  chromeOS: false,
  mobile: false,
  gpu: "apple · metal-3",
  cached: [],
};

type Ok = Extract<UploadPlan, { ok: true }>;
const ok = (p: UploadPlan): Ok => {
  if (!p.ok) throw new Error(p.reason);
  return p;
};
const option = (p: UploadPlan, id: string) => ok(p).options.find((o) => o.id === id)!;

describe("uploadPlan", () => {
  it("offers every speech model, best first, with size and whether it is downloaded", () => {
    const plan = ok(uploadPlan({ ...strong, cached: ["balanced"] }));
    expect(plan.options.map((o) => o.id)).toEqual(["best", "balanced", "light", "ultralight"]);
    expect(option(plan, "best")).toMatchObject({ name: "Whisper large-v3 turbo", sizeMb: 1467, cached: false, blocked: null, warning: null, speed: "fast" });
    expect(option(plan, "balanced")).toMatchObject({ cached: true, blocked: null });
  });

  it("recommends the big model on a Mac whose browser reports 4 GB: memory is a weak hint", () => {
    const mac = { ...strong, memoryGb: 4 };
    expect(ok(uploadPlan(mac)).recommended).toBe("best");
    expect(option(uploadPlan(mac), "best")).toMatchObject({ blocked: null, warning: null, speed: "fast" });
  });

  it("unknown counts as small for the recommendation, never for what is offered", () => {
    for (const d of [{ ...strong, cores: 0 }, { ...strong, maxBufferSize: 0 }, { ...strong, cores: 4 }]) {
      const plan = uploadPlan(d);
      expect(ok(plan).recommended).toBe("balanced");
      expect(option(plan, "best")).toMatchObject({ blocked: null, warning: "May be slow on this device.", speed: "slow" });
    }
  });

  it("blocks the big model only without WebGPU", () => {
    const plan = uploadPlan({ ...strong, webgpu: false, gpu: null });
    expect(option(plan, "best").blocked).toMatch(/Needs WebGPU/);
    expect(ok(plan).recommended).toBe("balanced");
  });

  it("warns, not blocks, for small GPU buffers and a Chromebook", () => {
    expect(option(uploadPlan({ ...strong, maxBufferSize: 256 * 2 ** 20 }), "best")).toMatchObject({ blocked: null, warning: expect.stringMatching(/may not hold it/) });
    const chromebook = uploadPlan({ ...strong, chromeOS: true });
    expect(option(chromebook, "best")).toMatchObject({ blocked: null, warning: expect.stringMatching(/Chromebook/) });
    expect(ok(chromebook).recommended).toBe("light");
  });

  it("offers the English-only models only for English", () => {
    expect(option(uploadPlan(strong, "de"), "light").blocked).toMatch(/English only/);
    expect(option(uploadPlan(strong, ""), "ultralight").blocked).toMatch(/English only/);
    expect(option(uploadPlan(strong, "en"), "light").blocked).toBeNull();
  });

  it("recommends a light model for a small machine, by language", () => {
    const small = { ...strong, webgpu: false, cores: 2, memoryGb: 2 };
    expect(recommendTier(small, "en")).toBe("ultralight");
    expect(recommendTier({ ...small, cores: 3 }, "en")).toBe("light");
    expect(recommendTier(small, "fr")).toBe("balanced");
    expect(option(uploadPlan(small), "balanced").warning).toBe("May be slow on this device.");
  });

  it("refuses only phones and tablets", () => {
    expect(uploadPlan({ ...strong, mobile: true })).toMatchObject({ ok: false });
    expect(uploadPlan({ ...strong, memoryGb: 2, cores: 2 })).toMatchObject({ ok: true });
    expect(uploadPlan({ ...strong, webgpu: false, memoryGb: 0, cores: 0 })).toMatchObject({ ok: true, recommended: "balanced" });
  });
});

describe("chosenTier", () => {
  it("keeps a choice that can run here, else the recommendation", () => {
    expect(chosenTier(ok(uploadPlan(strong)), "light")).toBe("light");
    expect(chosenTier(ok(uploadPlan(strong, "de")), "light")).toBe("best");
    expect(chosenTier(ok(uploadPlan({ ...strong, webgpu: false })), "best")).toBe("balanced");
    expect(chosenTier(ok(uploadPlan(strong)), null)).toBe("best");
  });
});

describe("describeDevice", () => {
  it("names what the browser gave, WebGPU by name", () => {
    expect(describeDevice(strong)).toBe("10 cores · WebGPU · apple · metal-3 · 8 GB+ memory");
    expect(describeDevice({ ...strong, gpu: null, memoryGb: 4 })).toBe("10 cores · WebGPU · 4 GB+ memory");
    expect(describeDevice({ ...strong, webgpu: false, memoryGb: 4, cores: 4, chromeOS: true })).toBe("4 cores · no WebGPU · 4 GB+ memory · ChromeOS");
  });

  it("says roughly how long an hour of audio takes", () => {
    expect(describeTime([5, 10])).toBe("about 5–10 min per hour of audio");
    expect(describeTime([20, 60])).toBe("about 20 min–1 h per hour of audio");
  });
});
