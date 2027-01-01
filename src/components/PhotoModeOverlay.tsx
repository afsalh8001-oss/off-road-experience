import { Camera, X } from 'lucide-react';
import type { PhotoFilterId } from '../game/engine';

interface PhotoModeOverlayProps {
  photoHour: number;
  photoFilter: PhotoFilterId;
  onHourChange: (hour: number) => void;
  onFilterChange: (filter: PhotoFilterId) => void;
  onCapture: () => void;
  onClose: () => void;
}

const FILTERS: ReadonlyArray<{ id: PhotoFilterId; label: string }> = [
  { id: 'natural', label: 'Natural' },
  { id: 'golden', label: 'Golden' },
  { id: 'monsoon', label: 'Monsoon' },
  { id: 'vintage', label: 'Vintage' },
  { id: 'bw', label: 'B&W' },
];

export function PhotoModeOverlay({
  photoHour,
  photoFilter,
  onHourChange,
  onFilterChange,
  onCapture,
  onClose,
}: PhotoModeOverlayProps) {
  const hh = String(Math.floor(photoHour)).padStart(2, '0');
  const mm = String(Math.floor((photoHour % 1) * 60)).padStart(2, '0');

  return (
    <div
      className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-5"
      data-testid="photo-mode-overlay"
    >
      <div className="flex items-start justify-between">
        <div className="border border-[#f2f0e8]/22 bg-[#0e1512]/80 px-3.5 py-2 font-mono text-[11px] uppercase tracking-[0.1em] text-[#f2ede0]">
          Photo Mode · WASD Fly · Q/E Height · Drag Look
        </div>
        <button
          type="button"
          onClick={onClose}
          className="pointer-events-auto flex h-9 cursor-pointer items-center gap-1.5 border border-[#f2f0e8]/28 bg-[#0e1512]/84 px-3 font-mono text-[11px] uppercase text-[#f2ede0] hover:border-[#d99b43]"
        >
          <X className="h-3.5 w-3.5" /> Exit [P]
        </button>
      </div>

      <div className="pointer-events-auto mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-4 border border-[#f2f0e8]/22 bg-[#0e1512]/86 px-4 py-3">
        <label className="flex min-w-[180px] flex-1 flex-col gap-1">
          <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-[#c8d2c8]">
            Time of Day · {hh}:{mm}
          </span>
          <input
            type="range"
            min={0}
            max={23.9}
            step={0.1}
            value={photoHour}
            onChange={(e) => onHourChange(Number(e.target.value))}
            className="h-1.5 w-full cursor-pointer accent-[#d99b43]"
          />
        </label>

        <div className="flex flex-wrap items-center gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => onFilterChange(f.id)}
              className={`cursor-pointer border px-2.5 py-1.5 font-mono text-[10px] uppercase transition-colors ${
                photoFilter === f.id
                  ? 'border-[#d99b43] bg-[#d99b43] text-[#0e1512]'
                  : 'border-[#f2f0e8]/20 bg-[#141f1a] text-[#dce2da] hover:border-[#d99b43]/70'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onCapture}
          className="flex cursor-pointer items-center gap-1.5 border border-[#d99b43] bg-[#d99b43] px-4 py-2 font-mono text-[11px] font-semibold uppercase text-[#0e1512] hover:bg-[#e8ad56]"
        >
          <Camera className="h-4 w-4" /> Save PNG
        </button>
      </div>
    </div>
  );
}
