import { describe, expect, it, vi } from "vitest";
import { openMic, pickMic } from "./mic";

const mic = (deviceId: string, label: string) => ({ deviceId, label, kind: "audioinput" as const });

describe("pickMic", () => {
  it("prefers the laptop's own microphone over a phone that is the system default", () => {
    const devices = [
      mic("default", "Default - Eve's iPhone Microphone"),
      mic("phone", "Eve's iPhone Microphone"),
      mic("usb", "Yeti Stereo Microphone"),
      mic("mac", "MacBook Pro Microphone (Built-in)"),
    ];
    expect(pickMic(devices)?.deviceId).toBe("mac");
  });

  it("takes an external microphone over a phone when there is no built-in one", () => {
    expect(pickMic([mic("phone", "iPhone Microphone"), mic("usb", "USB Audio Device")])?.deviceId).toBe("usb");
  });

  it("uses a phone only when it is the only microphone", () => {
    expect(pickMic([mic("phone", "iPhone Microphone")])?.deviceId).toBe("phone");
  });

  it("knows Windows and Linux built-in names", () => {
    expect(pickMic([mic("usb", "Headset (Jabra)"), mic("arr", "Microphone Array (Realtek Audio)")])?.deviceId).toBe("arr");
    expect(pickMic([mic("usb", "Headset"), mic("int", "Internal Microphone")])?.deviceId).toBe("int");
  });

  it("leaves it to the browser without labels (no permission yet) or microphones", () => {
    expect(pickMic([mic("x", "")])).toBeNull();
    expect(pickMic([{ deviceId: "cam", label: "FaceTime HD Camera", kind: "videoinput" }])).toBeNull();
  });
});

describe("openMic", () => {
  it("opens the chosen device, and the default one if that fails", async () => {
    const stream = {} as MediaStream;
    const getUserMedia = vi.fn().mockRejectedValueOnce(new Error("gone")).mockResolvedValueOnce(stream);
    const media = { enumerateDevices: async () => [mic("mac", "Built-in Microphone")] as MediaDeviceInfo[], getUserMedia };
    expect(await openMic({ echoCancellation: true }, media)).toBe(stream);
    expect(getUserMedia.mock.calls[0]?.[0]).toEqual({ audio: { echoCancellation: true, deviceId: { exact: "mac" } } });
    expect(getUserMedia.mock.calls[1]?.[0]).toEqual({ audio: { echoCancellation: true } });
  });
});
