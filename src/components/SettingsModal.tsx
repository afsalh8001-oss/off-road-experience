import { X } from 'lucide-react';
import {
  applyPreset,
  type ControlScheme,
  type GameSettings,
  type GraphicsPreset,
} from '../game/settings';

interface SettingsModalProps {
  settings: GameSettings;
  onChange: (next: GameSettings) => void;
  onClose: () => void;
}

export function SettingsModal({ settings, onChange, onClose }: SettingsModalProps) {
  const handlePreset = (preset: GraphicsPreset) => {
    onChange(applyPreset(settings, preset));
  };

  const handleControls = (controls: ControlScheme) => {
    onChange({ ...settings, controls });
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
      data-testid="settings-modal"
    >
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden border border-[#d99b43]/35 bg-[#101814] text-[#f2f0e8]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#f2f0e8]/12 px-6 py-4">
          <h2
            id="settings-title"
            className="text-2xl font-bold tracking-[0.08em] uppercase"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="flex h-10 w-10 cursor-pointer items-center justify-center border border-[#f2f0e8]/18 text-[#d4dcd4] transition-colors hover:border-[#d99b43] hover:text-[#d99b43]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Graphics Preset */}
          <section>
            <h3 className="mb-2.5 text-xs font-semibold tracking-[0.12em] text-[#a7b3a8] uppercase">
              Graphics Quality
            </h3>
            <div className="grid grid-cols-3 gap-2">
              {(['low', 'medium', 'high'] as GraphicsPreset[]).map((p) => {
                const active = settings.preset === p;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => handlePreset(p)}
                    aria-pressed={active}
                    className={`min-h-[42px] cursor-pointer border px-4 py-2 text-xs font-semibold tracking-[0.1em] uppercase transition-colors ${
                      active
                        ? 'border-[#d99b43] bg-[#d99b43] text-[#0e1512]'
                        : 'border-[#f2f0e8]/18 bg-[#16211c] text-[#d4dcd4] hover:border-[#d99b43]/60'
                    }`}
                  >
                    {p}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Audio Mix */}
          <section className="border-t border-[#f2f0e8]/10 pt-5">
            <h3 className="mb-3 text-xs font-semibold tracking-[0.12em] text-[#a7b3a8] uppercase">
              Audio Mix
            </h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <VolumeSlider
                id="volume-slider"
                label="Master Volume"
                value={settings.volume}
                mutedLabel={settings.muted ? 'Muted' : undefined}
                onChange={(v) =>
                  onChange({
                    ...settings,
                    volume: v,
                    muted: v === 0,
                  })
                }
              />
              <VolumeSlider
                id="engine-volume-slider"
                label="Engine Volume"
                value={settings.engineVolume}
                onChange={(v) => onChange({ ...settings, engineVolume: v })}
              />
              <VolumeSlider
                id="effects-volume-slider"
                label="Effects Volume"
                value={settings.effectsVolume}
                onChange={(v) => onChange({ ...settings, effectsVolume: v })}
              />
              <VolumeSlider
                id="env-volume-slider"
                label="Environment Volume"
                value={settings.environmentVolume}
                onChange={(v) => onChange({ ...settings, environmentVolume: v })}
              />
            </div>
          </section>

          {/* Controls & Display */}
          <section className="grid gap-5 border-t border-[#f2f0e8]/10 pt-5 sm:grid-cols-2">

            <div>
              <div className="mb-2 flex items-center justify-between">
                <label htmlFor="sens-slider" className="text-xs font-semibold tracking-[0.12em] text-[#a7b3a8] uppercase">
                  Camera Sensitivity
                </label>
                <span className="font-mono text-xs tabular-nums text-[#e6c486]">
                  {settings.cameraSensitivity.toFixed(1)}×
                </span>
              </div>
              <input
                id="sens-slider"
                type="range"
                min={3}
                max={20}
                value={Math.round(settings.cameraSensitivity * 10)}
                onChange={(e) =>
                  onChange({ ...settings, cameraSensitivity: Number(e.target.value) / 10 })
                }
                className="ore-slider w-full"
              />
            </div>

            <div>
              <span className="mb-2 block text-xs font-semibold tracking-[0.12em] text-[#a7b3a8] uppercase">
                Primary Controls
              </span>
              <div className="grid grid-cols-2 gap-2">
                {(['wasd', 'arrows'] as ControlScheme[]).map((c) => {
                  const active = settings.controls === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => handleControls(c)}
                      aria-pressed={active}
                      className={`min-h-[40px] cursor-pointer border px-3 text-xs font-semibold tracking-[0.08em] uppercase transition-colors ${
                        active
                          ? 'border-[#d99b43] bg-[#d99b43] text-[#0e1512]'
                          : 'border-[#f2f0e8]/18 bg-[#16211c] text-[#d4dcd4] hover:border-[#d99b43]/60'
                      }`}
                    >
                      {c === 'wasd' ? 'WASD' : 'Arrow Keys'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-end">
              <button
                type="button"
                onClick={() => onChange({ ...settings, showFps: !settings.showFps })}
                aria-pressed={settings.showFps}
                className="flex min-h-[40px] w-full cursor-pointer items-center justify-between border border-[#f2f0e8]/18 bg-[#16211c] px-4 text-xs font-semibold tracking-[0.08em] text-[#d4dcd4] uppercase hover:border-[#d99b43]/60"
              >
                <span>FPS Counter</span>
                <span className={settings.showFps ? 'text-[#d99b43]' : 'text-[#6d7a70]'}>
                  {settings.showFps ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="flex justify-end border-t border-[#f2f0e8]/12 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] cursor-pointer bg-[#d99b43] px-7 text-xs font-semibold tracking-[0.1em] text-[#0e1512] uppercase transition-colors hover:bg-[#e8b25d]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function VolumeSlider({
  id,
  label,
  value,
  mutedLabel,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  mutedLabel?: string;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <label htmlFor={id} className="text-xs font-semibold tracking-[0.12em] text-[#a7b3a8] uppercase">
          {label}
        </label>
        <span className="font-mono text-xs tabular-nums text-[#e6c486]">
          {mutedLabel ?? `${Math.round(value * 100)}%`}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={100}
        value={Math.round(value * 100)}
        onChange={(e) => onChange(Number(e.target.value) / 100)}
        className="ore-slider w-full"
      />
    </div>
  );
}
