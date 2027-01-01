import type { SurfaceType } from './settings';

export type WeatherPhase =
  | 'clear'
  | 'gathering'
  | 'drizzle'
  | 'heavy_rain'
  | 'clearing'
  | 'mist';

export interface IndiaClockInfo {
  hour: number;
  minute: number;
  second: number;
  hourFloat: number;
  timeLabel: string;     // "HH:MM"
  timeSecLabel: string;  // "HH:MM:SS"
  dateLabel: string;     // "31 Dec 2026"
  dayLabel: string;      // "Thu"
}

export interface WeatherState {
  phase: WeatherPhase;
  phaseElapsed: number;
  phaseDuration: number;
  rainIntensity: number;      // 0..1
  cloudCover: number;         // 0..1
  wetness: number;            // 0..1 (builds in rain, dries slowly)
  puddleFill: number;         // 0..1 (fills puddles & stream runoff)
  waterfallBoost: number;     // 0..1 (waterfalls stronger after rain)
  rainbowIntensity: number;   // 0..1 (appears after rain when sun is out)
  lightningFlash: number;     // 0..1 instant sky flash decay
  lightningTimer: number;     // countdown to next bolt in heavy rain
  pendingThunder: number;     // delay seconds before rolling thunder plays
  pendingThunderPower: number;
  thunderEventPower: number;  // >0 for the single tick thunder should start
  autoCycle: boolean;
  lastRainTimestamp: number;  // elapsed seconds since last rain ended
}

