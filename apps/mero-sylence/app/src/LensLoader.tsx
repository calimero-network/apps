import { prefersReducedMotion } from "./usePresence";

/** Ten points on a circle of radius `r`, from the top, clockwise. */
function ring(r: (i: number) => number): string {
  const pts = Array.from({ length: 10 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    return `${(24 + r(i) * Math.cos(a)).toFixed(2)},${(24 + r(i) * Math.sin(a)).toFixed(2)}`;
  });
  return `M${pts.join("L")}Z`;
}

/** A point on segment a→b, `t` of the way. */
const lerp = (a: [number, number], b: [number, number], t: number) => `${(a[0] + (b[0] - a[0]) * t).toFixed(2)},${(a[1] + (b[1] - a[1]) * t).toFixed(2)}`;

/** Ten points along a polygon's edges, spread evenly per edge, so every shape morphs into the next. */
function polygon(corners: [number, number][]): string {
  const per = 10 / corners.length;
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const edge = Math.floor(i / per);
    const t = (i - edge * per) / per;
    pts.push(lerp(corners[edge]!, corners[(edge + 1) % corners.length]!, t));
  }
  return `M${pts.join("L")}Z`;
}

const CIRCLE = ring(() => 16);
const STAR = ring((i) => (i % 2 ? 8 : 18));
const TRIANGLE = polygon([
  [24, 6],
  [41, 37],
  [7, 37],
]);
const SQUARE = polygon([
  [10, 10],
  [38, 10],
  [38, 38],
  [10, 38],
]);

/** The shapes in order, back to the first: circle, star, triangle, square. */
export const LENS_SHAPES = [CIRCLE, STAR, TRIANGLE, SQUARE] as const;

/** A shape morphing circle → star → triangle → square while a review runs; still under reduced motion. */
export function LensLoader({ size = 40 }: { size?: number }) {
  const still = prefersReducedMotion();
  const values = [...LENS_SHAPES, CIRCLE].join(";");
  return (
    <svg className="lens-loader" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" data-testid="lens-loader" data-still={still || undefined}>
      <path d={CIRCLE} className="lens-loader-shape">
        {!still && (
          <>
            <animate
              attributeName="d"
              dur="6s"
              repeatCount="indefinite"
              values={values}
              calcMode="spline"
              keyTimes="0;0.25;0.5;0.75;1"
              keySplines="0.65 0 0.35 1;0.65 0 0.35 1;0.65 0 0.35 1;0.65 0 0.35 1"
            />
            <animateTransform
              attributeName="transform"
              type="rotate"
              dur="6s"
              repeatCount="indefinite"
              values="0 24 24;90 24 24;180 24 24;270 24 24;360 24 24"
            />
          </>
        )}
      </path>
    </svg>
  );
}
