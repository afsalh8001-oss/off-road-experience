import * as THREE from 'three';

export interface SerializedMudMaskState {
  version: 1;
  mudBuildup: number;
  mudDryness: number;
  mudHood: number;
  mudSides: number;
  mudGlass: number;
  wheelMud: number;
  sideLeftSplats: MudMaskSplat[];
  sideRightSplats: MudMaskSplat[];
  hoodSplats: MudMaskSplat[];
  glassSplats: MudMaskSplat[];
}

export interface MudMaskSplat {
  u: number; // 0..1
  v: number; // 0..1
  rx: number; // px radius
  ry: number;
  rot: number;
  drip: number; // vertical downward drip length in px
  alpha: number; // 0..1 (only reduced by water wash-off!)
  tone: number; // 0..4 color variation
  seed: number;
}

export interface MudMaskController {
  sideLeftTex: THREE.CanvasTexture;
  sideRightTex: THREE.CanvasTexture;
  hoodTex: THREE.CanvasTexture;
  sideGlassTex: THREE.CanvasTexture;
  update: (params: {
    dt: number;
    wheelMudSpray: number;
    speedKmh: number;
    rainIntensity: number;
    inStream: boolean;
    mudBuildup: number;
    mudDryness: number;
    mudHood: number;
    mudSides: number;
    mudGlass: number;
    wheelMud: number;
  }) => { hasSideMud: boolean; hasHoodMud: boolean; hasGlassMud: boolean };
  getCounts: () => { sides: number; hood: number; glass: number };
  serialize: () => Omit<SerializedMudMaskState, 'version' | 'mudBuildup' | 'mudDryness' | 'mudHood' | 'mudSides' | 'mudGlass' | 'wheelMud'>;
  hydrate: (data: Partial<SerializedMudMaskState>) => void;
  clear: () => void;
  dispose: () => void;
}

const SIDE_W = 512;
const SIDE_H = 192;
const HOOD_W = 256;
const HOOD_H = 256;
const GLASS_W = 256;
const GLASS_H = 160;
const MAX_SIDE_SPLATS = 140;
const MAX_HOOD_SPLATS = 85;
const MAX_GLASS_SPLATS = 55;

// Wet Kerala red laterite mud vs dried crusty terracotta colors
const WET_MUD_RGB: ReadonlyArray<[number, number, number]> = [
  [84, 38, 20],
  [70, 31, 16],
  [96, 45, 22],
  [60, 26, 13],
  [104, 52, 26],
];
const DRY_MUD_RGB: ReadonlyArray<[number, number, number]> = [
  [152, 92, 58],
  [138, 82, 52],
  [164, 102, 66],
  [124, 72, 46],
  [172, 112, 74],
];

