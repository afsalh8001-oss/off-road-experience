import * as THREE from 'three';
import { computeReverseGuideSample, type IgnitionPhase } from '../drivingRealism';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

export interface BrushedMetalTextureSet {
  albedo: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Procedural linear-grain brushed aluminum / dark titanium texture set
 * for premium cockpit fascia trim, vent rings, rotary knobs & console accents.
 */
export function createBrushedMetalTextureSet(anisotropy = 16): BrushedMetalTextureSet {
  const size = 256;
  const [ac, actx] = makeCanvas(size, size);
  const [rc, rctx] = makeCanvas(size, size);
  const [nc, nctx] = makeCanvas(size, size);

  actx.fillStyle = '#aeb4b2';
  actx.fillRect(0, 0, size, size);
  rctx.fillStyle = 'rgb(76,76,76)';
  rctx.fillRect(0, 0, size, size);
  nctx.fillStyle = 'rgb(128,128,255)';
  nctx.fillRect(0, 0, size, size);

  // Deterministic horizontal fine brush scratches
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let y = 0; y < size; y++) {
    const shade = 158 + Math.round((rand() - 0.5) * 44);
    actx.fillStyle = `rgb(${shade},${shade + 2},${shade + 1})`;
    actx.fillRect(0, y, size, 1);

    const rough = 54 + Math.round(rand() * 44);
    rctx.fillStyle = `rgb(${rough},${rough},${rough})`;
    rctx.fillRect(0, y, size, 1);

    const ny = 114 + Math.round(rand() * 28);
    nctx.fillStyle = `rgb(128,${ny},255)`;
    nctx.fillRect(0, y, size, 1);
  }
  // Subtle micro-glints along brushed grain
  for (let i = 0; i < 180; i++) {
    const y = Math.floor(rand() * size);
    const x = Math.floor(rand() * size);
    const len = 18 + Math.floor(rand() * 90);
    actx.fillStyle = rand() > 0.5 ? 'rgba(235,240,238,0.22)' : 'rgba(80,86,84,0.22)';
    actx.fillRect(x, y, len, 1);
  }

  const wrap = (c: HTMLCanvasElement, isColor: boolean) => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(2, 2);
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = Math.min(16, Math.max(1, anisotropy));
    return t;
  };

  const albedo = wrap(ac, true);
  const roughness = wrap(rc, false);
  const normal = wrap(nc, false);

  return {
    albedo,
    roughness,
    normal,
    dispose: () => {
      albedo.dispose();
      roughness.dispose();
      normal.dispose();
    },
  };
}

export interface DigitalClusterData {
  speedKmh: number;
  rpm: number;
  gear: number;
  fuelPct: number; // 0..1
  tempPct: number; // 0..1 (0.5 = normal 90C)
  lowRange: boolean;
  diffLock: boolean;
  headlights: boolean;
  headlightMode?: 'off' | 'low' | 'high';
  passLight?: boolean;
  domeLight?: boolean;
  fogLights?: boolean;
  handbrake: boolean;
  doorsOpen: boolean;
  indicatorDir: -1 | 0 | 1;
  indicatorBlinkOn: boolean;
  warningLampsOn: boolean;
  needleSweep: number; // 0..1 ignition self-test
  ignitionPhase: IgnitionPhase;
  altitudeM: number;
  clockTime?: string; // Real IST "HH:MM"
  clockDate?: string; // Real IST "31 Dec 2026"
}

export interface DigitalClusterController {
  texture: THREE.CanvasTexture;
  update: (data: DigitalClusterData) => void;
  dispose: () => void;
}

/**
 * High-resolution (2048x768) OLED digital instrument cluster replacing legacy analog gauges.
 * Dirty-checked and throttled so GPU uploads occur only when displayed values change.
 */
