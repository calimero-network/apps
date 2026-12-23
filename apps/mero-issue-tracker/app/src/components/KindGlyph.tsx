import React from 'react';
import { KIND_COLOR } from '../theme';

const PATHS: Record<string, React.ReactNode> = {
  Task: <><rect x="2.5" y="2.5" width="11" height="11" rx="3" /><path d="M5.4 8.2l1.9 1.9 3.5-4" /></>,
  Bug: <><rect x="5" y="5" width="6" height="8" rx="3" /><path d="M6 5a2 2 0 0 1 4 0M5 8H2.5M5 11l-2 1.5M11 8h2.5M11 11l2 1.5M5 6.5L3.2 5M11 6.5L12.8 5" /></>,
  Request: <><path d="M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7.5l-3 3v-3a2 2 0 0 1-2-2z" /><path d="M8 4.7v3.6M6.2 6.5h3.6" /></>,
};

/** What an issue is (task, bug or request), as a small coloured icon. */
export default function KindGlyph({ kind, size = 15 }: { kind: string; size?: number }): React.ReactElement {
  return (
    <svg
      width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={KIND_COLOR[kind] ?? KIND_COLOR.Task}
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label={kind} style={{ flex: '0 0 auto' }}
    >
      <title>{kind}</title>
      {PATHS[kind] ?? PATHS.Task}
    </svg>
  );
}