export interface LightingPalette {
  skyHour: number;
  sunDir: [number, number, number];
  moonDir: [number, number, number];
  sunColor: string;
  sunIntensity: number;
  moonIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  ambientColor: string;
  ambientIntensity: number;
  zenithColor: string;
  horizonColor: string;
  mistWarmColor: string;
  fogColor: string;
  fogNear: number;
  fogFar: number;
  exposure: number;
  starOpacity: number;
  moonOpacity: number;
  cloudCover: number;
  nightFactor: number;        // 0 = full day, 1 = full night
  dawnFactor: number;         // peak around 05:30 - 07:30
  duskFactor: number;         // peak around 17:15 - 19:00
  morningMistFactor: number;  // peak around dawn + morning + wet clearing
  phaseLabel: 'Night' | 'Dawn' | 'Morning' | 'Day' | 'Golden' | 'Dusk';
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0 || 1));
  return t * t * (3 - 2 * t);
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function lerpHex(a: string, b: string, t: number): string {
  const k = clamp01(t);
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(lerp(ar, br, k), lerp(ag, bg, k), lerp(ab, bb, k));
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

/**
 * Returns real Indian Standard Time (Asia/Kolkata) clock & date for the dashboard.
 * Never affected by sky fast-forward (key T).
 */
export function getIndiaDateTime(date: Date = new Date()): IndiaClockInfo {
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    weekday: 'short',
    hour12: false,
  }).formatToParts(date);

  const get = (type: string, fallback: string) =>
    parts.find((p) => p.type === type)?.value ?? fallback;

  const rawHour = Number(get('hour', '8'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute', '0'));
  const second = Number(get('second', '0'));
  const day = get('day', '01');
  const month = get('month', 'Jan');
  const year = get('year', '2026');
  const dayLabel = get('weekday', 'Thu');
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const ss = String(second).padStart(2, '0');

  return {
    hour,
    minute,
    second,
    hourFloat: hour + minute / 60 + second / 3600,
    timeLabel: `${hh}:${mm}`,
    timeSecLabel: `${hh}:${mm}:${ss}`,
    dateLabel: `${day} ${month} ${year}`,
    dayLabel,
  };
}

export function wrapHour(hour: number): number {
  const m = hour % 24;
  return m < 0 ? m + 24 : m;
}

interface Keyframe {
  h: number;
  sunColor: string;
  sunIntensity: number;
  moonIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  ambientColor: string;
  ambientIntensity: number;
  zenithColor: string;
  horizonColor: string;
  mistWarmColor: string;
  fogColor: string;
  exposure: number;
  starOpacity: number;
  moonOpacity: number;
}

const SKY_KEYFRAMES: Keyframe[] = [
  {
    h: 0.0,
    sunColor: '#9ab6ea',
    sunIntensity: 0.0,
    moonIntensity: 0.92,
    hemiSky: '#3b537e',
    hemiGround: '#1b2620',
    hemiIntensity: 0.62,
    ambientColor: '#566d96',
    ambientIntensity: 0.34,
    zenithColor: '#091124',
    horizonColor: '#192942',
    mistWarmColor: '#273f62',
    fogColor: '#131f33',
    exposure: 0.98,
    starOpacity: 1.0,
    moonOpacity: 1.0,
  },
  {
    h: 4.8,
    sunColor: '#9ab6ea',
    sunIntensity: 0.0,
    moonIntensity: 0.78,
    hemiSky: '#3f5780',
    hemiGround: '#1f2b22',
    hemiIntensity: 0.65,
    ambientColor: '#5a7096',
    ambientIntensity: 0.32,
    zenithColor: '#101d38',
    horizonColor: '#2c3d59',
    mistWarmColor: '#6d5466',
    fogColor: '#223146',
    exposure: 1.0,
    starOpacity: 0.85,
    moonOpacity: 0.88,
  },
  {
    h: 6.1, // Sunrise
    sunColor: '#ffaa60',
    sunIntensity: 2.25,
    moonIntensity: 0.05,
    hemiSky: '#b7c7dc',
    hemiGround: '#59634c',
    hemiIntensity: 1.05,
    ambientColor: '#d9c4b0',
    ambientIntensity: 0.28,
    zenithColor: '#1e4278',
    horizonColor: '#f0a668',
    mistWarmColor: '#fac07a',
    fogColor: '#cfaf98',
    exposure: 1.12,
    starOpacity: 0.02,
    moonOpacity: 0.14,
  },
  {
    h: 8.5, // Crisp Munnar Morning
    sunColor: '#ffe0a3',
    sunIntensity: 3.18,
    moonIntensity: 0.0,
    hemiSky: '#dcebff',
    hemiGround: '#828862',
    hemiIntensity: 1.42,
    ambientColor: '#eef2f5',
    ambientIntensity: 0.28,
    zenithColor: '#1f5da0',
    horizonColor: '#b7d4e6',
    mistWarmColor: '#f6dfba',
    fogColor: '#c3d7e3',
    exposure: 1.18,
    starOpacity: 0.0,
    moonOpacity: 0.0,
  },
  {
    h: 12.5, // Noon
    sunColor: '#fff5e0',
    sunIntensity: 3.45,
    moonIntensity: 0.0,
    hemiSky: '#e4f0ff',
    hemiGround: '#858e66',
    hemiIntensity: 1.5,
    ambientColor: '#f2f5f8',
    ambientIntensity: 0.28,
    zenithColor: '#18529c',
    horizonColor: '#bdd8eb',
    mistWarmColor: '#f9eed4',
    fogColor: '#c2d8e6',
    exposure: 1.2,
    starOpacity: 0.0,
    moonOpacity: 0.0,
  },
  {
    h: 16.5, // Warm Afternoon
    sunColor: '#ffd48a',
    sunIntensity: 2.95,
    moonIntensity: 0.0,
    hemiSky: '#dce2f0',
    hemiGround: '#7a7852',
    hemiIntensity: 1.28,
    ambientColor: '#f0e2ce',
    ambientIntensity: 0.28,
    zenithColor: '#4a759f',
    horizonColor: '#e2cba9',
    mistWarmColor: '#f7c580',
    fogColor: '#d0c4b1',
    exposure: 1.15,
    starOpacity: 0.0,
    moonOpacity: 0.0,
  },
  {
    h: 18.1, // Golden Sunset (deep twilight indigo zenith -> luminous amber-peach horizon!)
    sunColor: '#ff9650',
    sunIntensity: 2.15,
    moonIntensity: 0.08,
    hemiSky: '#9a9eb8',
    hemiGround: '#4e483c',
    hemiIntensity: 0.94,
    ambientColor: '#c9a48f',
    ambientIntensity: 0.28,
    zenithColor: '#1d3266',
    horizonColor: '#ea9b5c',
    mistWarmColor: '#ffb162',
    fogColor: '#8d7578',
    exposure: 1.09,
    starOpacity: 0.0,
    moonOpacity: 0.18,
  },
  {
    h: 19.2, // Dusk
    sunColor: '#9e84b8',
    sunIntensity: 0.18,
    moonIntensity: 0.65,
    hemiSky: '#4a5c8a',
    hemiGround: '#242b29',
    hemiIntensity: 0.72,
    ambientColor: '#66759c',
    ambientIntensity: 0.34,
    zenithColor: '#13203d',
    horizonColor: '#3e4a6a',
    mistWarmColor: '#6d5066',
    fogColor: '#24314a',
    exposure: 1.02,
    starOpacity: 0.78,
    moonOpacity: 0.85,
  },
  {
    h: 24.0,
    sunColor: '#9ab6ea',
    sunIntensity: 0.0,
    moonIntensity: 0.92,
    hemiSky: '#3b537e',
    hemiGround: '#1b2620',
    hemiIntensity: 0.62,
    ambientColor: '#566d96',
    ambientIntensity: 0.34,
    zenithColor: '#091124',
    horizonColor: '#192942',
    mistWarmColor: '#273f62',
    fogColor: '#131f33',
    exposure: 0.98,
    starOpacity: 1.0,
    moonOpacity: 1.0,
  },
];

/**
 * Evaluates full sky, lighting, fog, moon/star & atmospheric palette for a given IST hour (0..24),
 * blended smoothly with overcast cloud cover, heavy rain darkening, and lightning flash spikes.
 */
export function evaluateDayNightLighting(
  rawHour: number,
  rainIntensity = 0,
  cloudCover = 0,
  lightningFlash = 0,
  morningMistBoost = 0
): LightingPalette {
  const skyHour = wrapHour(rawHour);
  const rain = clamp01(rainIntensity);
  const cloud = clamp01(Math.max(cloudCover, rain * 0.92));
  const bolt = clamp01(lightningFlash);

  let a = SKY_KEYFRAMES[0];
  let b = SKY_KEYFRAMES[SKY_KEYFRAMES.length - 1];
  for (let i = 0; i < SKY_KEYFRAMES.length - 1; i++) {
    if (skyHour >= SKY_KEYFRAMES[i].h && skyHour <= SKY_KEYFRAMES[i + 1].h) {
      a = SKY_KEYFRAMES[i];
      b = SKY_KEYFRAMES[i + 1];
      break;
    }
  }
  const t = clamp01((skyHour - a.h) / (b.h - a.h || 1));

  // Sun arc rises East (+X) around 06:00, zenith at 12:15, sets West (-X) around 18:15
  // Keep gentle forward arc (+Z) so sun/golden glow & moon sit naturally above the mountain horizon ahead
  const sunAngle = ((skyHour - 6.0) / 12.2) * Math.PI;
  const sunElev = Math.sin(sunAngle);
  const sunAz = Math.cos(sunAngle);
  const sunDir = normalize3(sunAz * 0.80, Math.max(-0.35, sunElev * 0.90), 0.36);

  // Moon sits roughly opposite the sun along the upper forward valley arc
  const moonAngle = sunAngle + Math.PI;
  const moonElev = Math.sin(moonAngle);
  const moonDir = normalize3(Math.cos(moonAngle) * 0.56, Math.max(0.24, moonElev * 0.72), 0.62);

  const nightFactor =
    skyHour < 5.1 || skyHour > 19.3
      ? 1
      : skyHour < 6.4
      ? 1 - smoothstep(5.1, 6.4, skyHour)
      : skyHour > 18.0
      ? smoothstep(18.0, 19.3, skyHour)
      : 0;

  const dawnFactor = Math.exp(-Math.pow((skyHour - 6.3) / 1.15, 2));
  const duskFactor = Math.exp(-Math.pow((skyHour - 18.1) / 0.95, 2));
  const morningMistFactor = clamp01(
    Math.exp(-Math.pow((skyHour - 6.8) / 2.2, 2)) * 0.85 + morningMistBoost * 0.65 + rain * 0.35
  );

  // Base interpolated values
  let sunColor = lerpHex(a.sunColor, b.sunColor, t);
  let sunIntensity = lerp(a.sunIntensity, b.sunIntensity, t);
  const moonIntensity = lerp(a.moonIntensity, b.moonIntensity, t);
  let hemiSky = lerpHex(a.hemiSky, b.hemiSky, t);
  let hemiGround = lerpHex(a.hemiGround, b.hemiGround, t);
  let hemiIntensity = lerp(a.hemiIntensity, b.hemiIntensity, t);
  let ambientColor = lerpHex(a.ambientColor, b.ambientColor, t);
  let ambientIntensity = lerp(a.ambientIntensity, b.ambientIntensity, t);
  let zenithColor = lerpHex(a.zenithColor, b.zenithColor, t);
  let horizonColor = lerpHex(a.horizonColor, b.horizonColor, t);
  const mistWarmColor = lerpHex(a.mistWarmColor, b.mistWarmColor, t);
  let fogColor = lerpHex(a.fogColor, b.fogColor, t);
  let exposure = lerp(a.exposure, b.exposure, t);
  let starOpacity = lerp(a.starOpacity, b.starOpacity, t);
  let moonOpacity = lerp(a.moonOpacity, b.moonOpacity, t);

  // Overcast clouds & monsoon rain darkening (rich moody blue-slate storm atmosphere, never flat pale grey!)
  const stormDarken = cloud * 0.66 + rain * 0.28;
  const stormZenith = nightFactor > 0.5 ? '#0a101a' : '#24303e';
  const stormHorizon = nightFactor > 0.5 ? '#152030' : '#4a5a68';
  zenithColor = lerpHex(zenithColor, stormZenith, stormDarken);
  horizonColor = lerpHex(horizonColor, stormHorizon, stormDarken);
  fogColor = lerpHex(fogColor, nightFactor > 0.5 ? '#121b28' : '#586876', stormDarken * 0.88);
  hemiSky = lerpHex(hemiSky, nightFactor > 0.5 ? '#485970' : '#8598aa', stormDarken * 0.72);
  hemiGround = lerpHex(hemiGround, nightFactor > 0.5 ? '#1f2824' : '#424c44', stormDarken * 0.6);
  sunIntensity *= 1 - cloud * 0.68 - rain * 0.16;
  hemiIntensity *= 1 - rain * 0.18;
  exposure *= 1 - rain * 0.08;
  starOpacity *= 1 - cloud * 0.92;
  moonOpacity *= 1 - cloud * 0.78;

  // Lightning flash lifts scene briefly with crisp blue-white glare
  if (bolt > 0.01) {
    sunColor = lerpHex(sunColor, '#dceaff', bolt * 0.85);
    sunIntensity += bolt * 3.8;
    hemiIntensity += bolt * 1.65;
    ambientColor = lerpHex(ambientColor, '#d5e6ff', bolt * 0.75);
    ambientIntensity += bolt * 0.8;
    horizonColor = lerpHex(horizonColor, '#b8cff0', bolt * 0.65);
    zenithColor = lerpHex(zenithColor, '#647fa8', bolt * 0.55);
    fogColor = lerpHex(fogColor, '#9cb6d8', bolt * 0.55);
    exposure += bolt * 0.25;
  }

  // Fog pulls closer during heavy rain and dense morning mist (while staying readable in front of the truck)
  const fogNear = Math.max(48, 165 - rain * 88 - morningMistFactor * 42);
  const fogFar = Math.max(195, 740 - rain * 365 - morningMistFactor * 145);

  const phaseLabel: LightingPalette['phaseLabel'] =
    nightFactor > 0.78
      ? 'Night'
      : skyHour >= 5.0 && skyHour < 7.2
      ? 'Dawn'
      : skyHour >= 7.2 && skyHour < 10.5
      ? 'Morning'
      : skyHour >= 10.5 && skyHour < 16.5
      ? 'Day'
      : skyHour >= 16.5 && skyHour < 18.4
      ? 'Golden'
      : 'Dusk';

  return {
    skyHour,
    sunDir,
    moonDir,
    sunColor,
    sunIntensity,
    moonIntensity,
    hemiSky,
    hemiGround,
    hemiIntensity,
    ambientColor,
    ambientIntensity,
    zenithColor,
    horizonColor,
    mistWarmColor,
    fogColor,
    fogNear,
    fogFar,
    exposure,
    starOpacity,
    moonOpacity,
    cloudCover: cloud,
    nightFactor,
    dawnFactor,
    duskFactor,
    morningMistFactor,
    phaseLabel,
  };
}

export function createInitialWeatherState(initialPhase: WeatherPhase = 'clear'): WeatherState {
  const durations: Record<WeatherPhase, number> = {
    clear: 75,
    gathering: 28,
    drizzle: 32,
    heavy_rain: 48,
    clearing: 40,
    mist: 42,
  };
  const baseRain =
    initialPhase === 'heavy_rain' ? 1.0 : initialPhase === 'drizzle' ? 0.42 : 0.0;
  const baseCloud =
    initialPhase === 'heavy_rain'
      ? 1.0
      : initialPhase === 'drizzle'
      ? 0.8
      : initialPhase === 'gathering'
      ? 0.65
      : initialPhase === 'clearing'
      ? 0.45
      : 0.14;
  const baseWet =
    initialPhase === 'heavy_rain'
      ? 0.92
      : initialPhase === 'drizzle'
      ? 0.48
      : initialPhase === 'clearing'
      ? 0.72
      : 0.0;

  return {
    phase: initialPhase,
    phaseElapsed: 0,
    phaseDuration: durations[initialPhase],
    rainIntensity: baseRain,
    cloudCover: baseCloud,
    wetness: baseWet,
    puddleFill: baseWet,
    waterfallBoost: initialPhase === 'clearing' || initialPhase === 'heavy_rain' ? 0.85 : 0.0,
    rainbowIntensity: initialPhase === 'clearing' ? 0.85 : 0.0,
    lightningFlash: 0,
    lightningTimer: 5.5,
    pendingThunder: -1,
    pendingThunderPower: 0,
    thunderEventPower: 0,
    autoCycle: true,
    lastRainTimestamp: initialPhase === 'clearing' ? 12 : 999,
  };
}

const WEATHER_ORDER: WeatherPhase[] = [
  'clear',
  'gathering',
  'drizzle',
  'heavy_rain',
  'clearing',
];

const WEATHER_DURATIONS: Record<WeatherPhase, number> = {
  clear: 80,
  gathering: 28,
  drizzle: 30,
  heavy_rain: 48,
  clearing: 46,
  mist: 38,
};

/**
 * Advances automatic monsoon weather progression, wetness, puddle filling, waterfall boost,
 * post-rain rainbow fade, lightning strikes and delayed rolling thunder.
 */
export function stepWeatherState(
  state: WeatherState,
  dt: number,
  skyHour: number,
  rand: () => number = Math.random
): void {
  const safeDt = Math.max(0, Math.min(0.25, dt));
  state.thunderEventPower = 0;
  state.phaseElapsed += safeDt;

  if (state.autoCycle && state.phaseElapsed >= state.phaseDuration) {
    state.phaseElapsed = 0;
    const idx = WEATHER_ORDER.indexOf(state.phase);
    const next = WEATHER_ORDER[(idx + 1) % WEATHER_ORDER.length];
    state.phase = next;
    state.phaseDuration = WEATHER_DURATIONS[next] * (0.82 + rand() * 0.36);
    if (next === 'clearing') {
      state.lastRainTimestamp = 0;
    }
  }

  // Smooth target rain & clouds per weather phase
  const targetRain =
    state.phase === 'heavy_rain'
      ? 1.0
      : state.phase === 'drizzle'
      ? 0.42
      : state.phase === 'clearing'
      ? Math.max(0, 0.28 * (1 - state.phaseElapsed / Math.max(1, state.phaseDuration * 0.5)))
      : 0.0;

  const targetCloud =
    state.phase === 'heavy_rain'
      ? 1.0
      : state.phase === 'drizzle'
      ? 0.84
      : state.phase === 'gathering'
      ? 0.32 + 0.52 * clamp01(state.phaseElapsed / Math.max(1, state.phaseDuration))
      : state.phase === 'clearing'
      ? 0.72 - 0.5 * clamp01(state.phaseElapsed / Math.max(1, state.phaseDuration))
      : state.phase === 'mist'
      ? 0.35
      : 0.14;

  const rRate = 1 - Math.exp(-safeDt * 0.55);
  state.rainIntensity = clamp01(lerp(state.rainIntensity, targetRain, rRate));
  state.cloudCover = clamp01(lerp(state.cloudCover, targetCloud, 1 - Math.exp(-safeDt * 0.35)));

  // Wetness & puddle fill accumulate briskly during rain, dry gradually afterward
  if (state.rainIntensity > 0.05) {
    state.wetness = clamp01(state.wetness + safeDt * (0.04 + state.rainIntensity * 0.12));
    state.puddleFill = clamp01(state.puddleFill + safeDt * (0.03 + state.rainIntensity * 0.09));
    state.waterfallBoost = clamp01(state.waterfallBoost + safeDt * (0.05 + state.rainIntensity * 0.1));
    state.lastRainTimestamp = 0;
  } else {
    state.lastRainTimestamp += safeDt;
    state.wetness = clamp01(state.wetness - safeDt * 0.012);
    state.puddleFill = clamp01(state.puddleFill - safeDt * 0.008);
    // Waterfalls remain strong for a while after rain before easing back
    if (state.lastRainTimestamp > 18) {
      state.waterfallBoost = clamp01(state.waterfallBoost - safeDt * 0.018);
    }
  }

  // Rainbow appears gracefully after rain when the sun is up (06:15..17:50)
  const sunUp = skyHour >= 6.2 && skyHour <= 17.8;
  const targetRainbow =
    sunUp && (state.phase === 'clearing' || (state.lastRainTimestamp < 42 && state.rainIntensity < 0.25))
      ? 0.92 * clamp01(1 - state.lastRainTimestamp / 48)
      : 0;
  state.rainbowIntensity = clamp01(
    lerp(state.rainbowIntensity, targetRainbow, 1 - Math.exp(-safeDt * 0.9))
  );

  // Lightning & delayed rolling thunder during heavy monsoon rain (or strong drizzle)
  state.lightningFlash = Math.max(0, state.lightningFlash - safeDt * 2.8);
  if (state.pendingThunder >= 0) {
    state.pendingThunder -= safeDt;
    if (state.pendingThunder <= 0) {
      state.thunderEventPower = state.pendingThunderPower;
      state.pendingThunder = -1;
    }
  }
  if (state.rainIntensity > 0.62) {
    state.lightningTimer -= safeDt;
    if (state.lightningTimer <= 0) {
      state.lightningTimer = 7.5 + rand() * 11.5;
      const power = 0.6 + rand() * 0.4;
      state.lightningFlash = power;
      state.pendingThunder = 0.35 + rand() * 1.45; // sound travels slower than light!
      state.pendingThunderPower = power;
    }
  } else {
    state.lightningTimer = Math.max(state.lightningTimer, 3.5);
  }
}

export function getWeatherLabel(phase: WeatherPhase): string {
  switch (phase) {
    case 'clear':
      return 'Clear';
    case 'gathering':
      return 'Clouds';
    case 'drizzle':
      return 'Drizzle';
    case 'heavy_rain':
      return 'Monsoon';
    case 'clearing':
      return 'Clearing';
    case 'mist':
      return 'Mist';
  }
}

/**
 * Rain/wet road grip multiplier applied in physics.ts so wet tar/mud feel noticeably slicker.
 */
export function computeWeatherGripMultiplier(
  wetness: number,
  rainIntensity: number,
  surface: SurfaceType
): number {
  const wet = clamp01(Math.max(wetness, rainIntensity * 0.85));
  if (wet <= 0.01) return 1.0;
  if (surface === 'tar') return 1.0 - wet * 0.22;
  if (surface === 'mud') return 1.0 - wet * 0.28;
  if (surface === 'grass') return 1.0 - wet * 0.26;
  return 1.0 - wet * 0.12;
}
