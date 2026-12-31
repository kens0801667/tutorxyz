import React, { useId } from 'react';

interface BrandLogoProps {
  className?: string;
  variant?: 'app' | 'light';
}

/**
 * Vector brand mark matching the tutorxyz YouTube channel assets:
 * indigo-to-violet gradient squircle with rounded "T", emerald 4-point sparkle,
 * and dual curved AI voice-wave arcs.
 */
export function BrandLogo({ className = 'w-9 h-9', variant = 'app' }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const bgId = `tutorxyz-bg-${uid}`;
  const glowId = `tutorxyz-glow-${uid}`;
  const mintId = `tutorxyz-mint-${uid}`;
  const tGradId = `tutorxyz-t-${uid}`;

  if (variant === 'light') {
    return (
      <svg
        viewBox="0 0 100 100"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={bgId} x1="0" y1="0" x2="100" y2="100" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FAF8FF" />
            <stop offset="100%" stopColor="#F1ECFF" />
          </linearGradient>
          <linearGradient id={tGradId} x1="28" y1="28" x2="68" y2="80" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#4338CA" />
            <stop offset="100%" stopColor="#3525CD" />
          </linearGradient>
          <linearGradient id={mintId} x1="66" y1="16" x2="84" y2="36" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#34D399" />
            <stop offset="100%" stopColor="#05B87B" />
          </linearGradient>
        </defs>
        <rect x="2" y="2" width="96" height="96" rx="26" fill={`url(#${bgId})`} stroke="#DDD6FA" strokeWidth="2.5" />
        <path
          d="M27 32C27 30.3431 28.3431 29 30 29H67C68.6569 29 70 30.3431 70 32V39.5C70 41.1569 68.6569 42.5 67 42.5H55V74.5C55 76.1569 53.6569 77.5 52 77.5H45C43.3431 77.5 42 76.1569 42 74.5V42.5H30C28.3431 42.5 27 41.1569 27 39.5V32Z"
          fill={`url(#${tGradId})`}
        />
        <path
          d="M73.5 22.8C74.15 26.1 75.2 27.15 78.5 27.8C75.2 28.45 74.15 29.5 73.5 32.8C72.85 29.5 71.8 28.45 68.5 27.8C71.8 27.15 72.85 26.1 73.5 22.8Z"
          fill={`url(#${mintId})`}
        />
        <path
          d="M75.8 18.8C79.1 19.6 81.6 22.1 82.4 25.4"
          stroke="#10B981"
          strokeWidth="2.9"
          strokeLinecap="round"
        />
        <path
          d="M77.4 14.3C82.4 15.6 85.9 19.1 87.2 24.1"
          stroke="#34D399"
          strokeWidth="2.7"
          strokeLinecap="round"
          strokeOpacity="0.9"
        />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 100 100"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="8" y1="6" x2="88" y2="96" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6166E9" />
          <stop offset="48%" stopColor="#4D45DD" />
          <stop offset="100%" stopColor="#753DDF" />
        </linearGradient>
        <radialGradient id={glowId} cx="0.92" cy="0.92" r="0.72">
          <stop offset="0%" stopColor="#7B3FE4" stopOpacity="0.72" />
          <stop offset="100%" stopColor="#7B3FE4" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={mintId} x1="66" y1="18" x2="82" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3BD596" />
          <stop offset="100%" stopColor="#10C082" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="96" height="96" rx="26" fill={`url(#${bgId})`} />
      <rect x="2" y="2" width="96" height="96" rx="26" fill={`url(#${glowId})`} />
      <path
        d="M27.5 32.5C27.5 30.8431 28.8431 29.5 30.5 29.5H67.5C69.1569 29.5 70.5 30.8431 70.5 32.5V39.8C70.5 41.4569 69.1569 42.8 67.5 42.8H55.5V74.5C55.5 76.1569 54.1569 77.5 52.5 77.5H45.5C43.8431 77.5 42.5 76.1569 42.5 74.5V42.8H30.5C28.8431 42.8 27.5 41.4569 27.5 39.8V32.5Z"
        fill="#FDFEFD"
      />
      <path
        d="M73.8 22.8C74.45 26.1 75.5 27.15 78.8 27.8C75.5 28.45 74.45 29.5 73.8 32.8C73.15 29.5 72.1 28.45 68.8 27.8C72.1 27.15 73.15 26.1 73.8 22.8Z"
        fill={`url(#${mintId})`}
      />
      <path
        d="M76.1 18.8C79.4 19.6 81.9 22.1 82.7 25.4"
        stroke="#2CD29A"
        strokeWidth="2.9"
        strokeLinecap="round"
      />
      <path
        d="M77.7 14.3C82.7 15.6 86.2 19.1 87.5 24.1"
        stroke="#3BD596"
        strokeWidth="2.7"
        strokeLinecap="round"
      />
    </svg>
  );
}
