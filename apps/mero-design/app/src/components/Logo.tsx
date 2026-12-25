interface Props {
  size?: number;
}

/** The app's icon, as `scripts/brand-icons.mjs` draws the favicon: the toolbar and the browser tab are one picture. */
export default function Logo({ size = 28 }: Props) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg" aria-label="Hyperfeed Design">
      <defs>
        <linearGradient id="design-mark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3e63f5" />
          <stop offset="0.55" stopColor="#8b5cf6" />
          <stop offset="1" stopColor="#ec4899" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="112" fill="url(#design-mark)" />
      <g transform="translate(112 112) scale(12)" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M15.707 21.293a1 1 0 0 1-1.414 0l-1.586-1.586a1 1 0 0 1 0-1.414l5.586-5.586a1 1 0 0 1 1.414 0l1.586 1.586a1 1 0 0 1 0 1.414z" />
        <path d="m18 13-1.375-6.874a1 1 0 0 0-.746-.776L3.235 2.028a1 1 0 0 0-1.207 1.207L5.35 15.879a1 1 0 0 0 .776.746L13 18" />
        <path d="m2.3 2.3 7.286 7.286" />
        <circle cx="11" cy="11" r="2" />
      </g>
    </svg>
  );
}
