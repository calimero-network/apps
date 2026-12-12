/**
 * The install tutorial's script: one scene per step, each {@link SCENE_MS}
 * long, with its caption and the cursor's path across the drawing. The
 * drawings live in `InstallTutorial.tsx`; positions here are percentages of
 * the stage (x across, y down), matching where the drawing puts its controls.
 */
import { EXTENSION_ZIP_NAME } from "./extensionZip";

export type TutorialBrowser = "chrome" | "brave";

export const SCENE_MS = 5_500;

export interface CursorPoint {
  /** When the cursor arrives, as a fraction of the scene. */
  t: number;
  x: number;
  y: number;
  /** A click once it arrives. */
  click?: boolean;
}

export interface Scene {
  id: "download" | "unzip" | "address" | "devmode" | "unpacked" | "pin" | "meet";
  title: string;
  caption: string;
  cursor: CursorPoint[];
  /** The control the scene is about: pulsed, and zoomed toward while the cursor gets there. */
  focus: { x: number; y: number; from: number; to: number };
  /** The moment shown as a still frame when motion is reduced. */
  still: number;
}

export function extensionsAddress(browser: TutorialBrowser): string {
  return `${browser}://extensions`;
}

export function browserLabel(browser: TutorialBrowser): string {
  return browser === "brave" ? "Brave" : "Chrome";
}

/** Where the drawings put the toolbar's controls. */
export const SPOT = {
  address: { x: 34, y: 15 },
  download: { x: 50, y: 58 },
  zip: { x: 42, y: 50 },
  toggle: { x: 91, y: 33 },
  loadUnpacked: { x: 10, y: 45 },
  folder: { x: 50, y: 56 },
  select: { x: 68, y: 86 },
  puzzle: { x: 88, y: 15 },
  pin: { x: 91, y: 40 },
  pinned: { x: 82, y: 15 },
  record: { x: 79, y: 60 },
} as const;

export function scenes(browser: TutorialBrowser): Scene[] {
  const address = extensionsAddress(browser);
  return [
    {
      id: "download",
      title: "Download the extension",
      caption: `Click Download the extension to get ${EXTENSION_ZIP_NAME}.`,
      cursor: [
        { t: 0, x: 78, y: 88 },
        { t: 0.38, ...SPOT.download, click: true },
        { t: 0.9, x: 64, y: 74 },
      ],
      focus: { ...SPOT.download, from: 0.2, to: 0.55 },
      still: 0.7,
    },
    {
      id: "unzip",
      title: "Unzip it",
      caption: "Open the zip to unzip it. On Windows, right-click it and choose Extract All.",
      cursor: [
        { t: 0, x: 70, y: 84 },
        { t: 0.3, ...SPOT.zip, click: true },
        { t: 0.36, ...SPOT.zip, click: true },
        { t: 0.85, x: 58, y: 70 },
      ],
      focus: { ...SPOT.zip, from: 0.15, to: 0.5 },
      still: 0.75,
    },
    {
      id: "address",
      title: `Open ${address}`,
      caption: `In a new tab, type ${address} and press Enter.`,
      cursor: [
        { t: 0, x: 60, y: 60 },
        { t: 0.18, ...SPOT.address, click: true },
        { t: 0.9, x: 40, y: 34 },
      ],
      focus: { ...SPOT.address, from: 0.15, to: 0.75 },
      still: 0.66,
    },
    {
      id: "devmode",
      title: "Turn on Developer mode",
      caption: "Turn on Developer mode, at the top right.",
      cursor: [
        { t: 0, x: 50, y: 70 },
        { t: 0.4, ...SPOT.toggle, click: true },
        { t: 0.9, x: 72, y: 62 },
      ],
      focus: { ...SPOT.toggle, from: 0.2, to: 0.6 },
      still: 0.7,
    },
    {
      id: "unpacked",
      title: "Load unpacked",
      caption: "Click Load unpacked and choose the sylence folder.",
      cursor: [
        { t: 0, x: 40, y: 70 },
        { t: 0.22, ...SPOT.loadUnpacked, click: true },
        { t: 0.48, ...SPOT.folder, click: true },
        { t: 0.68, ...SPOT.select, click: true },
        { t: 0.95, x: 60, y: 90 },
      ],
      focus: { ...SPOT.loadUnpacked, from: 0.08, to: 0.3 },
      still: 0.6,
    },
    {
      id: "pin",
      title: "Pin Sylence",
      caption: "Open the puzzle-piece menu and pin Sylence.",
      cursor: [
        { t: 0, x: 60, y: 60 },
        { t: 0.25, ...SPOT.puzzle, click: true },
        { t: 0.55, ...SPOT.pin, click: true },
        { t: 0.9, x: 70, y: 56 },
      ],
      focus: { ...SPOT.pin, from: 0.35, to: 0.7 },
      still: 0.64,
    },
    {
      id: "meet",
      title: "Record your call",
      caption: "On your call, click Sylence and press Record meeting.",
      cursor: [
        { t: 0, x: 50, y: 70 },
        { t: 0.25, ...SPOT.pinned, click: true },
        { t: 0.6, ...SPOT.record, click: true },
        { t: 0.95, x: 60, y: 82 },
      ],
      focus: { ...SPOT.record, from: 0.4, to: 0.8 },
      still: 0.8,
    },
  ];
}

const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

/** How long a click's ripple shows, as a fraction of the scene. */
const CLICK_SPAN = 0.07;

/** The cursor at `p` (0–1 through the scene), and whether it is mid-click. */
export function cursorAt(path: CursorPoint[], p: number): { x: number; y: number; clicking: boolean } {
  let i = 0;
  while (i < path.length - 1 && path[i + 1]!.t <= p) i++;
  const a = path[i]!;
  const b = path[i + 1];
  const clicking = path.some((pt) => pt.click && p >= pt.t && p < pt.t + CLICK_SPAN);
  if (!b) return { x: a.x, y: a.y, clicking };
  // Leave a beat after a click before moving on.
  const start = a.click ? a.t + CLICK_SPAN : a.t;
  const k = p <= start ? 0 : Math.min(1, (p - start) / (b.t - start));
  const e = ease(k);
  return { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e, clicking };
}

/** `m:ss`, for the player's clock. */
export function clock(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