function lerpMudColor(tone: number, dryness: number, alpha: number): string {
  const idx = Math.max(0, Math.min(WET_MUD_RGB.length - 1, tone | 0));
  const w = WET_MUD_RGB[idx];
  const d = DRY_MUD_RGB[idx];
  const t = Math.max(0, Math.min(1, dryness));
  const r = Math.round(w[0] + (d[0] - w[0]) * t);
  const g = Math.round(w[1] + (d[1] - w[1]) * t);
  const b = Math.round(w[2] + (d[2] - w[2]) * t);
  return `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
}

function drawIrregularSplat(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  s: MudMaskSplat,
  dryness: number,
  streakStretch: number
): void {
  const px = s.u * w;
  const py = s.v * h;
  const col = lerpMudColor(s.tone, dryness, s.alpha);
  const coreCol = lerpMudColor(3, dryness, s.alpha * 0.52);

  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(s.rot);

  // Irregular lobed body using 7 deterministic points around ellipse
  ctx.fillStyle = col;
  ctx.beginPath();
  const lobes = 7;
  for (let i = 0; i <= lobes; i++) {
    const ang = (i / lobes) * Math.PI * 2;
    const n = 0.72 + 0.42 * Math.abs(Math.sin(s.seed * 13.7 + i * 2.31));
    const x = Math.cos(ang) * s.rx * n;
    const y = Math.sin(ang) * s.ry * n;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();

  // Thick gritty core (gives layered mud thickness feel)
  ctx.fillStyle = coreCol;
  ctx.beginPath();
  ctx.ellipse(-s.rx * 0.12, s.ry * 0.08, s.rx * 0.48, s.ry * 0.42, 0, 0, Math.PI * 2);
  ctx.fill();

  // Subtle wet glossy rim highlight when mud is still wet
  if (dryness < 0.65 && s.alpha > 0.35) {
    const wetAlpha = (0.65 - dryness) * 0.32 * s.alpha;
    ctx.fillStyle = `rgba(210,165,125,${wetAlpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(-s.rx * 0.24, -s.ry * 0.24, s.rx * 0.22, s.ry * 0.14, -0.35, 0, Math.PI * 2);
    ctx.fill();
  }

  // Micro peripheral spray droplets
  ctx.fillStyle = col;
  for (let i = 0; i < 4; i++) {
    const ang = s.seed * 6.28 + i * 1.63 + Math.sin(s.seed + i) * 0.4;
    const dist = 1.05 + (i % 3) * 0.48;
    const dx = Math.cos(ang) * s.rx * dist;
    const dy = Math.sin(ang) * s.ry * dist;
    const r = Math.max(1.0, (1.1 + ((s.seed * 17 + i) % 3) * 0.9));
    ctx.beginPath();
    ctx.arc(dx, dy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();

  // Downward gravity drip / rain wash-off vertical streak!
  const dripLen = s.drip + streakStretch * (8 + s.rx * 1.4);
  if (dripLen > 3) {
    const grad = ctx.createLinearGradient(px, py, px, py + dripLen);
    grad.addColorStop(0, lerpMudColor(s.tone, dryness, s.alpha * 0.85));
    grad.addColorStop(0.75, lerpMudColor(s.tone, dryness, s.alpha * 0.38));
    grad.addColorStop(1, lerpMudColor(s.tone, dryness, 0));
    ctx.fillStyle = grad;
    const dw = Math.max(1.8, s.rx * (0.28 - Math.min(0.12, streakStretch * 0.08)));
    ctx.fillRect(px - dw * 0.5, py, dw, dripLen);
  }
}

function makeCanvasTex(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return { canvas, ctx, tex };
}

function sanitizeSplats(raw: unknown, maxLen: number): MudMaskSplat[] {
  if (!Array.isArray(raw)) return [];
  const out: MudMaskSplat[] = [];
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const s = raw[i] as Partial<MudMaskSplat>;
    if (typeof s !== 'object' || s === null) continue;
    const u = Number(s.u);
    const v = Number(s.v);
    const rx = Number(s.rx);
    const ry = Number(s.ry);
    const alpha = Number(s.alpha);
    if (!Number.isFinite(u) || !Number.isFinite(v) || !Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(alpha)) continue;
    if (alpha <= 0.02) continue;
    out.push({
      u: Math.max(0, Math.min(1, u)),
      v: Math.max(0, Math.min(1, v)),
      rx: Math.max(2, Math.min(48, rx)),
      ry: Math.max(2, Math.min(48, ry)),
      rot: Number.isFinite(Number(s.rot)) ? Number(s.rot) : 0,
      drip: Math.max(0, Math.min(80, Number.isFinite(Number(s.drip)) ? Number(s.drip) : 0)),
      alpha: Math.max(0.02, Math.min(1, alpha)),
      tone: Math.max(0, Math.min(4, Math.floor(Number(s.tone) || 0))),
      seed: Number.isFinite(Number(s.seed)) ? Number(s.seed) : i * 0.37,
    });
  }
  return out;
}

/**
 * Dynamic persistent offscreen CanvasTexture mud mask controller for the 4x4 body:
 * - Left & right flanks/arches/doors (wheel splash fans, drips & stream rinse!)
 * - Upward-facing hood/roof panels (flung splats that wash off FASTER in rain!)
 * - Lower side door glass (directional wheel spray!)
 * - Zero automatic fading: mud dries lighter terracotta and stays stuck until rain/stream washes it off.
 */
export function createMudMaskController(isSoftwareGl = false): MudMaskController {
  const sideL = makeCanvasTex(SIDE_W, SIDE_H);
  const sideR = makeCanvasTex(SIDE_W, SIDE_H);
  const hood = makeCanvasTex(HOOD_W, HOOD_H);
  const glass = makeCanvasTex(GLASS_W, GLASS_H);

  const sideLeftSplats: MudMaskSplat[] = [];
  const sideRightSplats: MudMaskSplat[] = [];
  const hoodSplats: MudMaskSplat[] = [];
  const glassSplats: MudMaskSplat[] = [];

  let spawnAccumSide = 0;
  let spawnAccumHood = 0;
  let spawnAccumGlass = 0;
  let dirty = true;
  let redrawAccum = 0;
  let lastDryness = -1;
  let streakStretch = 0;
  let wasCleared = true;

  const spawnSideSplat = (list: MudMaskSplat[], intensity: number, speedKmh: number) => {
    // Cluster around front & rear wheel arches (u ~ 0.16..0.28 and 0.68..0.82), climbing higher at speed
    const rear = Math.random() < 0.56;
    const uBase = rear ? 0.08 + Math.random() * 0.34 : 0.52 + Math.random() * 0.42;
    const speedLift = Math.min(1, speedKmh / 35);
    const v = 0.96 - Math.pow(Math.random(), 0.72 + (1 - speedLift) * 0.6) * (0.58 + speedLift * 0.38);
    const rx = 5 + Math.random() * (12 + intensity * 12);
    list.push({
      u: Math.max(0.02, Math.min(0.98, uBase)),
      v: Math.max(0.06, Math.min(0.98, v)),
      rx,
      ry: rx * (0.55 + Math.random() * 0.55),
      rot: (Math.random() - 0.5) * 1.1,
      drip: Math.random() < 0.55 ? 8 + Math.random() * 28 : 2,
      alpha: 0.65 + Math.random() * 0.32,
      tone: Math.floor(Math.random() * WET_MUD_RGB.length),
      seed: Math.random() * 100,
    });
    if (list.length > MAX_SIDE_SPLATS) list.shift();
  };

  const spawnHoodSplat = (intensity: number) => {
    const edgeBias = Math.random() < 0.65 ? (Math.random() < 0.5 ? Math.random() * 0.28 : 0.72 + Math.random() * 0.28) : Math.random();
    const rx = 4 + Math.random() * (9 + intensity * 8);
    hoodSplats.push({
      u: edgeBias,
      v: 0.15 + Math.random() * 0.78,
      rx,
      ry: rx * (0.65 + Math.random() * 0.5),
      rot: Math.random() * Math.PI,
      drip: Math.random() < 0.25 ? 6 + Math.random() * 12 : 0,
      alpha: 0.55 + Math.random() * 0.35,
      tone: Math.floor(Math.random() * WET_MUD_RGB.length),
      seed: Math.random() * 100,
    });
    if (hoodSplats.length > MAX_HOOD_SPLATS) hoodSplats.shift();
  };

  const spawnGlassSplat = (intensity: number, speedKmh: number) => {
    const reach = Math.min(1, speedKmh / 35);
    const rx = 4 + Math.random() * (7 + intensity * 6);
    glassSplats.push({
      u: 0.06 + Math.random() * 0.88,
      v: 0.96 - Math.pow(Math.random(), 0.95) * (0.42 + reach * 0.42),
      rx,
      ry: rx * (0.68 + Math.random() * 0.5),
      rot: (Math.random() - 0.5) * 1.2,
      drip: Math.random() < 0.45 ? 10 + Math.random() * 22 : 2,
      alpha: 0.52 + Math.random() * 0.34,
      tone: Math.floor(Math.random() * WET_MUD_RGB.length),
      seed: Math.random() * 100,
    });
    if (glassSplats.length > MAX_GLASS_SPLATS) glassSplats.shift();
  };

  const renderList = (
    target: { ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture },
    w: number,
    h: number,
    list: MudMaskSplat[],
    dryness: number,
    isHood: boolean
  ) => {
    const { ctx, tex } = target;
    ctx.clearRect(0, 0, w, h);
    for (let i = 0; i < list.length; i++) {
      drawIrregularSplat(ctx, w, h, list[i], dryness, isHood ? streakStretch * 0.4 : streakStretch);
    }
    // Rain wash-off streaks: carve subtle clean vertical runoff channels through mud
    if (!isHood && streakStretch > 0.1 && list.length > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = `rgba(0,0,0,${Math.min(0.45, streakStretch * 0.36).toFixed(3)})`;
      for (let i = 0; i < 18; i++) {
        const sx = ((i * 53 + 17) % w);
        const sw = 1.6 + (i % 3) * 1.4;
        ctx.fillRect(sx, 0, sw, h);
      }
      ctx.restore();
    }
    tex.needsUpdate = true;
  };

  const washList = (list: MudMaskSplat[], rate: number, minV = 0) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const s = list[i];
      if (s.v < minV) continue;
      s.alpha -= rate;
      if (rate > 0.002) {
        s.drip = Math.min(60, s.drip + rate * 42);
      }
      if (s.alpha <= 0.03) {
        list.splice(i, 1);
      }
    }
  };

  const update: MudMaskController['update'] = (p) => {
    const dt = Math.max(0.001, Math.min(0.12, p.dt));
    const speedFactor = Math.min(2.2, p.speedKmh / 20);

    // 1. Live wheel mud splashes stick where they hit (no auto-fade!)
    if (p.wheelMudSpray > 0.08 && p.speedKmh > 1.2) {
      spawnAccumSide += dt * (2.6 + p.wheelMudSpray * 7.5) * Math.max(0.35, speedFactor);
      while (spawnAccumSide >= 1) {
        spawnAccumSide -= 1;
        spawnSideSplat(sideLeftSplats, p.wheelMudSpray, p.speedKmh);
        spawnSideSplat(sideRightSplats, p.wheelMudSpray, p.speedKmh);
        dirty = true;
      }
      spawnAccumHood += dt * (0.65 + p.wheelMudSpray * 2.2) * Math.max(0.25, speedFactor);
      while (spawnAccumHood >= 1) {
        spawnAccumHood -= 1;
        spawnHoodSplat(p.wheelMudSpray);
        dirty = true;
      }
      spawnAccumGlass += dt * (0.55 + p.wheelMudSpray * 2.0) * Math.max(0.25, speedFactor);
      while (spawnAccumGlass >= 1) {
        spawnAccumGlass -= 1;
        spawnGlassSplat(p.wheelMudSpray, p.speedKmh);
        dirty = true;
      }
    }

    // 2. Rain washes mud off in downward streaks — FASTER on upward-facing hood/roof than vertical flanks!
    if (p.rainIntensity > 0.05) {
      streakStretch = Math.min(1.0, streakStretch + dt * (0.28 + p.rainIntensity * 0.55));
      washList(hoodSplats, (0.042 + p.rainIntensity * 0.14) * dt);
      washList(sideLeftSplats, (0.014 + p.rainIntensity * 0.048) * dt);
      washList(sideRightSplats, (0.014 + p.rainIntensity * 0.048) * dt);
      washList(glassSplats, (0.02 + p.rainIntensity * 0.068) * dt);
      dirty = true;
    } else if (streakStretch > 0.01) {
      // Frozen dried drip streaks stay faintly painted when rain stops (no sudden pop)
      streakStretch = Math.max(0.0, streakStretch - dt * 0.02);
    }

    // 3. Clean stream water rinses lower body flanks near wheel level!
    if (p.inStream && p.speedKmh > 0.8) {
      const rinseRate = (0.095 + 0.05 * speedFactor) * dt;
      washList(sideLeftSplats, rinseRate, 0.56);
      washList(sideRightSplats, rinseRate, 0.56);
      dirty = true;
    }

    // Re-render when mud color shifts noticeably as it dries (wet dark glossy -> dry crusty terracotta)
    if (Math.abs(p.mudDryness - lastDryness) > 0.04 && (sideLeftSplats.length || hoodSplats.length || glassSplats.length)) {
      dirty = true;
    }

    const total = sideLeftSplats.length + sideRightSplats.length + hoodSplats.length + glassSplats.length;
    if (total === 0) {
      if (!wasCleared) {
        sideL.ctx.clearRect(0, 0, SIDE_W, SIDE_H);
        sideR.ctx.clearRect(0, 0, SIDE_W, SIDE_H);
        hood.ctx.clearRect(0, 0, HOOD_W, HOOD_H);
        glass.ctx.clearRect(0, 0, GLASS_W, GLASS_H);
        sideL.tex.needsUpdate = true;
        sideR.tex.needsUpdate = true;
        hood.tex.needsUpdate = true;
        glass.tex.needsUpdate = true;
        wasCleared = true;
        dirty = false;
      }
      return { hasSideMud: false, hasHoodMud: false, hasGlassMud: false };
    }

    wasCleared = false;
    redrawAccum += dt;
    const minInterval = isSoftwareGl ? 0.24 : 0.1;
    if (dirty && redrawAccum >= minInterval) {
      redrawAccum = 0;
      dirty = false;
      lastDryness = p.mudDryness;
      renderList(sideL, SIDE_W, SIDE_H, sideLeftSplats, p.mudDryness, false);
      renderList(sideR, SIDE_W, SIDE_H, sideRightSplats, p.mudDryness, false);
      renderList(hood, HOOD_W, HOOD_H, hoodSplats, p.mudDryness, true);
      renderList(glass, GLASS_W, GLASS_H, glassSplats, p.mudDryness, false);
    }

    return {
      hasSideMud: sideLeftSplats.length > 0 || sideRightSplats.length > 0,
      hasHoodMud: hoodSplats.length > 0,
      hasGlassMud: glassSplats.length > 0,
    };
  };

  return {
    sideLeftTex: sideL.tex,
    sideRightTex: sideR.tex,
    hoodTex: hood.tex,
    sideGlassTex: glass.tex,
    update,
    getCounts: () => ({
      sides: sideLeftSplats.length + sideRightSplats.length,
      hood: hoodSplats.length,
      glass: glassSplats.length,
    }),
    serialize: () => ({
      sideLeftSplats: sideLeftSplats.slice(-MAX_SIDE_SPLATS),
      sideRightSplats: sideRightSplats.slice(-MAX_SIDE_SPLATS),
      hoodSplats: hoodSplats.slice(-MAX_HOOD_SPLATS),
      glassSplats: glassSplats.slice(-MAX_GLASS_SPLATS),
    }),
    hydrate: (data) => {
      sideLeftSplats.length = 0;
      sideRightSplats.length = 0;
      hoodSplats.length = 0;
      glassSplats.length = 0;
      sideLeftSplats.push(...sanitizeSplats(data.sideLeftSplats, MAX_SIDE_SPLATS));
      sideRightSplats.push(...sanitizeSplats(data.sideRightSplats, MAX_SIDE_SPLATS));
      hoodSplats.push(...sanitizeSplats(data.hoodSplats, MAX_HOOD_SPLATS));
      glassSplats.push(...sanitizeSplats(data.glassSplats, MAX_GLASS_SPLATS));
      const d = typeof data.mudDryness === 'number' ? data.mudDryness : 0.7;
      lastDryness = -1;
      dirty = true;
      redrawAccum = 999;
      wasCleared = false;
      renderList(sideL, SIDE_W, SIDE_H, sideLeftSplats, d, false);
      renderList(sideR, SIDE_W, SIDE_H, sideRightSplats, d, false);
      renderList(hood, HOOD_W, HOOD_H, hoodSplats, d, true);
      renderList(glass, GLASS_W, GLASS_H, glassSplats, d, false);
    },
    clear: () => {
      sideLeftSplats.length = 0;
      sideRightSplats.length = 0;
      hoodSplats.length = 0;
      glassSplats.length = 0;
      dirty = true;
      wasCleared = false;
    },
    dispose: () => {
      sideL.tex.dispose();
      sideR.tex.dispose();
      hood.tex.dispose();
      glass.tex.dispose();
    },
  };
}
