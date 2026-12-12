import { useEffect, useMemo, useRef } from "react";
import { prefersReducedMotion } from "./usePresence";
import { drawLens, drawLensStill, lensParams, type LensColors } from "./lib/lensLoaderDraw";

const FALLBACK: LensColors = { ink: "#111113", accent: "#ff5b35", line: "#e6e3dc" };

/**
 * The app's colours as the canvas can use them: a hidden probe takes each
 * variable as its `color`, so `var()` and `light-dark()` come back resolved.
 */
function readColors(host: Element): LensColors {
  if (typeof getComputedStyle !== "function") return FALLBACK;
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none";
  host.appendChild(probe);
  const read = (v: string, fallback: string) => {
    probe.style.color = "";
    probe.style.color = `var(${v})`;
    return getComputedStyle(probe).color || fallback;
  };
  const colors = { ink: read("--ink", FALLBACK.ink), accent: read("--coral", FALLBACK.accent), line: read("--border", FALLBACK.line) };
  probe.remove();
  return colors;
}

/**
 * A review under way: a voice ring, a waveform, tokens and a scan, played one
 * after another on a canvas. `seed` (the collection) picks the details; under
 * reduced motion it holds one still voice ring.
 */
export function LensLoader({ size = 40, seed = "sylence" }: { size?: number; seed?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const params = useMemo(() => lensParams(seed), [seed]);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = prefersReducedMotion();
    let colors = readColors(canvas.parentElement ?? document.body);
    let w = size;
    let h = size;
    let frame = 0;
    const start = performance.now();

    const draw = (now: number) => {
      if (still) drawLensStill(ctx, w, h, params, colors);
      else drawLens(ctx, w, h, (now - start) / 1000, params, colors);
    };
    const tick = (now: number) => {
      draw(now);
      frame = requestAnimationFrame(tick);
    };
    const play = () => {
      if (still || frame || document.hidden) return;
      frame = requestAnimationFrame(tick);
    };
    const stop = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    const resize = () => {
      const box = canvas.getBoundingClientRect();
      w = box.width || size;
      h = box.height || size;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(performance.now());
    };
    const retheme = () => {
      colors = readColors(canvas.parentElement ?? document.body);
      draw(performance.now());
    };
    const onVisibility = () => (document.hidden ? stop() : play());

    resize();
    play();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
    observer?.observe(canvas);
    const themes = typeof MutationObserver === "function" ? new MutationObserver(retheme) : null;
    themes?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    const scheme = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    scheme?.addEventListener?.("change", retheme);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      observer?.disconnect();
      themes?.disconnect();
      scheme?.removeEventListener?.("change", retheme);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [params, size]);

  return <canvas ref={ref} className="lens-loader" style={{ width: size, height: size }} role="img" aria-label="Reviewing calls" data-testid="lens-loader" />;
}
