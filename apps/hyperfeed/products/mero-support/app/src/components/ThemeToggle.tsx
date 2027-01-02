import { ThemeToggle as Toggle } from '@calimero-apps/workspace';

import { themeChoice } from '../theme';

/** The top bar's light/dark button. */
export default function ThemeToggle({ className }: { className?: string }) {
  return <Toggle store={themeChoice} className={className} />;
}
