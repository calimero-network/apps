import { MARK_INK } from '../lib/brandMark';

/**
 * The Hyperfeed Pass mark, a padlock: the one `scripts/brand-icons.mjs` puts in
 * the favicon and every other icon, so the tab, the installed app and this
 * page's header are one product. The header paints its tile in `MARK_BG`.
 */
export default function BrandMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke={MARK_INK}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="16" r="1" />
      <rect x="3" y="10" width="18" height="12" rx="2" />
      <path d="M7 10V7a5 5 0 0 1 10 0v3" />
    </svg>
  );
}
