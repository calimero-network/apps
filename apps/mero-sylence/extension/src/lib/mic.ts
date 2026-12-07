/**
 * Which microphone a recording uses. The system default can be a phone (macOS
 * Continuity hands an iPhone's mic to the Mac), so Sylence chooses itself:
 * the laptop's own microphone first, then an external one (USB, headset),
 * and a phone only when nothing else is there.
 */

type Device = Pick<MediaDeviceInfo, "deviceId" | "kind" | "label">;

const PHONE = /iphone|ipad|continuity|android|pixel|galaxy/i;
const BUILT_IN = /built-?in|internal|integrated|macbook|imac|microphone array/i;

/** 3 the laptop's own, 2 external, 1 a phone. */
export function micRank(label: string): number {
  if (PHONE.test(label)) return 1;
  if (BUILT_IN.test(label)) return 3;
  return 2;
}

/**
 * The microphone to open, or `null` to let the browser use its default (no
 * microphones listed, or no labels yet because permission isn't granted).
 * Chrome's "default" and "communications" entries repeat a real device, so
 * they are skipped; on a tie the order the system lists them in wins.
 */
export function pickMic(devices: readonly Device[]): Device | null {
  const mics = devices.filter((d) => d.kind === "audioinput" && d.label && d.deviceId !== "default" && d.deviceId !== "communications");
  let best: Device | null = null;
  for (const d of mics) if (!best || micRank(d.label) > micRank(best.label)) best = d;
  return best;
}

/** Opens the chosen microphone with `constraints`; falls back to the default one if that fails. */
export async function openMic(
  constraints: MediaTrackConstraints,
  media: Pick<MediaDevices, "enumerateDevices" | "getUserMedia"> = navigator.mediaDevices,
): Promise<MediaStream> {
  const devices = await Promise.resolve()
    .then(() => media.enumerateDevices())
    .catch(() => []);
  const chosen = pickMic(devices);
  if (chosen) {
    try {
      return await media.getUserMedia({ audio: { ...constraints, deviceId: { exact: chosen.deviceId } } });
    } catch {
      // Unplugged between listing and opening: the default one below.
    }
  }
  return media.getUserMedia({ audio: constraints });
}
