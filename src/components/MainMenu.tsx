import { PAINT_COLORS, type PaintColorId } from '../game/settings';

interface MainMenuProps {
  paintColor: PaintColorId;
  onPlay: () => void;
  onOpenShowroom: () => void;
  onOpenSettings: () => void;
  onSelectPaint: (id: PaintColorId) => void;
}

export function MainMenu({
  paintColor,
  onPlay,
  onOpenShowroom,
  onOpenSettings,
  onSelectPaint,
}: MainMenuProps) {
  const activePaint = PAINT_COLORS.find((p) => p.id === paintColor) ?? PAINT_COLORS[0];

  return (
    <div
      className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between"
      data-testid="main-menu"
    >
      {/* Lighter directional scrim on the left so the sunlit morning hills stay vivid while typography stays crisp */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'linear-gradient(96deg, rgba(12,18,15,0.42) 0%, rgba(12,18,15,0.20) 36%, rgba(12,18,15,0.02) 62%, rgba(12,18,15,0) 100%)',
        }}
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 h-24"
        style={{
          background:
            'linear-gradient(to top, rgba(12,18,15,0.34) 0%, rgba(12,18,15,0) 100%)',
        }}
        aria-hidden="true"
      />

      {/* Primary Title Lockup & Actions (anchored in calm left negative space) */}
      <div className="relative z-10 flex flex-1 flex-col justify-center px-8 sm:px-14 lg:px-20">
        <div className="max-w-lg">
          {/* Bespoke inline SVG crest & horizontal rule */}
          <div className="mb-4 flex items-center gap-3">
            <svg viewBox="0 0 56 30" className="h-7 w-12 shrink-0" aria-hidden="true">
              <path
                d="M2 27 L17 7 L26 19 L36 5 L54 27"
                fill="none"
                stroke="#d99b43"
                strokeWidth="2.4"
                strokeLinejoin="round"
              />
            </svg>
            <span className="h-px w-16 bg-[#d99b43]/70" aria-hidden="true" />
          </div>

          <h1
            className="text-5xl font-bold leading-[0.94] tracking-[0.04em] text-[#f5f2e9] sm:text-6xl lg:text-7xl"
            style={{
              fontFamily: 'var(--font-display)',
              textShadow: '0 2px 24px rgba(0,0,0,0.55)',
            }}
          >
            OFF ROAD
            <br />
            EXPERIENCE
          </h1>

          <p
            className="mt-4 max-w-sm text-sm leading-relaxed text-[#ecefe9]"
            style={{ textShadow: '0 1px 10px rgba(0,0,0,0.55)' }}
          >
            High-altitude tea terraces, shola forests, mountain streams, and red-mud banana trails.
          </p>

          <div className="pointer-events-auto mt-8 flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-start="true"
              onClick={onPlay}
              className="min-h-[44px] cursor-pointer bg-[#d99b43] px-9 py-3 text-sm font-semibold tracking-[0.12em] text-[#0e1512] uppercase transition-colors hover:bg-[#e8b25d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f5f2e9]"
            >
              Play
            </button>
            <button
              type="button"
              data-testid="open-showroom-btn"
              onClick={onOpenShowroom}
              className="min-h-[44px] cursor-pointer border border-[#f2f0e8]/40 bg-[#0e1512]/70 px-6 py-3 text-sm font-medium tracking-[0.1em] text-[#f2f0e8] uppercase transition-colors hover:border-[#d99b43] hover:text-[#f0c783] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#d99b43]"
            >
              Showroom
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="min-h-[44px] cursor-pointer border border-[#f2f0e8]/30 bg-[#0e1512]/60 px-6 py-3 text-sm font-medium tracking-[0.1em] text-[#e2e7e2] uppercase transition-colors hover:border-[#d99b43] hover:text-[#f0c783] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#d99b43]"
            >
              Settings
            </button>
          </div>

          {/* 3 Paint Colour Swatches */}
          <div className="pointer-events-auto mt-6 flex items-center gap-3" role="group" aria-label="Vehicle paint colour">
            <span className="text-[11px] font-medium tracking-[0.14em] text-[#b9c4b9] uppercase">
              Paint
            </span>
            <div className="flex items-center gap-2">
              {PAINT_COLORS.map((p) => {
                const selected = p.id === paintColor;
                return (
                  <button
                    key={p.id}
                    type="button"
                    title={p.label}
                    aria-label={p.label}
                    aria-pressed={selected}
                    data-menu-paint={p.id}
                    onClick={() => onSelectPaint(p.id)}
                    className={`flex h-8 w-8 cursor-pointer items-center justify-center border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#d99b43] ${
                      selected
                        ? 'border-[#d99b43] bg-[#0e1512]/80'
                        : 'border-[#f2f0e8]/30 bg-[#0e1512]/50 hover:border-[#f2f0e8]/75'
                    }`}
                  >
                    <span
                      className="block h-5 w-5"
                      style={{ backgroundColor: p.swatchHex }}
                    />
                  </button>
                );
              })}
            </div>
            <span className="text-xs tracking-[0.04em] text-[#e3e7e0]">{activePaint.label}</span>
          </div>
        </div>
      </div>

      {/* Single flat, borderless bottom control hint line */}
      <div className="relative z-10 px-8 pb-6 sm:px-14 lg:px-20">
        <p
          className="text-xs tracking-[0.06em] text-[#e4eae2]"
          style={{ textShadow: '0 1px 8px rgba(0,0,0,0.65)' }}
        >
          WASD Drive · I Ignition · Q/E Gears · Shift Clutch · H Lights · C Camera · O Doors · G 4H/4L · V Horn · N Diff · Z/X Turn · F Wipers · R Recover · Esc Pause
        </p>
      </div>
    </div>
  );
}