export function createDigitalClusterController(anisotropy = 16): DigitalClusterController {
  const W = 1024;
  const H = 384;
  const SCALE = 2; // 2048x768 crisp backing canvas
  const [c, ctx] = makeCanvas(W * SCALE, H * SCALE);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = Math.min(16, Math.max(1, anisotropy));

  let lastKey = '';
  let lastDraw = 0;

  const drawLamp = (
    x: number,
    y: number,
    label: string,
    active: boolean,
    colorHex: string,
    bgHex = 'rgba(255,255,255,0.06)'
  ) => {
    ctx.fillStyle = active ? colorHex : bgHex;
    ctx.beginPath();
    ctx.roundRect(x - 42, y - 16, 84, 32, 6);
    ctx.fill();
    if (active) {
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.fillStyle = active ? '#0b0e0d' : '#4a5458';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y + 1);
  };

  const update = (d: DigitalClusterData) => {
    const isOff = d.ignitionPhase === 'off';
    const spd = Math.round(d.speedKmh);
    const rpmDisplay = Math.round(Math.max(d.rpm, d.needleSweep * 6000) / 25) * 25;
    const fuelBucket = Math.round(d.fuelPct * 40);
    const tempBucket = Math.round(d.tempPct * 40);
    const gearText = d.gear === -1 ? 'R' : d.gear === 0 ? 'N' : String(d.gear);
    const sweepBucket = Math.round(d.needleSweep * 24);
    const clockT = d.clockTime ?? '';
    const clockD = d.clockDate ?? '';
    const key = isOff
      ? `OFF|${clockT}|${clockD}`
      : `${spd}|${rpmDisplay}|${gearText}|${fuelBucket}|${tempBucket}|${d.lowRange ? 1 : 0}|${d.diffLock ? 1 : 0}|${d.headlights ? 1 : 0}|${d.headlightMode ?? ''}|${d.passLight ? 1 : 0}|${d.domeLight ? 1 : 0}|${d.fogLights ? 1 : 0}|${d.handbrake ? 1 : 0}|${d.doorsOpen ? 1 : 0}|${d.indicatorDir}|${d.indicatorBlinkOn ? 1 : 0}|${d.warningLampsOn ? 1 : 0}|${sweepBucket}|${d.ignitionPhase}|${Math.round(d.altitudeM / 5)}|${clockT}|${clockD}`;

    if (key === lastKey) return;
    const now = performance.now();
    if (!isOff && lastKey !== '' && now - lastDraw < 55) return;
    lastKey = key;
    lastDraw = now;

    // 2x HiDPI transform for razor-sharp 2048x768 vector rasterization
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    // Pure high-contrast dark OLED background (zero glare)
    ctx.fillStyle = '#050709';
    ctx.fillRect(0, 0, W, H);

    if (isOff) {
      // Subtle dormant glass bezel sheen + always-on dim IST clock when ignition is OFF
      ctx.strokeStyle = 'rgba(135, 165, 175, 0.14)';
      ctx.lineWidth = 4;
      ctx.strokeRect(10, 10, W - 20, H - 20);
      if (clockT) {
        ctx.fillStyle = 'rgba(180, 205, 215, 0.55)';
        ctx.font = 'bold 40px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${clockT} IST`, W * 0.5, H * 0.36);
        if (clockD) {
          ctx.fillStyle = 'rgba(155, 180, 190, 0.42)';
          ctx.font = '600 18px monospace';
          ctx.fillText(clockD, W * 0.5, H * 0.49);
        }
      }
      ctx.fillStyle = 'rgba(200, 215, 220, 0.22)';
      ctx.font = '600 18px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('PRESS [I] FOR IGNITION', W * 0.5, H * 0.66);
      texture.needsUpdate = true;
      return;
    }

    // Ambient subtle vignette gradient inside OLED display
    const bgGrad = ctx.createRadialGradient(W * 0.5, H * 0.45, 80, W * 0.5, H * 0.5, W * 0.62);
    bgGrad.addColorStop(0, '#0f181c');
    bgGrad.addColorStop(1, '#070a0d');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Outer thin brushed-slate HUD frame
    ctx.strokeStyle = 'rgba(130, 185, 200, 0.28)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(10, 10, W - 20, H - 20, 14);
    ctx.stroke();

    // --- TOP WARNING LAMPS & TURN SIGNAL ARROWS ---
    const leftBlink = d.indicatorDir === -1 && d.indicatorBlinkOn;
    const rightBlink = d.indicatorDir === 1 && d.indicatorBlinkOn;
    ctx.fillStyle = leftBlink ? '#5ce38c' : '#243033';
    ctx.beginPath();
    ctx.moveTo(64, 42);
    ctx.lineTo(94, 24);
    ctx.lineTo(94, 60);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = rightBlink ? '#5ce38c' : '#243033';
    ctx.beginPath();
    ctx.moveTo(W - 64, 42);
    ctx.lineTo(W - 94, 24);
    ctx.lineTo(W - 94, 60);
    ctx.closePath();
    ctx.fill();

    const lampOn = d.warningLampsOn;
    const yLamp = 42;
    drawLamp(180, yLamp, 'BATT', lampOn, '#ef5340');
    drawLamp(276, yLamp, 'OIL', lampOn, '#ef5340');
    drawLamp(372, yLamp, 'CHECK', lampOn, '#f2ad3d');
    drawLamp(468, yLamp, 'GLOW', lampOn || d.ignitionPhase === 'cranking', '#f2ad3d');
    drawLamp(564, yLamp, 'PARK', lampOn || d.handbrake, '#ef5340');
    const effBeam = d.passLight ? 'high' : (d.headlightMode ?? (d.headlights ? 'low' : 'off'));
    drawLamp(
      660,
      yLamp,
      d.passLight ? 'PASS' : effBeam === 'high' ? 'HIGH' : effBeam === 'low' ? 'LOW' : 'LIGHTS',
      effBeam !== 'off',
      effBeam === 'high' ? '#4ca8ff' : '#58b87d'
    );
    drawLamp(756, yLamp, 'FOG', Boolean(d.fogLights), '#f2bc42');
    drawLamp(852, yLamp, d.doorsOpen ? 'DOOR' : 'DOME', d.doorsOpen || Boolean(d.domeLight), d.doorsOpen ? '#f2ad3d' : '#ffd58a');

    // Subtle divider under lamp bar
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(28, 74);
    ctx.lineTo(W - 28, 74);
    ctx.stroke();

    // --- LEFT: RPM SEGMENTED ARC & READOUT ---
    const rpmNorm = Math.max(0, Math.min(1, rpmDisplay / 6000));
    const rpmCx = 240;
    const rpmCy = 228;
    const rpmR = 114;
    const startA = Math.PI * 0.80;
    const endA = Math.PI * 2.15;
    const segs = 30;
    for (let i = 0; i < segs; i++) {
      const t = i / (segs - 1);
      const a0 = startA + t * (endA - startA) - 0.04;
      const a1 = a0 + 0.085;
      const lit = t <= rpmNorm;
      const isRed = t >= 0.78;
      const isAmber = t >= 0.62 && !isRed;
      ctx.strokeStyle = lit
        ? isRed
          ? '#ef4b35'
          : isAmber
          ? '#f09f33'
          : '#5cd19c'
        : 'rgba(130,165,175,0.16)';
      ctx.lineWidth = 18;
      ctx.beginPath();
      ctx.arc(rpmCx, rpmCy, rpmR, a0, a1);
      ctx.stroke();
    }
    // Scale digits 0..6
    ctx.font = 'bold 18px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let k = 0; k <= 6; k++) {
      const t = k / 6;
      const ang = startA + t * (endA - startA);
      ctx.fillStyle = k >= 5 ? '#ef6850' : '#a8bcc4';
      ctx.fillText(String(k), rpmCx + Math.cos(ang) * 84, rpmCy + Math.sin(ang) * 84);
    }
    ctx.fillStyle = '#f2f5f3';
    ctx.font = 'bold 42px monospace';
    ctx.fillText(String(rpmDisplay), rpmCx, rpmCy + 6);
    ctx.fillStyle = '#7e97a1';
    ctx.font = '600 15px sans-serif';
    ctx.fillText('RPM', rpmCx, rpmCy + 38);

    // --- CENTER: HERO DIGITAL SPEED + GEAR + 4H/4L + DIFF ---
    const speedDisplay = Math.max(spd, Math.round(d.needleSweep * 180));
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 134px ui-monospace, "JetBrains Mono", Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(speedDisplay), W * 0.5, 198);

    ctx.fillStyle = '#b4c9d1';
    ctx.font = '700 22px system-ui, -apple-system, sans-serif';
    ctx.fillText('KM/H', W * 0.5, 266);

    // Bottom center status strip: Gear box + 4H/4L + Diff Lock + Altitude
    const gColor = d.gear === -1 ? '#ef523e' : d.gear === 0 ? '#5cd19c' : '#e89c40';
    ctx.fillStyle = gColor;
    ctx.beginPath();
    ctx.roundRect(W * 0.5 - 150, 294, 78, 60, 10);
    ctx.fill();
    ctx.fillStyle = '#090d0e';
    ctx.font = 'bold 40px monospace';
    ctx.fillText(d.ignitionPhase === 'cranking' ? 'S' : gearText, W * 0.5 - 111, 326);

    // 4H / 4L badge
    ctx.fillStyle = d.lowRange ? '#d99b43' : 'rgba(88, 184, 125, 0.22)';
    ctx.strokeStyle = d.lowRange ? '#f0bc68' : '#58b87d';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(W * 0.5 - 58, 294, 82, 60, 10);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = d.lowRange ? '#0b0e0d' : '#7ae2a2';
    ctx.font = 'bold 28px monospace';
    ctx.fillText(d.lowRange ? '4L' : '4H', W * 0.5 - 17, 326);

    // DIFF LOCK badge
    ctx.fillStyle = d.diffLock ? '#d99b43' : 'rgba(255,255,255,0.06)';
    ctx.strokeStyle = d.diffLock ? '#f0bc68' : 'rgba(130,160,170,0.28)';
    ctx.beginPath();
    ctx.roundRect(W * 0.5 + 38, 294, 112, 60, 10);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = d.diffLock ? '#0b0e0d' : '#72848c';
    ctx.font = 'bold 20px monospace';
    ctx.fillText(d.diffLock ? 'DIFF ON' : 'DIFF', W * 0.5 + 94, 326);

    // --- RIGHT: VERTICAL FUEL & TEMP BARS + ALTITUDE ---
    const drawBarGauge = (
      x: number,
      title: string,
      topLbl: string,
      botLbl: string,
      pct: number,
      fillHex: string,
      warn: boolean
    ) => {
      const clamped = Math.max(0, Math.min(1, d.needleSweep > 0.01 ? Math.max(pct, d.needleSweep) : pct));
      const topY = 122;
      const barH = 178;
      const barW = 28;
      ctx.fillStyle = warn ? '#ef523e' : '#8da5af';
      ctx.font = 'bold 17px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(title, x, topY - 22);

      // Track
      ctx.fillStyle = 'rgba(130,165,175,0.16)';
      ctx.beginPath();
      ctx.roundRect(x - barW * 0.5, topY, barW, barH, 6);
      ctx.fill();

      // Segmented fill (10 ticks)
      const ticks = 10;
      const segH = (barH - 18) / ticks;
      for (let i = 0; i < ticks; i++) {
        const t = (i + 1) / ticks;
        if (clamped < t - 0.06) continue;
        const sy = topY + barH - 6 - (i + 1) * segH;
        ctx.fillStyle = warn ? '#ef523e' : fillHex;
        ctx.fillRect(x - barW * 0.5 + 4, sy + 2, barW - 8, segH - 4);
      }

      ctx.fillStyle = '#c4d4da';
      ctx.font = 'bold 14px monospace';
      ctx.fillText(topLbl, x + 28, topY + 8);
      ctx.fillText(botLbl, x + 28, topY + barH - 6);
    };

    const fuelLow = d.fuelPct < 0.18;
    const tempHot = d.tempPct > 0.85;
    drawBarGauge(766, 'FUEL', 'F', 'E', d.fuelPct, fuelLow ? '#ef523e' : '#e89c40', fuelLow);
    drawBarGauge(882, 'TEMP', 'H', 'C', d.tempPct, tempHot ? '#ef523e' : '#52b8c9', tempHot);

    // Subtle IST digital clock & date + elevation readout inside OLED panel
    if (clockT) {
      ctx.fillStyle = '#dce8ee';
      ctx.font = 'bold 20px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${clockT} IST`, W * 0.5, 98);
      if (clockD) {
        ctx.fillStyle = '#8aa3ad';
        ctx.font = '600 13px monospace';
        ctx.fillText(clockD, W * 0.5, 118);
      }
    }
    ctx.fillStyle = '#9bb4be';
    ctx.font = '700 17px ui-monospace, "JetBrains Mono", Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(d.altitudeM)}m ASL`, 824, 332);

    // No painted glass glare sheen — keep OLED gauges 100% crisp and glare-free
    texture.needsUpdate = true;
  };

  update({
    speedKmh: 0,
    rpm: 0,
    gear: 0,
    fuelPct: 0.78,
    tempPct: 0.25,
    lowRange: false,
    diffLock: false,
    headlights: false,
    handbrake: true,
    doorsOpen: false,
    indicatorDir: 0,
    indicatorBlinkOn: false,
    warningLampsOn: false,
    needleSweep: 0,
    ignitionPhase: 'off',
    altitudeM: 1546,
  });

  return {
    texture,
    update,
    dispose: () => texture.dispose(),
  };
}

