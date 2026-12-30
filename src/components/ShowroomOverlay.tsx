import { useRef } from 'react';
import { PAINT_COLORS, type PaintColorId } from '../game/settings';
import type { ShowroomMode } from '../game/engine';

interface ShowroomOverlayProps {
  mode: ShowroomMode;
  paintColor: PaintColorId;
  doorsOpen: boolean;
  headlights: boolean;
  wipers: boolean;
  onModeChange: (mode: ShowroomMode) => void;
  onSelectPaint: (id: PaintColorId) => void;
  onToggleDoors: () => void;
  onToggleLights: () => void;
  onToggleWipers: () => void;
  onPlay: () => void;
  onBack: () => void;
  onLoadGlb: (file: File) => void;
}

export function ShowroomOverlay({
  mode,
  paintColor,
  doorsOpen,
  headlights,
  wipers,
  onModeChange,
  onSelectPaint,
  onToggleDoors,
  onToggleLights,
  onToggleWipers,
  onPlay,
  onBack,
  onLoadGlb,
}: ShowroomOverlayProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activePaint = PAINT_COLORS.find((p) => p.id === paintColor) ?? PAINT_COLORS[0];

  return (
    <div
      className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4 sm:p-5"
      data-testid="showroom-overlay"
    >
      {/* Top bar: title + back / drive */}
      <div className="flex items-start justify-between gap-4">
        <div
          className="pointer-events-auto border border-[#f2f0e8]/18 px-4 py-3"
          style={{ background: 'rgba(13, 19, 16, 0.78)' }}
        >
          <p className="text-[10px] font-medium tracking-[0.22em] text-[#d99b43] uppercase">
            Vehicle Inspection
          </p>
          <h2
            className="mt-0.5 text-2xl font-bold leading-none tracking-[0.06em] text-[#f5f2e9] uppercase"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Compact 4x4
          </h2>
          <p className="mt-1 text-xs text-[#c5cfc5]">{activePaint.label} · Sand Hard Top</p>
        </div>

        <div className="pointer-events-auto flex items-center gap-2.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".glb,.gltf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onLoadGlb(f);
              e.currentTarget.value = '';
            }}
          />
          <button
            type="button"
            data-testid="showroom-load-glb-btn"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[40px] cursor-pointer border border-[#f2f0e8]/30 px-4 py-2 text-xs font-medium tracking-[0.1em] text-[#e2e7e2] uppercase transition-colors hover:border-[#d99b43] hover:text-[#f0c783] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#d99b43]"
            style={{ background: 'rgba(13, 19, 16, 0.78)' }}
          >
            Load GLB
          </button>
          <button
            type="button"
            onClick={onBack}
            className="min-h-[40px] cursor-pointer border border-[#f2f0e8]/30 px-4 py-2 text-xs font-medium tracking-[0.12em] text-[#f2f0e8] uppercase transition-colors hover:border-[#d99b43] hover:text-[#f0c783] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#d99b43]"
            style={{ background: 'rgba(13, 19, 16, 0.78)' }}
          >
            Back
          </button>
          <button
            type="button"
            data-start="true"
            onClick={onPlay}
            className="min-h-[40px] cursor-pointer bg-[#d99b43] px-5 py-2 text-xs font-semibold tracking-[0.12em] text-[#0e1512] uppercase transition-colors hover:bg-[#e8b25d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f5f2e9]"
          >
            Drive
          </button>
        </div>
      </div>

      {/* Bottom dock: view toggle, paint swatches, mechanical toggles */}
      <div className="flex flex-col items-center gap-1.5">
        <div
          className="pointer-events-auto flex flex-wrap items-center justify-center gap-3 border border-[#f2f0e8]/18 px-3.5 py-2.5"
          style={{ background: 'rgba(13, 19, 16, 0.84)' }}
        >
          {/* Exterior / Interior toggle */}
          <div className="flex items-center border border-[#f2f0e8]/20">
            <button
              type="button"
              data-testid="showroom-exterior-btn"
              onClick={() => onModeChange('exterior')}
              className={`min-h-[36px] cursor-pointer px-4 py-1.5 text-xs font-semibold tracking-[0.1em] uppercase transition-colors ${
                mode === 'exterior'
                  ? 'bg-[#d99b43] text-[#0e1512]'
                  : 'text-[#d8e0d8] hover:text-[#f5f2e9]'
              }`}
            >
              Exterior Orbit
            </button>
            <button
              type="button"
              data-testid="showroom-interior-btn"
              onClick={() => onModeChange('interior')}
              className={`min-h-[36px] cursor-pointer px-4 py-1.5 text-xs font-semibold tracking-[0.1em] uppercase transition-colors ${
                mode === 'interior'
                  ? 'bg-[#d99b43] text-[#0e1512]'
                  : 'text-[#d8e0d8] hover:text-[#f5f2e9]'
              }`}
            >
              Sit Inside
            </button>
          </div>

          <span className="hidden h-6 w-px bg-[#f2f0e8]/18 sm:inline-block" aria-hidden="true" />

          {/* 3 Paint swatches */}
          <div className="flex items-center gap-2" role="group" aria-label="Body paint colour">
            {PAINT_COLORS.map((p) => {
              const selected = p.id === paintColor;
              return (
                <button
                  key={p.id}
                  type="button"
                  title={p.label}
                  aria-label={`Paint ${p.label}`}
                  aria-pressed={selected}
                  data-paint={p.id}
                  onClick={() => onSelectPaint(p.id)}
                  className={`flex h-9 w-9 cursor-pointer items-center justify-center border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#d99b43] ${
                    selected
                      ? 'border-[#d99b43]'
                      : 'border-[#f2f0e8]/30 hover:border-[#f2f0e8]/70'
                  }`}
                >
                  <span
                    className="block h-6 w-6"
                    style={{ backgroundColor: p.swatchHex }}
                  />
                </button>
              );
            })}
          </div>

          <span className="hidden h-6 w-px bg-[#f2f0e8]/18 sm:inline-block" aria-hidden="true" />

          {/* Interactive rig toggles */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="showroom-doors-btn"
              onClick={onToggleDoors}
              className={`min-h-[36px] cursor-pointer border px-3.5 py-1.5 text-xs font-medium tracking-[0.09em] uppercase transition-colors ${
                doorsOpen
                  ? 'border-[#d99b43] bg-[#d99b43]/20 text-[#f3cb88]'
                  : 'border-[#f2f0e8]/25 text-[#d8e0d8] hover:border-[#f2f0e8]/60'
              }`}
            >
              {doorsOpen ? 'Close Doors' : 'Open Doors'}
            </button>
            <button
              type="button"
              onClick={onToggleLights}
              className={`min-h-[36px] cursor-pointer border px-3.5 py-1.5 text-xs font-medium tracking-[0.09em] uppercase transition-colors ${
                headlights
                  ? 'border-[#d99b43] bg-[#d99b43]/20 text-[#f3cb88]'
                  : 'border-[#f2f0e8]/25 text-[#d8e0d8] hover:border-[#f2f0e8]/60'
              }`}
            >
              Lights
            </button>
            <button
              type="button"
              onClick={onToggleWipers}
              className={`min-h-[36px] cursor-pointer border px-3.5 py-1.5 text-xs font-medium tracking-[0.09em] uppercase transition-colors ${
                wipers
                  ? 'border-[#d99b43] bg-[#d99b43]/20 text-[#f3cb88]'
                  : 'border-[#f2f0e8]/25 text-[#d8e0d8] hover:border-[#f2f0e8]/60'
              }`}
            >
              Wipers
            </button>
          </div>
        </div>
        <p className="text-[11px] tracking-[0.08em] text-[#dce4dc]" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.75)' }}>
          {mode === 'exterior'
            ? 'Drag to orbit · Scroll to zoom'
            : 'Drag to look around inside the cabin'}
        </p>
      </div>
    </div>
  );
}
