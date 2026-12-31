import React from 'react';

/**
 * Pure decorative ambient motifs adapted from the tutorxyz YouTube channel banner:
 * tilted mic + audio-waveform card, calendar with emerald checkmarks card,
 * soft pastel ribbons, sparkles, and translucent dots.
 *
 * Strictly aria-hidden and pointer-events-none so it never interferes with
 * interaction, accessibility, or i18n text.
 */
export function HeroBrandDecor() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
    >
      {/* Left Floating Voice / Microphone Waveform Card (visible on xl+ side margins) */}
      <svg
        viewBox="0 0 180 148"
        fill="none"
        className="hidden xl:block hero-float-slow absolute left-3 min-[1400px]:left-8 2xl:left-16 top-6 min-[1400px]:top-16 2xl:top-24 w-24 min-[1400px]:w-32 2xl:w-40 drop-shadow-[0_14px_28px_rgba(91,103,241,0.12)]"
        style={{ transform: 'rotate(-7deg)' }}
      >
        <defs>
          <linearGradient id="hero-mic-grad" x1="90" y1="28" x2="90" y2="86" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#9B93EE" />
            <stop offset="100%" stopColor="#7C72DF" />
          </linearGradient>
        </defs>
        <rect x="6" y="6" width="168" height="136" rx="22" fill="#FFFFFF" fillOpacity="0.88" stroke="#E0DAF9" strokeWidth="2.2" />
        {/* Left waveform bars */}
        <rect x="33" y="54" width="6" height="18" rx="3" fill="#B9B2EC" />
        <rect x="44" y="45" width="6" height="36" rx="3" fill="#ABA3EA" />
        <rect x="55" y="38" width="6" height="50" rx="3" fill="#9B93EE" />
        <rect x="66" y="48" width="6" height="30" rx="3" fill="#ABA3EA" />
        {/* Microphone capsule + cradle */}
        <rect x="81" y="30" width="18" height="36" rx="9" fill="url(#hero-mic-grad)" />
        <path d="M73 56C73 66.5 80.5 74 90 74C99.5 74 107 66.5 107 56" stroke="#8F86E8" strokeWidth="5" strokeLinecap="round" />
        <path d="M90 74V85M79 85H101" stroke="#8F86E8" strokeWidth="5" strokeLinecap="round" />
        {/* Right waveform bars */}
        <rect x="108" y="48" width="6" height="30" rx="3" fill="#ABA3EA" />
        <rect x="119" y="38" width="6" height="50" rx="3" fill="#9B93EE" />
        <rect x="130" y="45" width="6" height="36" rx="3" fill="#ABA3EA" />
        <rect x="141" y="54" width="6" height="18" rx="3" fill="#B9B2EC" />
        {/* Subtle caption bars */}
        <rect x="32" y="102" width="116" height="8" rx="4" fill="#E3DDF8" />
        <rect x="52" y="117" width="76" height="7" rx="3.5" fill="#ECE8FB" />
      </svg>

      {/* Right Floating Calendar Sync Card with Emerald Checkmarks (visible on xl+ side margins) */}
      <svg
        viewBox="0 0 168 172"
        fill="none"
        className="hidden xl:block hero-float-delayed absolute right-3 min-[1400px]:right-8 2xl:right-16 bottom-6 min-[1400px]:bottom-10 2xl:bottom-16 w-24 min-[1400px]:w-32 2xl:w-40 drop-shadow-[0_14px_28px_rgba(91,103,241,0.11)]"
        style={{ transform: 'rotate(7deg)' }}
      >
        {/* Main card */}
        <rect x="8" y="20" width="152" height="142" rx="22" fill="#FFFFFF" fillOpacity="0.9" stroke="#E0DAF9" strokeWidth="2.2" />
        {/* Header strip */}
        <path d="M9 42C9 30.4 18.4 21 30 21H138C149.6 21 159 30.4 159 42V50H9V42Z" fill="#ECE8FB" />
        {/* Binding rings */}
        <rect x="38" y="8" width="11" height="26" rx="5.5" fill="#BDB5EC" />
        <rect x="119" y="8" width="11" height="26" rx="5.5" fill="#BDB5EC" />
        {/* Weekday dashes */}
        {[24, 43, 62, 81, 100, 119, 138].map((x) => (
          <rect key={`d-${x}`} x={x} y="60" width="11" height="4.5" rx="2.25" fill="#DDD7F5" />
        ))}
        {/* Day grid (4 rows x 6 cols) */}
        {[0, 1, 2, 3].map((row) =>
          [0, 1, 2, 3, 4, 5].map((col) => {
            const x = 23 + col * 21;
            const y = 74 + row * 20;
            const skip = (row === 0 && col < 2) || (row === 3 && col > 3);
            if (skip) return null;
            const isChecked =
              (row === 1 && col === 3) ||
              (row === 1 && col === 5) ||
              (row === 2 && col === 1);
            return (
              <g key={`c-${row}-${col}`}>
                <rect
                  x={x}
                  y={y}
                  width="15"
                  height="14"
                  rx="4"
                  fill={isChecked ? '#E4F9EF' : '#EDEAF9'}
                />
                {isChecked && (
                  <path
                    d={`M${x + 3.6} ${y + 7.2}L${x + 6.5} ${y + 10.2}L${x + 11.6} ${y + 4.4}`}
                    stroke="#0CB57D"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
              </g>
            );
          })
        )}
      </svg>

      {/* Top-right soft mint wave ribbon */}
      <svg
        viewBox="0 0 180 90"
        fill="none"
        className="hidden lg:block absolute -right-4 top-8 xl:top-12 w-36 2xl:w-44 opacity-70"
      >
        <path
          d="M14 48C40 16 74 84 114 48C136 28 156 26 172 34"
          stroke="#BFEEDC"
          strokeWidth="12"
          strokeLinecap="round"
        />
      </svg>

      {/* Bottom-left soft lavender wave ribbon */}
      <svg
        viewBox="0 0 180 90"
        fill="none"
        className="hidden lg:block absolute -left-6 bottom-6 xl:bottom-10 w-36 2xl:w-44 opacity-65"
      >
        <path
          d="M10 38C46 10 82 82 124 44C144 26 160 22 172 28"
          stroke="#DFD7FA"
          strokeWidth="11"
          strokeLinecap="round"
        />
      </svg>

      {/* Delicate 4-point sparkles */}
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className="hidden sm:block absolute left-[6%] xl:left-[15%] top-[10%] w-6 h-6 text-[#C7BBEF] opacity-80"
      >
        <path d="M12 1C13 7.5 16.5 11 23 12C16.5 13 13 16.5 12 23C11 16.5 7.5 13 1 12C7.5 11 11 7.5 12 1Z" fill="currentColor" />
      </svg>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className="hidden lg:block absolute right-[16%] bottom-[14%] w-5 h-5 text-[#F8B98E] opacity-80"
      >
        <path d="M12 1C13 7.5 16.5 11 23 12C16.5 13 13 16.5 12 23C11 16.5 7.5 13 1 12C7.5 11 11 7.5 12 1Z" fill="currentColor" />
      </svg>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className="hidden md:block absolute left-[8%] bottom-[22%] w-4 h-4 text-[#C7BBEF] opacity-70"
      >
        <path d="M12 1C13 7.5 16.5 11 23 12C16.5 13 13 16.5 12 23C11 16.5 7.5 13 1 12C7.5 11 11 7.5 12 1Z" fill="currentColor" />
      </svg>

      {/* Soft translucent accent dots */}
      <span className="hidden sm:block absolute right-[24%] top-[11%] w-2.5 h-2.5 rounded-full bg-[#CFC6F5]/65" />
      <span className="hidden lg:block absolute right-[7%] top-[34%] w-2.5 h-2.5 rounded-full bg-[#A8E6CE]/70" />
      <span className="hidden md:block absolute left-[18%] bottom-[8%] w-2 h-2 rounded-full bg-[#CFC6F5]/60" />
      <span className="sm:hidden absolute right-5 top-5 w-2.5 h-2.5 rounded-full bg-[#A8E6CE]/70" />
      <span className="sm:hidden absolute left-4 bottom-4 w-2 h-2 rounded-full bg-[#F8B98E]/65" />
    </div>
  );
}
