/**
 * The review loader's drawing: four voice/AI pieces played one after another
 * (voice ring → waveform → tokens → scan), each fading in, playing and fading
 * out before the next starts. Pure functions over a 2D context, so they can be
 * tested without a browser.
 */

/** The pieces, in the order they play. */
export const LENS_PIECES = ["voice-ring", "waveform", "tokens", "scan"] as const;
export type LensPiece = (typeof LENS_PIECES)[number];

/** Seconds each piece holds the stage. */
export const LENS_SLOT_S = 4.5;
/** Share of a slot spent fading in, and again fading out. */
export const LENS_FADE = 0.12;

/** FNV-1a: a 32-bit hash of a string. */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: a small seeded PRNG returning [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface LensToken {
  angle: number;
  speed: number;
  offset: number;
  length: number;
  accent: boolean;
}

export interface LensParams {
  /** Bars per half of the voice ring (24–48). */
  bars: number;
  /** Every `sym`-th bar is drawn in the accent (5–12). */
  sym: number;
  phases: [number, number, number];
  wavePhases: [number, number, number];
  tokens: LensToken[];
  /** Per-bar loudness of the scanned call, 0–1. */
  scan: number[];
}

const TAU = Math.PI * 2;
const TOKEN_COUNT = 28;
const SCAN_BARS = 56;

/** The details a seed decides; the order of the pieces never changes. */
export function lensParams(seed: string): LensParams {
  const rand = mulberry32(hashSeed(seed));
  const bars = 24 + Math.floor(rand() * 25);
  const sym = 5 + Math.floor(rand() * 8);
  const phases: [number, number, number] = [rand() * TAU, rand() * TAU, rand() * TAU];
  const wavePhases: [number, number, number] = [rand() * TAU, rand() * TAU, rand() * TAU];
  const tokens = Array.from({ length: TOKEN_COUNT }, () => ({
    angle: rand() * TAU,
    speed: 0.18 + rand() * 0.22,
    offset: rand(),
    length: 0.03 + rand() * 0.05,
    accent: rand() < 0.3,
  }));
  const scan = Array.from({ length: SCAN_BARS }, (_, i) => {
    const envelope = 0.35 + 0.65 * Math.sin((Math.PI * (i + 0.5)) / SCAN_BARS);
    return Math.min(1, envelope * (0.3 + 0.7 * rand()));
  });
  return { bars, sym, phases, wavePhases, tokens, scan };
}

/** Smooth noise in [0, 1] from three sines. */
export function nz(x: number, t: number, p: readonly [number, number, number]): number {
  return 0.5 + 0.5 * (Math.sin(x * 1.3 + t * 1.1 + p[0]) * 0.5 + Math.sin(x * 2.7 - t * 1.7 + p[1]) * 0.3 + Math.sin(x * 5.1 + t * 0.6 + p[2]) * 0.2);
}

const smooth = (x: number) => x * x * (3 - 2 * x);

/** Which piece is on at `t` seconds, how far through its slot (0–1), and its opacity. */
export function lensStage(t: number, slot = LENS_SLOT_S): { piece: LensPiece; index: number; progress: number; alpha: number } {
  const cycle = slot * LENS_PIECES.length;
  const at = ((t % cycle) + cycle) % cycle;
  const index = Math.min(LENS_PIECES.length - 1, Math.floor(at / slot));
  const progress = (at - index * slot) / slot;
  const edge = progress < LENS_FADE ? progress / LENS_FADE : progress > 1 - LENS_FADE ? (1 - progress) / LENS_FADE : 1;
  return { piece: LENS_PIECES[index]!, index, progress, alpha: smooth(Math.max(0, Math.min(1, edge))) };
}

/** Each piece's opacity at `t`, in play order: never more than one above zero. */
export function lensAlphas(t: number, slot = LENS_SLOT_S): number[] {
  const { index, alpha } = lensStage(t, slot);
  return LENS_PIECES.map((_, i) => (i === index ? alpha : 0));
}

export interface LensColors {
  ink: string;
  accent: string;
  line: string;
}

function stroke(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function voiceRing(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, p: LensParams, c: LensColors) {
  const m = Math.min(w, h);
  const cx = w / 2;
  const cy = h / 2;
  const r = 0.2 * m;
  const n = p.bars * 2;
  ctx.lineCap = "round";
  ctx.lineWidth = Math.max(1, m * 0.014);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU - Math.PI / 2;
    const len = m * (0.04 + 0.16 * nz(Math.sin((a * p.sym) / 2) * 2, t * 1.4, p.phases));
    ctx.strokeStyle = i % p.sym === 0 ? c.accent : c.ink;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    stroke(ctx, cx + cos * r, cy + sin * r, cx + cos * (r + len), cy + sin * (r + len));
  }
}

function waveform(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, p: LensParams, c: LensColors) {
  const m = Math.min(w, h);
  const cy = h / 2;
  const steps = 64;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const base = ctx.globalAlpha;
  for (const k of [0, 2, 1]) {
    const middle = k === 1;
    ctx.strokeStyle = middle ? c.accent : c.ink;
    ctx.globalAlpha = base * (middle ? 1 : 0.55);
    ctx.lineWidth = Math.max(1, m * (middle ? 0.035 : 0.018));
    ctx.beginPath();
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const y = cy + Math.sin(Math.PI * u) * h * 0.28 * Math.sin(u * (6 + 3 * k) + t * (1.8 + 0.5 * k) + p.wavePhases[k]!) * nz(u * 3, t + k, p.phases);
      const x = w * (0.08 + 0.84 * u);
      if (s === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = base;
}

function tokens(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, p: LensParams, c: LensColors) {
  const m = Math.min(w, h);
  const cx = w / 2;
  const cy = h / 2;
  const core = 0.055 * m;
  const base = ctx.globalAlpha;
  ctx.lineCap = "round";
  for (const tok of p.tokens) {
    const q = (t * tok.speed + tok.offset) % 1;
    const radius = m * 0.44 * (1 - q) + core * q;
    const a = tok.angle + q * Math.PI * 2.5;
    const fade = q < 0.15 ? q / 0.15 : q > 0.85 ? (1 - q) / 0.15 : 1;
    const len = m * tok.length * (1 - 0.6 * q);
    const x = cx + Math.cos(a) * radius;
    const y = cy + Math.sin(a) * radius;
    const tx = -Math.sin(a) * (len / 2);
    const ty = Math.cos(a) * (len / 2);
    ctx.globalAlpha = base * fade;
    ctx.strokeStyle = tok.accent ? c.accent : c.ink;
    ctx.lineWidth = Math.max(1, m * 0.03 * (1 - 0.4 * q));
    stroke(ctx, x - tx, y - ty, x + tx, y + ty);
  }
  ctx.globalAlpha = base * 0.7;
  ctx.strokeStyle = c.accent;
  ctx.lineWidth = Math.max(1, m * 0.018);
  ctx.beginPath();
  ctx.arc(cx, cy, core * (1.6 + 0.4 * Math.sin(t * 3)), 0, TAU);
  ctx.stroke();
  ctx.globalAlpha = base;
  ctx.fillStyle = c.ink;
  ctx.beginPath();
  ctx.arc(cx, cy, core, 0, TAU);
  ctx.fill();
}

function scan(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, progress: number, p: LensParams, c: LensColors) {
  const pad = w * 0.1;
  const span = w - pad * 2;
  const n = p.scan.length;
  const gap = span / n;
  const barW = Math.max(0.5, gap * 0.6);
  const cursor = pad + span * progress;
  const cy = h / 2;
  for (let i = 0; i < n; i++) {
    const x = pad + gap * i + (gap - barW) / 2;
    const bh = h * 0.56 * p.scan[i]! * (0.75 + 0.25 * nz(i * 0.4, t * 0.8, p.phases));
    ctx.fillStyle = x + barW / 2 <= cursor ? (i % p.sym === 0 ? c.accent : c.ink) : c.line;
    ctx.fillRect(x, cy - bh / 2, barW, Math.max(1, bh));
  }
  ctx.fillStyle = c.accent;
  ctx.fillRect(cursor - 1.5, h * 0.14, 3, h * 0.72);
}

/** Draw one frame at `t` seconds into a `w`×`h` (CSS px) area. Returns the piece drawn. */
export function drawLens(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, p: LensParams, c: LensColors, slot = LENS_SLOT_S): LensPiece {
  const stage = lensStage(t, slot);
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.globalAlpha = stage.alpha;
  if (stage.piece === "voice-ring") voiceRing(ctx, w, h, t, p, c);
  else if (stage.piece === "waveform") waveform(ctx, w, h, t, p, c);
  else if (stage.piece === "tokens") tokens(ctx, w, h, t, p, c);
  else scan(ctx, w, h, t, stage.progress, p, c);
  ctx.restore();
  return stage.piece;
}

/** The still frame for reduced motion: the voice ring, fully drawn. */
export function drawLensStill(ctx: CanvasRenderingContext2D, w: number, h: number, p: LensParams, c: LensColors) {
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.globalAlpha = 1;
  voiceRing(ctx, w, h, 0, p, c);
  ctx.restore();
}