export interface ReverseOverlayController {
  texture: THREE.CanvasTexture;
  update: (steerAngleRad: number, distanceM: number) => void;
  dispose: () => void;
}

/**
 * Transparent high-contrast overlay composited above the live rear camera feed on the central touchscreen.
 * Renders dynamic steering-bent distance guide lines (3m green, 2m amber, 1m red) and live distance readout.
 */
export function createReverseOverlayController(anisotropy = 16): ReverseOverlayController {
  const W = 512;
  const H = 288;
  const SCALE = 4; // 2048x1152 crisp backing canvas
  const [c, ctx] = makeCanvas(W * SCALE, H * SCALE);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = Math.min(16, Math.max(1, anisotropy));

  let lastKey = '';
  let lastDraw = 0;

  const update = (steerAngleRad: number, distanceM: number) => {
    const steerBucket = Math.round(steerAngleRad * 60);
    const distBucket = distanceM > 4.6 ? 99 : Math.round(distanceM * 10);
    const key = `${steerBucket}|${distBucket}`;
    if (key === lastKey) return;
    const now = performance.now();
    if (lastKey !== '' && now - lastDraw < 50) return;
    lastKey = key;
    lastDraw = now;

    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // Subtle dark header strip for crisp readability over sunlit scenery
    ctx.fillStyle = 'rgba(8, 12, 14, 0.72)';
    ctx.fillRect(0, 0, W, 38);
    ctx.fillStyle = '#ef624d';
    ctx.beginPath();
    ctx.arc(20, 19, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f2f5f2';
    ctx.font = 'bold 16px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('REVERSE CAM · LIVE', 34, 19);

    const distText = distanceM > 4.6 ? 'CLEAR' : `${distanceM.toFixed(1)}m`;
    const distColor = distanceM <= 1.2 ? '#ef523e' : distanceM <= 2.4 ? '#f2a93b' : '#58d48c';
    ctx.fillStyle = distColor;
    ctx.textAlign = 'right';
    ctx.fillText(distText, W - 18, 19);

    // Compute dynamic curved trajectory lines bending smoothly with steering wheel
    const toPx = (uOffset: number, v: number): [number, number] => [
      W * (0.5 + uOffset),
      H - 8 - v * (H * 0.66),
    ];

    const steps = 16;
    const drawRail = (side: -1 | 1) => {
      for (let i = 0; i < steps; i++) {
        const d0 = (i / steps) * 3.8;
        const d1 = ((i + 1) / steps) * 3.8;
        const s0 = computeReverseGuideSample(steerAngleRad, d0);
        const s1 = computeReverseGuideSample(steerAngleRad, d1);
        const p0 = toPx(s0.centerShift + side * s0.halfWidth, s0.v);
        const p1 = toPx(s1.centerShift + side * s1.halfWidth, s1.v);
        const segColor = d1 <= 1.15 ? '#ef4d38' : d1 <= 2.35 ? '#f2ad3d' : '#49cc7f';
        ctx.strokeStyle = 'rgba(0,0,0,0.45)';
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]);
        ctx.lineTo(p1[0], p1[1]);
        ctx.stroke();

        ctx.strokeStyle = segColor;
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]);
        ctx.lineTo(p1[0], p1[1]);
        ctx.stroke();
      }
    };
    drawRail(-1);
    drawRail(1);

    // Dashed centerline guide
    ctx.strokeStyle = 'rgba(255,255,255,0.48)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 8]);
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const d = (i / steps) * 3.8;
      const s = computeReverseGuideSample(steerAngleRad, d);
      const p = toPx(s.centerShift, s.v);
      if (i === 0) ctx.moveTo(p[0], p[1]);
      else ctx.lineTo(p[0], p[1]);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Distance cross-bars at 1m (red), 2m (amber), 3m (green)
    for (const [dm, col, lbl] of [
      [1.0, '#ef4d38', '1m'],
      [2.0, '#f2ad3d', '2m'],
      [3.0, '#49cc7f', '3m'],
    ] as const) {
      const s = computeReverseGuideSample(steerAngleRad, dm);
      const pL = toPx(s.centerShift - s.halfWidth, s.v);
      const pR = toPx(s.centerShift + s.halfWidth, s.v);
      ctx.strokeStyle = 'rgba(0,0,0,0.42)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(pL[0], pL[1]);
      ctx.lineTo(pR[0], pR[1]);
      ctx.stroke();

      ctx.strokeStyle = col;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(pL[0], pL[1]);
      ctx.lineTo(pR[0], pR[1]);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.font = 'bold 13px monospace';
      ctx.textAlign = 'left';
      ctx.fillText(lbl, pR[0] + 6, pR[1] + 1);
    }

    // Proximity alert banner at bottom when close
    if (distanceM <= 2.4) {
      ctx.fillStyle = distanceM <= 1.2 ? 'rgba(220,50,35,0.86)' : 'rgba(225,155,40,0.82)';
      ctx.beginPath();
      ctx.roundRect(W * 0.5 - 92, H - 36, 184, 24, 5);
      ctx.fill();
      ctx.fillStyle = '#0b0e0d';
      ctx.font = 'bold 13px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(distanceM <= 1.2 ? 'STOP · OBSTACLE' : 'CAUTION · CLOSE', W * 0.5, H - 23);
    }

    // Thin outer border
    ctx.strokeStyle = 'rgba(235, 95, 72, 0.55)';
    ctx.lineWidth = 3;
    ctx.strokeRect(2, 2, W - 4, H - 4);

    texture.needsUpdate = true;
  };

  update(0, 10);
  return {
    texture,
    update,
    dispose: () => texture.dispose(),
  };
}
