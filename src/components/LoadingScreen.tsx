interface LoadingScreenProps {
  progress: number;
  label: string;
}

export function LoadingScreen({ progress, label }: LoadingScreenProps) {
  const pct = Math.max(0, Math.min(100, Math.round(progress)));
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0e1512] text-[#f2f0e8]"
      role="status"
      aria-live="polite"
      data-testid="loading-screen"
    >
      {/* Subtle topographic contour backdrop */}
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.07]"
        viewBox="0 0 1200 720"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <g fill="none" stroke="#d9b574" strokeWidth="1.2">
          <path d="M-80 560 C180 420 340 520 620 380 S1040 460 1280 280" />
          <path d="M-80 610 C200 470 370 570 650 430 S1040 510 1280 330" />
          <path d="M-80 510 C170 360 320 470 600 320 S1040 410 1280 220" />
          <path d="M-80 460 C150 310 310 410 580 270 S1020 360 1280 170" />
          <path d="M-80 410 C150 260 300 360 560 220 S1000 310 1280 120" />
        </g>
      </svg>

      <div className="relative z-10 flex w-full max-w-md flex-col items-center px-6 text-center">
        {/* Original expedition crest emblem */}
        <svg viewBox="0 0 64 40" className="mb-5 h-10 w-16" aria-hidden="true">
          <path
            d="M4 34 L20 12 L31 25 L41 9 L60 34 Z"
            fill="none"
            stroke="#d99b43"
            strokeWidth="2.4"
            strokeLinejoin="round"
          />
          <path d="M12 34 L52 34" stroke="#f2f0e8" strokeWidth="2" strokeLinecap="round" />
        </svg>

        <h1
          className="text-4xl font-bold tracking-[0.08em] text-[#f2f0e8] sm:text-5xl"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          OFF ROAD EXPERIENCE
        </h1>
        <p className="mt-2 text-xs tracking-[0.14em] text-[#a7b2a6] uppercase">
          Munnar Highlands · Kerala
        </p>

        {/* Progress Bar */}
        <div className="mt-9 w-full">
          <div className="h-1.5 w-full overflow-hidden bg-[#243129]">
            <div
              className="h-full bg-[#d99b43] transition-transform duration-200 ease-out"
              style={{
                width: '100%',
                transform: `scaleX(${pct / 100})`,
                transformOrigin: 'left center',
              }}
            />
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-[#9eaba0]">
            <span>{label}</span>
            <span className="font-mono tabular-nums text-[#e6c486]">{pct}%</span>
          </div>
        </div>
      </div>
    </div>
  );
}
