import * as THREE from 'three';
import { applyWiperPassToMud } from '../drivingRealism';

interface RainDrop {
  x: number; // 0..1 across windscreen width
  y: number; // 0..1 top->bottom
  r: number; // radius in px
  vy: number; // speed down glass (0..1 per sec)
  streak: number; // streak tail length in px
  alpha: number;
  wobble: number;
}

interface SplashRipple {
  x: number;
  y: number;
  r: number;
  maxR: number;
  alpha: number;
}

export interface SerializedWindscreenMudSplat {
  x: number; // 0..1 canvas X
  y: number; // 0..1 canvas Y
  rx: number;
  ry: number;
  rot: number;
  color: string;
  alpha: number; // 0..1
  smear: number; // 0..1 curved smear buildup from wiper passes
  tone: number;
  specks: Array<{ ox: number; oy: number; r: number }>;
  dry: boolean;
}

export interface WindscreenRainController {
  texture: THREE.CanvasTexture;
  update: (
    dt: number,
    rainIntensity: number,
    wipersOn: boolean,
    wiperPhase: number,
    speedKmh: number,
    wheelMudFactor?: number,
    washerActive?: boolean,
    mudDryness?: number
  ) => boolean; // returns true while any drops/mud/washer/smear remain visible
  getMudCount: () => number;
  getSmearStrength: () => number;
  serialize: () => SerializedWindscreenMudSplat[];
  hydrate: (splats: SerializedWindscreenMudSplat[], smearLevel?: number) => void;
  clear: () => void;
  dispose: () => void;
}

const MAX_DROPS = 115;
const MAX_RIPPLES = 20;
const MAX_MUD_SPLATS = 140;
const W = 512;
const H = 224;

// Wiper pivot points in canvas UV matching compact4x4.ts windshield (1.60 x 0.66)
// Viewed from cabin looking forward (+Z), UV left->right corresponds to vehicle +X -> -X:
// wiperLeft at body.x = +0.46 -> (0.8 - 0.46) / 1.60 = 0.2125
// wiperRight at body.x = -0.18 -> (0.8 - (-0.18)) / 1.60 = 0.6125
const PIVOT_L = { x: W * 0.2125, y: H * 0.96 };
const PIVOT_R = { x: W * 0.6125, y: H * 0.96 };
const BLADE_LEN = H * 0.88;
const SWEEP_MIN = 0.08;
const SWEEP_MAX = 1.23;

const WET_MUD_COLORS = ['#562a16', '#482212', '#643219', '#3d1c0d', '#6e3a1f'];
const DRY_MUD_COLORS = ['#985f3e', '#895335', '#a66b46', '#7b4a30', '#ae724e'];

/**
 * Pure check for whether a canvas point (px, py) lies inside either wiper's full swept fan arc.
 * Mud & rain outside these exact fans are never cleared by the wipers.
 */
export function isPointInsideWiperArc(px: number, py: number, minAng = SWEEP_MIN, maxAng = SWEEP_MAX): boolean {
  for (const pv of [PIVOT_L, PIVOT_R]) {
    const vx = px - pv.x;
    const vy = pv.y - py;
    const dist = Math.hypot(vx, vy);
    if (dist < 14 || dist > BLADE_LEN + 6) continue;
    const ang = Math.atan2(vy, vx);
    if (ang >= minAng && ang <= maxAng) return true;
  }
  return false;
}

/**
 * Animated transparent CanvasTexture for front windscreen:
 * - Monsoon raindrops, beading running rivulets & splash ripples
 * - Directional Kerala laterite mud splatters flung from tyres (persistent — zero auto-fade!)
 * - Wetness-aware wiper clearing strictly inside both swept fan arcs:
 *     * Dry wipe: ONLY smears mud into curved arc streaks (does NOT remove mud!)
 *     * Wet wipe (rain or washer J): smears on first passes, then clears cleanly
 * - Soft feathered pressurized windshield washer (J) fluid mist spray
 */
