import React from 'react';

interface LogoProps {
  className?: string;
  size?: number;
}

/** The app's icon, as `scripts/brand-icons.mjs` draws the favicon. */
export const Logo: React.FC<LogoProps> = ({ className = '', size = 32 }) => {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg" className={className}>
      <defs>
        <linearGradient id="docs-mark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3e63f5" />
          <stop offset="0.55" stopColor="#8b5cf6" />
          <stop offset="1" stopColor="#ec4899" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="112" fill="url(#docs-mark)" />
      <g transform="translate(112 112) scale(12)" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
        <path d="M14 2v5a1 1 0 0 0 1 1h5" />
        <path d="M10 9H8" />
        <path d="M16 13H8" />
        <path d="M16 17H8" />
      </g>
    </svg>
  );
};

export const LogoWithText: React.FC<LogoProps & { textClassName?: string }> = ({ 
  className = '', 
  size = 32,
  textClassName = ''
}) => {
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <Logo size={size} />
      <span className={`font-semibold text-xl tracking-tight ${textClassName}`}>
        Hyperfeed Docs
      </span>
    </div>
  );
};
