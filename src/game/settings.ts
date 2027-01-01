export type GraphicsPreset = 'low' | 'medium' | 'high';
export type ControlScheme = 'wasd' | 'arrows';
export type CameraMode = 'chase' | 'cockpit';
export type SurfaceType = 'tar' | 'mud' | 'grass' | 'stream';
export type PaintColorId = 'forest' | 'terracotta' | 'slate' | 'gold';

export interface PaintColorOption {
  id: PaintColorId;
  label: string;
  bodyHex: number;
  swatchHex: string;
  roofHex: number;
}

export const PAINT_COLORS: readonly PaintColorOption[] = [
  {
    id: 'forest',
    label: 'Forest Green',
    bodyHex: 0x1f5236,
    swatchHex: '#1f5236',
    roofHex: 0xd6c7ab,
  },
  {
    id: 'terracotta',
    label: 'Canyon Clay',
    bodyHex: 0xa24524,
    swatchHex: '#a24524',
    roofHex: 0xdcd0b8,
  },
  {
    id: 'slate',
    label: 'Highland Slate',
    bodyHex: 0x264e68,
    swatchHex: '#264e68',
    roofHex: 0xd8ceb9,
  },
  {
    id: 'gold',
    label: 'Munnar Tea Gold',
    bodyHex: 0xb88928,
    swatchHex: '#b88928',
    roofHex: 0xe8dec5,
  },
];

export interface GraphicsEffects {
  shadows: boolean;
  godRays: boolean;
  bloom: boolean;
  reflections: boolean;
  parallaxMud: boolean;
  waterRipples: boolean;
  volumetricDust: boolean;
  heatHaze: boolean;
  motionBlur: boolean;
  leafTranslucency: boolean;
  clearcoatFlake: boolean;
}

export interface GameSettings {
  preset: GraphicsPreset;
  effects: GraphicsEffects;
  volume: number;
  engineVolume: number;
  effectsVolume: number;
  environmentVolume: number;
  muted: boolean;
  controls: ControlScheme;
  cameraSensitivity: number;
  showFps: boolean;
  paintColor: PaintColorId;
}

export const SETTINGS_STORAGE_KEY = 'offroad_experience_settings_v3';

// Every visual feature and effect stays permanently ON across all presets;
// presets scale rendering resolution and shadow-map quality only.
export const ALL_EFFECTS_ON: GraphicsEffects = {
  shadows: true,
  godRays: true,
  bloom: true,
  reflections: true,
  parallaxMud: true,
  waterRipples: true,
  volumetricDust: true,
  heatHaze: true,
  motionBlur: true,
  leafTranslucency: true,
  clearcoatFlake: true,
};

export const PRESET_EFFECTS: Record<GraphicsPreset, GraphicsEffects> = {
  low: { ...ALL_EFFECTS_ON },
  medium: { ...ALL_EFFECTS_ON },
  high: { ...ALL_EFFECTS_ON },
};

export function createDefaultSettings(): GameSettings {
  return {
    preset: 'medium',
    effects: { ...ALL_EFFECTS_ON },
    volume: 0.72,
    engineVolume: 0.85,
    effectsVolume: 0.80,
    environmentVolume: 0.70,
    muted: false,
    controls: 'wasd',
    cameraSensitivity: 1.0,
    showFps: true,
    paintColor: 'forest',
  };
}

export function applyPreset(settings: GameSettings, preset: GraphicsPreset): GameSettings {
  return {
    ...settings,
    preset,
    effects: { ...ALL_EFFECTS_ON },
  };
}

export function sanitizeSettings(raw: unknown): GameSettings {
  const fallback = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return fallback;
  const src = raw as Partial<GameSettings>;
  const preset: GraphicsPreset =
    src.preset === 'low' || src.preset === 'medium' || src.preset === 'high'
      ? src.preset
      : fallback.preset;
  const clamp01 = (val: unknown, fb: number): number =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(0, Math.min(1, val)) : fb;
  const volume = clamp01(src.volume, fallback.volume);
  const engineVolume = clamp01(src.engineVolume, fallback.engineVolume);
  const effectsVolume = clamp01(src.effectsVolume, fallback.effectsVolume);
  const environmentVolume = clamp01(src.environmentVolume, fallback.environmentVolume);
  const cameraSensitivity =
    typeof src.cameraSensitivity === 'number' && Number.isFinite(src.cameraSensitivity)
      ? Math.max(0.3, Math.min(2.0, src.cameraSensitivity))
      : fallback.cameraSensitivity;
  const controls: ControlScheme =
    src.controls === 'wasd' || src.controls === 'arrows' ? src.controls : fallback.controls;
  const paintColor: PaintColorId =
    src.paintColor === 'forest' || src.paintColor === 'terracotta' || src.paintColor === 'slate'
      ? src.paintColor
      : fallback.paintColor;
  return {
    preset,
    effects: { ...ALL_EFFECTS_ON },
    volume,
    engineVolume,
    effectsVolume,
    environmentVolume,
    muted: typeof src.muted === 'boolean' ? src.muted : fallback.muted,
    controls,
    cameraSensitivity,
    showFps: typeof src.showFps === 'boolean' ? src.showFps : fallback.showFps,
    paintColor,
  };
}

export function loadSettings(): GameSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return createDefaultSettings();
    return sanitizeSettings(JSON.parse(raw));
  } catch {
    return createDefaultSettings();
  }
}

export function saveSettings(settings: GameSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}
