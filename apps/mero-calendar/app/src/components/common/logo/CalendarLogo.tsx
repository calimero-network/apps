interface Props {
  size?: number;
}

/** The app's icon, as `scripts/brand-icons.mjs` draws the favicon. */
export default function CalendarLogo({ size = 28 }: Props) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg" aria-label="Hyperfeed Calendar">
      <rect width="512" height="512" rx="112" fill="#2b6be4" />
      <g transform="translate(112 112) scale(12)" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M8 2v4" />
        <path d="M16 2v4" />
        <rect width="18" height="18" x="3" y="4" rx="2" />
        <path d="M3 10h18" />
        <path d="M8 14h.01" />
        <path d="M12 14h.01" />
        <path d="M16 14h.01" />
        <path d="M8 18h.01" />
        <path d="M12 18h.01" />
        <path d="M16 18h.01" />
      </g>
    </svg>
  );
}
