// The console's line icons: Lucide's 2px strokes (ISC licence) on a 24-unit square, the same
// family as the app's mark (scripts/brand-marks.mjs). `currentColor` throughout, so CSS sets the
// colour.
import React from 'react';

type IconProps = { size?: number };

function Lucide({ size = 16, children }: { size?: number; children: React.ReactNode }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** The app's mark: a chat bubble with a lifebuoy-like ring (lucide life-buoy). */
export function LogoMark({ size = 22 }: IconProps): React.ReactElement {
  return (
    <Lucide size={size}>
      <circle cx="12" cy="12" r="10" />
      <path d="m4.93 4.93 4.24 4.24" />
      <path d="m14.83 9.17 4.24-4.24" />
      <path d="m14.83 14.83 4.24 4.24" />
      <path d="m9.17 14.83-4.24 4.24" />
      <circle cx="12" cy="12" r="4" />
    </Lucide>
  );
}

export function ChevronDown({ size = 10 }: IconProps): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M3 5l3 3 3-3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export const IconCheck = ({ size = 14 }: IconProps) => <Lucide size={size}><path d="M20 6 9 17l-5-5" /></Lucide>;
export const IconSearch = ({ size = 15 }: IconProps) => (
  <Lucide size={size}><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></Lucide>
);
export const IconPlus = ({ size = 14 }: IconProps) => <Lucide size={size}><path d="M5 12h14" /><path d="M12 5v14" /></Lucide>;
export const IconX = ({ size = 14 }: IconProps) => <Lucide size={size}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></Lucide>;
export const IconMenu = ({ size = 18 }: IconProps) => (
  <Lucide size={size}><path d="M4 6h16" /><path d="M4 12h16" /><path d="M4 18h16" /></Lucide>
);
export const IconSun = ({ size = 16 }: IconProps) => (
  <Lucide size={size}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" />
    <path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
  </Lucide>
);
export const IconMoon = ({ size = 16 }: IconProps) => (
  <Lucide size={size}><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></Lucide>
);
export const IconLogout = ({ size = 16 }: IconProps) => (
  <Lucide size={size}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" />
  </Lucide>
);
export const IconInbox = ({ size = 16 }: IconProps) => (
  <Lucide size={size}>
    <path d="M22 12h-6l-2 3h-4l-2-3H2" />
    <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
  </Lucide>
);
export const IconClock = ({ size = 16 }: IconProps) => (
  <Lucide size={size}><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></Lucide>
);
export const IconUser = ({ size = 16 }: IconProps) => (
  <Lucide size={size}><circle cx="12" cy="8" r="5" /><path d="M20 21a8 8 0 0 0-16 0" /></Lucide>
);
export const IconUserQuestion = ({ size = 16 }: IconProps) => (
  <Lucide size={size}>
    <circle cx="10" cy="8" r="5" /><path d="M2 21a8 8 0 0 1 10.43-7.62" />
    <path d="M18 15v.01" /><path d="M18 21v.01" /><path d="M16 12.5a2.5 2.5 0 1 1 3.5 2.3c-.9.4-1.5 1.2-1.5 2.2" />
  </Lucide>
);
export const IconCircleCheck = ({ size = 16 }: IconProps) => (
  <Lucide size={size}><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></Lucide>
);
export const IconArchive = ({ size = 16 }: IconProps) => (
  <Lucide size={size}>
    <rect width="20" height="5" x="2" y="3" rx="1" /><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" /><path d="M10 12h4" />
  </Lucide>
);
export const IconLayers = ({ size = 16 }: IconProps) => (
  <Lucide size={size}>
    <path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" />
    <path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" /><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" />
  </Lucide>
);
export const IconBook = ({ size = 16 }: IconProps) => (
  <Lucide size={size}><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" /></Lucide>
);
export const IconChart = ({ size = 16 }: IconProps) => (
  <Lucide size={size}><path d="M3 3v18h18" /><path d="M18 17V9" /><path d="M13 17V5" /><path d="M8 17v-3" /></Lucide>
);
export const IconSettings = ({ size = 16 }: IconProps) => (
  <Lucide size={size}>
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </Lucide>
);
export const IconUsers = ({ size = 16 }: IconProps) => (
  <Lucide size={size}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </Lucide>
);
export const IconPaperclip = ({ size = 15 }: IconProps) => (
  <Lucide size={size}><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" /></Lucide>
);
export const IconLock = ({ size = 13 }: IconProps) => (
  <Lucide size={size}><rect width="18" height="11" x="3" y="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></Lucide>
);
export const IconSpark = ({ size = 14 }: IconProps) => (
  <Lucide size={size}>
    <path d="M9.94 15.5A2 2 0 0 0 8.5 14.06l-6.14-1.58a.5.5 0 0 1 0-.96L8.5 9.94A2 2 0 0 0 9.94 8.5l1.58-6.14a.5.5 0 0 1 .96 0L14.06 8.5A2 2 0 0 0 15.5 9.94l6.14 1.58a.5.5 0 0 1 0 .96L15.5 14.06a2 2 0 0 0-1.44 1.44l-1.58 6.14a.5.5 0 0 1-.96 0z" />
  </Lucide>
);
export const IconFile = ({ size = 14 }: IconProps) => (
  <Lucide size={size}><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" /></Lucide>
);
export const IconTicket = ({ size = 14 }: IconProps) => (
  <Lucide size={size}>
    <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />
    <path d="M13 5v2" /><path d="M13 17v2" /><path d="M13 11v2" />
  </Lucide>
);
export const IconChat = ({ size = 14 }: IconProps) => (
  <Lucide size={size}><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /></Lucide>
);
export const IconEye = ({ size = 13 }: IconProps) => (
  <Lucide size={size}><path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0" /><circle cx="12" cy="12" r="3" /></Lucide>
);
export const IconShieldCheck = ({ size = 13 }: IconProps) => (
  <Lucide size={size}>
    <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    <path d="m9 12 2 2 4-4" />
  </Lucide>
);
export const IconThumbUp = ({ size = 13 }: IconProps) => (
  <Lucide size={size}>
    <path d="M7 10v12" />
    <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
  </Lucide>
);
export const IconThumbDown = ({ size = 13 }: IconProps) => (
  <Lucide size={size}>
    <path d="M17 14V2" />
    <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" />
  </Lucide>
);
export const IconCode = ({ size = 16 }: IconProps) => (
  <Lucide size={size}><path d="m16 18 6-6-6-6" /><path d="m8 6-6 6 6 6" /></Lucide>
);
export const IconBack = ({ size = 16 }: IconProps) => <Lucide size={size}><path d="m15 18-6-6 6-6" /></Lucide>;
export const IconDesk = ({ size = 14 }: IconProps) => (
  <Lucide size={size}><path d="M3 11h3a2 2 0 0 1 2 2v3a2 2 0 0 1-4 0v-5a8 8 0 0 1 16 0v5a2 2 0 0 1-4 0v-3a2 2 0 0 1 2-2h3" /></Lucide>
);