export function createWindscreenRainController(isSoftwareGl = false): WindscreenRainController {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;

  const drops: RainDrop[] = [];
  const ripples: SplashRipple[] = [];
  const mudSplats: SerializedWindscreenMudSplat[] = [];
  let accum = 0;
  let mudSpawnAccum = 0;
  let rippleSpawnAccum = 0;
  let clearedEmpty = true;
  let lastSweepAng = SWEEP_MIN;
  let hasSweptFan = false;
  let wetFilmTimer = 0;
  let fanSmearAmount = 0; // persistent curved dry/initial-wet mud smear across swept arcs!
  let washerSprayPhase = 0;

  const spawnDrop = (rainIntensity: number) => {
    const isStreak = Math.random() < 0.42 + rainIntensity * 0.34;
    drops.push({
      x: Math.random(),
      y: isStreak ? Math.random() * 0.42 : Math.random() * 0.92,
      r: isStreak ? 2.0 + Math.random() * 2.2 : 1.6 + Math.random() * 2.8,
      vy: isStreak ? 0.24 + Math.random() * 0.45 : 0.025 + Math.random() * 0.09,
      streak: isStreak ? 16 + Math.random() * 32 : 0,
      alpha: 0.48 + Math.random() * 0.38,
      wobble: Math.random() * Math.PI * 2,
    });
  };

  const spawnMudSplat = (wheelMudFactor: number, speedKmh: number) => {
    const fromLeftWheel = Math.random() < 0.5;
    const speedReach = Math.min(1, speedKmh / 36);
    const xBase = fromLeftWheel ? 0.03 + Math.random() * 0.52 : 0.45 + Math.random() * 0.52;
    const ySkew = Math.pow(Math.random(), 0.72 + (1 - speedReach) * 0.55);
    const y = 0.96 - ySkew * (0.48 + speedReach * 0.48);
    const rx = 5 + Math.random() * (9 + wheelMudFactor * 8);
    const ry = rx * (0.62 + Math.random() * 0.58);
    const specks: Array<{ ox: number; oy: number; r: number }> = [];
    const speckCount = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < speckCount; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = rx * (1.05 + Math.random() * 0.9);
      specks.push({
        ox: Math.cos(ang) * dist,
        oy: Math.sin(ang) * dist,
        r: 1.0 + Math.random() * 2.4,
      });
    }
    const tone = Math.floor(Math.random() * WET_MUD_COLORS.length);
    mudSplats.push({
      x: Math.max(0.02, Math.min(0.98, xBase)),
      y: Math.max(0.03, Math.min(0.97, y)),
      rx,
      ry,
      rot: (Math.random() - 0.5) * 1.4,
      color: WET_MUD_COLORS[tone],
      tone,
      alpha: 0.65 + Math.random() * 0.32,
      smear: 0,
      specks,
      dry: false,
    });
    if (mudSplats.length > MAX_MUD_SPLATS) {
      mudSplats.shift();
    }
  };

  const bladeHitsPoint = (px: number, py: number, bladeAng: number, halfWidthAng: number): boolean => {
    for (const pv of [PIVOT_L, PIVOT_R]) {
      const vx = px - pv.x;
      const vy = pv.y - py;
      const dist = Math.hypot(vx, vy);
      if (dist < 14 || dist > BLADE_LEN + 6) continue;
      const ang = Math.atan2(vy, vx);
      if (ang >= SWEEP_MIN - 0.04 && ang <= SWEEP_MAX + 0.04) {
        if (Math.abs(ang - bladeAng) <= halfWidthAng) return true;
      }
    }
    return false;
  };

  const eraseWiperFan = (maxAng: number, strength: number) => {
    if (strength <= 0.01) return;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    for (const pv of [PIVOT_L, PIVOT_R]) {
      ctx.fillStyle = `rgba(0,0,0,${strength.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(pv.x, pv.y);
      ctx.arc(pv.x, pv.y, BLADE_LEN + 4, -maxAng, -SWEEP_MIN, false);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  };

  const drawCurvedSmearArcs = (amount: number, dryness: number) => {
    if (amount <= 0.02) return;
    ctx.save();
    const r = Math.round(92 + (148 - 92) * dryness);
    const g = Math.round(48 + (90 - 48) * dryness);
    const b = Math.round(24 + (54 - 24) * dryness);
    ctx.lineCap = 'round';
    for (const pv of [PIVOT_L, PIVOT_R]) {
      // Soft concentric translucent curved wiper streaks (varying width & opacity — no hard ring!)
      for (let k = 0; k < 22; k++) {
        const frac = 0.2 + (k / 21) * 0.76;
        const rad = BLADE_LEN * frac;
        const wobble = Math.sin(k * 3.7) * 0.08;
        const stripeAlpha = amount * (0.045 + ((k * 7) % 5) * 0.024);
        ctx.strokeStyle = `rgba(${r},${g},${b},${Math.min(0.32, stripeAlpha).toFixed(3)})`;
        ctx.lineWidth = 3.5 + ((k * 3) % 4) * 2.4;
        ctx.beginPath();
        ctx.arc(pv.x, pv.y, rad, -SWEEP_MAX + wobble, -SWEEP_MIN - wobble * 0.5, false);
        ctx.stroke();
      }
      // Subtle feathered muddy ridge along outer edge of swept fan
      const ridgeGrad = ctx.createRadialGradient(pv.x, pv.y, BLADE_LEN - 6, pv.x, pv.y, BLADE_LEN + 8);
      ridgeGrad.addColorStop(0, `rgba(${r - 12},${g - 8},${b - 4},0)`);
      ridgeGrad.addColorStop(0.5, `rgba(${r - 12},${g - 8},${b - 4},${Math.min(0.28, amount * 0.26).toFixed(3)})`);
      ridgeGrad.addColorStop(1, `rgba(${r - 12},${g - 8},${b - 4},0)`);
      ctx.strokeStyle = ridgeGrad;
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(pv.x, pv.y, BLADE_LEN + 1, -SWEEP_MAX, -SWEEP_MIN, false);
      ctx.stroke();
    }
    ctx.restore();
  };

  const update = (
    dt: number,
    rainIntensity: number,
    wipersOn: boolean,
    wiperPhase: number,
    speedKmh: number,
    wheelMudFactor = 0,
    washerActive = false,
    mudDryness = 0.25
  ): boolean => {
    const safeDt = Math.max(0.001, Math.min(0.12, dt));
    const activeRain = rainIntensity > 0.02;
    const isWetWipe = washerActive || rainIntensity >= 0.08;
    const wipersSweeping = wipersOn || washerActive;
    const hasAnything =
      activeRain ||
      drops.length > 0 ||
      ripples.length > 0 ||
      mudSplats.length > 0 ||
      fanSmearAmount > 0.02 ||
      washerActive ||
      wetFilmTimer > 0;

    if (!hasAnything) {
      if (!clearedEmpty) {
        ctx.clearRect(0, 0, W, H);
        texture.needsUpdate = true;
        clearedEmpty = true;
      }
      return false;
    }

    // Spawn directional mud when wheels spin through mud/laterite
    if (wheelMudFactor > 0.08 && speedKmh > 1.2) {
      const rate = (1.8 + wheelMudFactor * 7.8) * Math.min(2.2, 0.35 + speedKmh / 22);
      mudSpawnAccum += safeDt * rate;
      while (mudSpawnAccum >= 1) {
        mudSpawnAccum -= 1;
        spawnMudSplat(wheelMudFactor, speedKmh);
      }
    }

    // Throttle GPU canvas uploads slightly on software GL, draw immediately when washer or fresh rain starts
    const needsImmediate = (activeRain && drops.length === 0) || washerActive;
    accum += safeDt;
    const minInterval = isSoftwareGl ? 0.12 : 0.055;
    if (!needsImmediate && accum < minInterval) return true;
    const stepDt = needsImmediate ? Math.max(0.016, accum) : accum;
    accum = 0;

    const targetDrops = activeRain ? Math.round((isSoftwareGl ? 74 : MAX_DROPS) * Math.min(1, rainIntensity * 1.15)) : 0;
    while (drops.length < targetDrops) {
      spawnDrop(rainIntensity);
    }

    // Spawn rain impact splash ripples in moderate/heavy rain
    if (rainIntensity > 0.18 && ripples.length < MAX_RIPPLES) {
      rippleSpawnAccum += stepDt * rainIntensity * 18;
      while (rippleSpawnAccum >= 1 && ripples.length < MAX_RIPPLES) {
        rippleSpawnAccum -= 1;
        ripples.push({
          x: Math.random(),
          y: Math.random() * 0.9,
          r: 1.5,
          maxR: 6 + Math.random() * 7,
          alpha: 0.45 + rainIntensity * 0.25,
        });
      }
    }

    const sweepAng = wipersSweeping ? SWEEP_MIN + Math.abs(Math.sin(wiperPhase)) * (SWEEP_MAX - SWEEP_MIN) : -1;
    const sweepBand = Math.max(0.22, Math.abs(sweepAng - lastSweepAng) + 0.12);
    if (wipersSweeping) {
      lastSweepAng = sweepAng;
      hasSweptFan = true;
      if (isWetWipe) wetFilmTimer = 3.5;
    } else if (wetFilmTimer > 0) {
      wetFilmTimer = Math.max(0, wetFilmTimer - stepDt);
      if (wetFilmTimer <= 0 && fanSmearAmount <= 0.02) hasSweptFan = false;
    }

    const speedFactor = 1 + Math.min(1.8, speedKmh / 42);

    // Move raindrops downward & wipe raindrops strictly along blade sweep
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i];
      d.y += d.vy * speedFactor * stepDt;
      d.x += Math.sin(d.y * 14 + d.wobble) * 0.008 * stepDt;
      if (wipersSweeping && bladeHitsPoint(d.x * W, d.y * H, sweepAng, sweepBand)) {
        drops.splice(i, 1);
        continue;
      }
      if (d.y > 1.06 || (!activeRain && drops.length > targetDrops && Math.random() < 0.25)) {
        drops.splice(i, 1);
      }
    }

    // Animate rain splash ripples
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      rp.r += stepDt * 28;
      rp.alpha -= stepDt * 1.45;
      if (rp.alpha <= 0.02 || rp.r >= rp.maxR) {
        ripples.splice(i, 1);
      }
    }

    // Gentle rain wash on mud splatters (outside wiper sweep, rain only loosens slowly)
    if (rainIntensity > 0.25) {
      for (let i = mudSplats.length - 1; i >= 0; i--) {
        const m = mudSplats[i];
        m.alpha -= rainIntensity * 0.022 * stepDt;
        if (m.alpha <= 0.05) mudSplats.splice(i, 1);
      }
      if (fanSmearAmount > 0 && !wipersSweeping) {
        fanSmearAmount = Math.max(0, fanSmearAmount - rainIntensity * 0.05 * stepDt);
      }
    }

    // Wetness-aware wiper pass on mud splatters inside swept arcs:
    // - Dry wiping: DOES NOT remove mud; ONLY smears it into curved brown streaks!
    // - Wet wiping (washer or rain >= 0.08): smears first passes, then dissolves clean!
    if (wipersSweeping) {
      let insideMudCount = 0;
      for (let i = mudSplats.length - 1; i >= 0; i--) {
        const m = mudSplats[i];
        const px = m.x * W;
        const py = m.y * H;
        if (isPointInsideWiperArc(px, py)) insideMudCount++;
        if (bladeHitsPoint(px, py, sweepAng, sweepBand)) {
          const res = applyWiperPassToMud(m.alpha, m.smear, washerActive, rainIntensity, stepDt);
          m.alpha = res.nextAlpha;
          m.smear = res.nextSmear;
          if (!isWetWipe) {
            fanSmearAmount = Math.min(0.95, fanSmearAmount + 0.08 + stepDt * 0.25);
          } else if (m.alpha > 0.35) {
            fanSmearAmount = Math.min(0.85, fanSmearAmount + 0.045);
          }
          if (res.cleared) {
            mudSplats.splice(i, 1);
          }
        }
      }
      if (isWetWipe && insideMudCount === 0 && fanSmearAmount > 0) {
        const clearRate = washerActive ? 0.95 : 0.32 + rainIntensity * 0.55;
        fanSmearAmount = Math.max(0, fanSmearAmount - clearRate * stepDt);
      }
    }

    // Redraw windscreen overlay cleanly
    ctx.clearRect(0, 0, W, H);

    // Subtle rain-film mist haze across windshield in heavier rain
    if (rainIntensity > 0.08) {
      ctx.fillStyle = `rgba(195, 214, 224, ${Math.min(0.16, rainIntensity * 0.14)})`;
      ctx.fillRect(0, 0, W, H);
    }

    // 1. Draw persistent irregular Kerala red laterite mud splatters (multi-lobed + specks + drips, wet dark -> dry terracotta!)
    for (let i = 0; i < mudSplats.length; i++) {
      const m = mudSplats[i];
      const px = m.x * W;
      const py = m.y * H;
      const col = mudDryness > 0.55 ? DRY_MUD_COLORS[m.tone % DRY_MUD_COLORS.length] : WET_MUD_COLORS[m.tone % WET_MUD_COLORS.length];
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(m.rot);
      ctx.globalAlpha = m.alpha;
      const smx = 1 + m.smear * 0.9;
      const smy = Math.max(0.55, 1 - m.smear * 0.25);

      // Irregular 9-point organic silhouette (NO cartoon oval bullseye!)
      const seed = (m.x * 91.7 + m.y * 57.3 + m.tone * 11.1);
      ctx.fillStyle = col;
      ctx.beginPath();
      const lobes = 9;
      for (let k = 0; k <= lobes; k++) {
        const ang = (k / lobes) * Math.PI * 2;
        const radMod = 0.56 + 0.52 * Math.abs(Math.sin(seed + k * 2.13));
        const vx = Math.cos(ang) * m.rx * smx * radMod;
        const vy = Math.sin(ang) * m.ry * smy * radMod;
        if (k === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.fill();

      // Subtle gritty crust flecks inside splat
      ctx.fillStyle = mudDryness > 0.55 ? 'rgba(84, 46, 26, 0.34)' : 'rgba(38, 17, 8, 0.42)';
      for (let f = 0; f < 4; f++) {
        const fa = seed * 1.3 + f * 1.85;
        const fd = 0.22 + (f % 2) * 0.25;
        ctx.beginPath();
        ctx.arc(Math.cos(fa) * m.rx * fd, Math.sin(fa) * m.ry * fd, Math.max(1.2, m.rx * 0.14), 0, Math.PI * 2);
        ctx.fill();
      }

      // Peripheral flung micro-droplets
      ctx.fillStyle = col;
      for (const s of m.specks) {
        ctx.beginPath();
        ctx.arc(s.ox * 0.92, s.oy * 0.92, Math.max(0.9, s.r * 0.85), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Thin downward gravity drip beneath larger splats
      if (m.rx > 10 && m.alpha > 0.45) {
        const dripLen = 10 + ((m.tone * 7) % 14);
        const dg = ctx.createLinearGradient(px, py + m.ry * 0.4, px, py + m.ry * 0.4 + dripLen);
        dg.addColorStop(0, col);
        dg.addColorStop(1, 'rgba(80,40,20,0)');
        ctx.save();
        ctx.globalAlpha = m.alpha * 0.65;
        ctx.fillStyle = dg;
        ctx.fillRect(px - 1.2, py + m.ry * 0.4, 2.4, dripLen);
        ctx.restore();
      }
    }

    // 2. Draw raindrops, streaming rivulets & splash ripples
    for (let i = 0; i < drops.length; i++) {
      const d = drops[i];
      const px = d.x * W;
      const py = d.y * H;

      if (d.streak > 1) {
        const g = ctx.createLinearGradient(px, py - d.streak, px, py);
        g.addColorStop(0, 'rgba(220,238,248,0)');
        g.addColorStop(1, `rgba(228,242,250,${(d.alpha * 0.72).toFixed(3)})`);
        ctx.strokeStyle = g;
        ctx.lineWidth = Math.max(1.2, d.r * 0.65);
        ctx.beginPath();
        ctx.moveTo(px, py - d.streak);
        ctx.lineTo(px, py);
        ctx.stroke();
      }

      ctx.fillStyle = `rgba(20,34,42,${(d.alpha * 0.34).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(px, py + 0.8, d.r, d.r * 1.18, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `rgba(232,244,252,${(d.alpha * 0.82).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(px - d.r * 0.22, py - d.r * 0.2, d.r * 0.56, d.r * 0.66, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    for (let i = 0; i < ripples.length; i++) {
      const rp = ripples[i];
      ctx.strokeStyle = `rgba(225,242,252,${rp.alpha.toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(rp.x * W, rp.y * H, rp.r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 3. Punch out clean wiper-swept fan arcs ONLY when WET (rain or washer J)!
    // Dry wiping does NOT clear mud — it leaves visible curved brown smear arcs!
    if ((wipersSweeping || hasSweptFan) && isWetWipe) {
      const eraseStrength = washerActive
        ? Math.max(0.45, 0.94 - fanSmearAmount * 0.55)
        : Math.max(0.28, 0.72 - fanSmearAmount * 0.45);
      eraseWiperFan(SWEEP_MAX, eraseStrength);
    }

    // Draw soft curved wiper smear streaks (from dry wiping OR initial wet muddy passes!)
    if (fanSmearAmount > 0.02) {
      drawCurvedSmearArcs(fanSmearAmount, mudDryness);
    }

    // 4. Feathered pressurized washer fluid mist spray (key J) — soft cloud fading to 0 well inside canvas!
    if (washerActive) {
      washerSprayPhase += stepDt * 26;
      for (const nx of [W * 0.34, W * 0.68]) {
        const jGrad = ctx.createRadialGradient(nx, H * 0.82, 2, nx, H * 0.62, 92);
        jGrad.addColorStop(0, 'rgba(222, 246, 255, 0.38)');
        jGrad.addColorStop(0.42, 'rgba(198, 236, 252, 0.16)');
        jGrad.addColorStop(0.78, 'rgba(182, 230, 252, 0.04)');
        jGrad.addColorStop(1, 'rgba(182, 230, 252, 0)');
        ctx.fillStyle = jGrad;
        ctx.beginPath();
        ctx.arc(nx, H * 0.62, 94, 0, Math.PI * 2);
        ctx.fill();

        // Fine diffused water mist spray droplets streaking upward
        for (let k = 0; k < 28; k++) {
          const t = (k * 0.13 + washerSprayPhase * 0.11) % 1;
          const spread = (Math.sin(k * 9.7 + washerSprayPhase * 0.65) * 0.55 + Math.cos(k * 4.3) * 0.45) * (12 + t * 88);
          const sx = nx + spread;
          const sy = H * (0.94 - t * 0.58);
          const fade = Math.sin(t * Math.PI);
          ctx.fillStyle = `rgba(232, 248, 255, ${(0.52 * fade).toFixed(3)})`;
          ctx.beginPath();
          ctx.ellipse(sx, sy, 0.9 + t * 1.4, 2.2 + t * 3.4, spread * 0.008, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    clearedEmpty = false;
    texture.needsUpdate = true;
    return true;
  };

  return {
    texture,
    update,
    getMudCount: () => mudSplats.length,
    getSmearStrength: () => fanSmearAmount,
    serialize: () => mudSplats.slice(-MAX_MUD_SPLATS),
    hydrate: (saved, smearLevel = 0) => {
      mudSplats.length = 0;
      if (Array.isArray(saved)) {
        for (let i = 0; i < saved.length && mudSplats.length < MAX_MUD_SPLATS; i++) {
          const s = saved[i];
          if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.alpha)) continue;
          if (s.alpha <= 0.04) continue;
          mudSplats.push({
            x: Math.max(0.02, Math.min(0.98, s.x)),
            y: Math.max(0.03, Math.min(0.97, s.y)),
            rx: Math.max(2, Math.min(36, s.rx || 8)),
            ry: Math.max(2, Math.min(36, s.ry || 6)),
            rot: Number.isFinite(s.rot) ? s.rot : 0,
            color: typeof s.color === 'string' ? s.color : WET_MUD_COLORS[0],
            tone: Number.isFinite(s.tone) ? Math.abs(Math.floor(s.tone)) % WET_MUD_COLORS.length : 0,
            alpha: Math.max(0.05, Math.min(1, s.alpha)),
            smear: Math.max(0, Math.min(1, Number(s.smear) || 0)),
            specks: Array.isArray(s.specks) ? s.specks.slice(0, 8) : [],
            dry: Boolean(s.dry),
          });
        }
      }
      fanSmearAmount = Math.max(0, Math.min(1, smearLevel));
      accum = 999;
      clearedEmpty = false;
    },
    clear: () => {
      drops.length = 0;
      ripples.length = 0;
      mudSplats.length = 0;
      fanSmearAmount = 0;
      clearedEmpty = false;
      ctx.clearRect(0, 0, W, H);
      texture.needsUpdate = true;
    },
    dispose: () => texture.dispose(),
  };
}
