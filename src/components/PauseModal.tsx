import type { HudSnapshot } from '../game/engine';

interface PauseModalProps {
  hud: HudSnapshot;
  onResume: () => void;
  onOpenSettings: () => void;
  onRestart: () => void;
  onQuitToMenu: () => void;
}

export function PauseModal({
  hud,
  onResume,
  onOpenSettings,
  onRestart,
  onQuitToMenu,
}: PauseModalProps) {
  return (
    <div
      className="fixed inset-0 z-30 flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pause-title"
      data-testid="pause-modal"
    >
      <div className="w-full max-w-sm border border-[#d99b43]/35 bg-[#101814] p-6 text-[#f2f0e8]">
        <h2
          id="pause-title"
          className="text-3xl font-bold tracking-[0.08em] uppercase"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          Paused
        </h2>

        <div className="mt-4 grid grid-cols-3 gap-3 border-y border-[#f2f0e8]/12 py-3.5">
          <div>
            <div className="text-[10px] tracking-[0.1em] text-[#8f9c91] uppercase">Altitude</div>
            <div className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[#f2f0e8]">
              {hud.altitudeM}m
            </div>
          </div>
          <div>
            <div className="text-[10px] tracking-[0.1em] text-[#8f9c91] uppercase">Distance</div>
            <div className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[#f2f0e8]">
              {hud.distanceM}m
            </div>
          </div>
          <div>
            <div className="text-[10px] tracking-[0.1em] text-[#8f9c91] uppercase">Surface</div>
            <div className="mt-0.5 font-mono text-base font-semibold uppercase text-[#e6c486]">
              {hud.surface}
            </div>
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={onResume}
            className="min-h-[42px] w-full cursor-pointer bg-[#d99b43] text-xs font-semibold tracking-[0.12em] text-[#0e1512] uppercase transition-colors hover:bg-[#e8b25d]"
          >
            Resume
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="min-h-[42px] w-full cursor-pointer border border-[#f2f0e8]/22 bg-[#16211c] text-xs font-semibold tracking-[0.1em] text-[#f2f0e8] uppercase transition-colors hover:border-[#d99b43]"
          >
            Settings
          </button>
          <button
            type="button"
            onClick={onRestart}
            className="min-h-[42px] w-full cursor-pointer border border-[#f2f0e8]/22 bg-[#16211c] text-xs font-semibold tracking-[0.1em] text-[#f2f0e8] uppercase transition-colors hover:border-[#d99b43]"
          >
            Restart Trail
          </button>
          <button
            type="button"
            onClick={onQuitToMenu}
            className="min-h-[42px] w-full cursor-pointer border border-[#f2f0e8]/14 bg-transparent text-xs font-semibold tracking-[0.1em] text-[#b4bfb5] uppercase transition-colors hover:border-[#d99b43]/60 hover:text-[#f2f0e8]"
          >
            Quit to Menu
          </button>
        </div>
      </div>
    </div>
  );
}
