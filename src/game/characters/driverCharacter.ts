import * as THREE from 'three';
import { solveTwoBoneIK, type Vec3 } from '../drivingRealism';
import {
  createInitialDriverPoseState,
  stepDriverPose,
  type DriverAnimMode,
  type DriverPoseOptions,
  type FingerCurlAngles,
  type HandFingerPose,
  type HandGripMode,
} from './driverPose';

export interface ArticulatedFinger {
  basePivot: THREE.Group;
  distalPivot: THREE.Group;
  restRotX: number;
  restRotY: number;
  restRotZ: number;
  isThumb: boolean;
}

export interface ArticulatedHand {
  root: THREE.Group;
  thumb: ArticulatedFinger;
  index: ArticulatedFinger;
  middle: ArticulatedFinger;
  ring: ArticulatedFinger;
  pinky: ArticulatedFinger;
}

export interface DriverCharacterRig {
  root: THREE.Group;
  pelvis: THREE.Group;
  spine: THREE.Group;
  chest: THREE.Group;
  neck: THREE.Group;
  headGroup: THREE.Group;
  leftShoulderPivot: THREE.Group;
  leftElbowPivot: THREE.Group;
  leftHand: ArticulatedHand;
  rightShoulderPivot: THREE.Group;
  rightElbowPivot: THREE.Group;
  rightHand: ArticulatedHand;
  leftHipPivot: THREE.Group;
  leftKneePivot: THREE.Group;
  leftAnklePivot: THREE.Group;
  rightHipPivot: THREE.Group;
  rightKneePivot: THREE.Group;
  rightAnklePivot: THREE.Group;
  /** World-space seated upper/lower arm segments used when 2-bone IK overrides FK. */
  ikArmGroup: THREE.Group;
  /** Hide head/neck/upper-hair when camera sits inside the driver's eyes (cockpit / 1st-person). */
  setHeadVisible: (visible: boolean) => void;
  /** Hide lower legs/torso optionally (kept true for normal gameplay). */
  setBodyVisible: (visible: boolean) => void;
  /** Toggle seated IK arm rendering vs FK skeleton arm rendering. */
  setUseWorldArmIK: (enabled: boolean) => void;
  /** Apply analytical 2-bone IK targets in parent space (for driving hands on steering wheel/shifter/stalks). */
  applySeatedArmIK: (
    parentGroup: THREE.Group,
    leftShoulder: Vec3,
    leftTarget: Vec3,
    leftPoleHint: Vec3,
    rightShoulder: Vec3,
    rightTarget: Vec3,
    rightPoleHint: Vec3,
    leftGrip?: HandGripMode,
    rightGrip?: HandGripMode,
    dt?: number
  ) => void;
  /** Align feet and legs smoothly to local terrain slope and left/right ground height offsets. */
  applyTerrainFootIK: (
    leftHeightOff: number,
    rightHeightOff: number,
    slopePitch: number,
    slopeRoll: number
  ) => void;
  /** Advance procedural pose animation (idle, walk, run, jump, sit_drive, sit_bench, enter_vehicle, exit_vehicle). */
  updatePose: (mode: DriverAnimMode, dt: number, opts?: DriverPoseOptions) => void;
  dispose: () => void;
}

const ARM_UPPER_LEN = 0.34;
const ARM_LOWER_LEN = 0.31;

// Calibrated for ACES Filmic tone mapping + studio/sunlight so rendered colors match
// /public/assets/aistudio/image_fbacffed.png faithfully without pale washout!
const PALETTE = {
  skinBase: '#a36e48',
  skinWarmMid: '#915e3b',
  skinShadow: '#6d4125',
  skinHighlight: '#b98258',
  lipUpper: '#7b4338',
  lipLower: '#975548',
  hairDark: '#16171a',
  hoodieBase: '#2d5840',
  hoodieDark: '#1f3f2d',
  hoodieLight: '#386a4e',
  pantsBase: '#2e3136',
  pantsDark: '#202327',
  pantsLight: '#393d43',
  shoeWhite: '#d9d9d4',
  gumSole: '#a87834',
  gumSoleDark: '#825a24',
};

/**
 * Shared exact head displacement function so the scalp, hair cap, and fade sit
 * 100% flush with zero floating gap anywhere around the skull!
 */
function evaluateHeadVertex(ux: number, uy: number, uz: number): [number, number, number] {
  let x = ux * 0.081;
  let y = uy * 0.114;
  let z = uz * 0.096;

  const front = Math.max(0, uz);
  const yn = uy; // -1 chin .. +1 crown
  const xn = Math.abs(ux);

  // Subtle flat temples & rounded athletic cranium back
  if (yn > 0.12) {
    x *= 1 - 0.055 * Math.sin(Math.min(1, yn) * Math.PI * 0.5);
  }
  if (uz < 0) {
    z *= 1 + 0.075 * Math.exp(-Math.pow((yn - 0.22) / 0.50, 2));
  }

  // Tapered jawline toward natural rounded chin
  if (yn < 0.06) {
    const jt = Math.min(1, (0.06 - yn) / 1.06);
    x *= 1 - 0.28 * Math.pow(jt, 1.4);
    if (front > 0) {
      z *= 1 - 0.11 * Math.pow(jt, 1.75);
    }
    if (yn < -0.52 && front > 0.35) {
      const chinB = Math.exp(-Math.pow((yn + 0.80) / 0.18, 2)) * Math.exp(-Math.pow(xn / 0.32, 2));
      z += chinB * 0.009;
    }
  }

  if (front > 0.22) {
    // Subtle brow ridge & smooth forehead
    const brow = Math.exp(-Math.pow((yn - 0.25) / 0.11, 2)) * Math.exp(-Math.pow(xn / 0.62, 2));
    z += brow * 0.0045;

    // Gentle recessed eye sockets
    const eyeL = Math.exp(-Math.pow((x - 0.0285) / 0.017, 2) - Math.pow((yn - 0.105) / 0.095, 2));
    const eyeR = Math.exp(-Math.pow((x + 0.0285) / 0.017, 2) - Math.pow((yn - 0.105) / 0.095, 2));
    z -= (eyeL + eyeR) * 0.0072;

    // Natural soft cheekbones
    const cheek = Math.exp(-Math.pow((xn - 0.54) / 0.24, 2)) * Math.exp(-Math.pow((yn + 0.13) / 0.21, 2));
    x += Math.sign(x) * cheek * 0.0038;
    z += cheek * 0.0042;

    // Refined straight nasal bridge + rounded nose tip + subtle alae
    if (xn < 0.32 && yn > -0.32 && yn < 0.25) {
      const bridgeW = Math.exp(-Math.pow(xn / 0.095, 2));
      const bridgeH = Math.exp(-Math.pow((yn + 0.04) / 0.22, 2));
      const tipSlope = Math.max(0, 1 - Math.abs(yn + 0.185) / 0.145);
      z += bridgeW * bridgeH * 0.0115 + bridgeW * tipSlope * 0.0105;

      const alae =
        Math.exp(-Math.pow((xn - 0.13) / 0.06, 2)) *
        Math.exp(-Math.pow((yn + 0.21) / 0.06, 2));
      z += alae * 0.0052;
      x += Math.sign(x) * alae * 0.0020;
    }

    // Natural parted lips cushion
    const mouthCenter = Math.exp(-Math.pow(xn / 0.28, 2));
    const upperLip = mouthCenter * Math.exp(-Math.pow((yn + 0.425) / 0.052, 2));
    const lowerLip = mouthCenter * Math.exp(-Math.pow((yn + 0.515) / 0.056, 2));
    const mouthDip = mouthCenter * Math.exp(-Math.pow((yn + 0.472) / 0.024, 2));
    z += upperLip * 0.0062 + lowerLip * 0.0068 - mouthDip * 0.0042;
  }

  return [x, y, z];
}

function createFaceTexture(isSoftwareGl: boolean): { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const size = isSoftwareGl ? 512 : 1024;
  const s = size / 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Rich warm tan-olive base skin tone matching reference image closely
  const bg = ctx.createRadialGradient(512 * s, 470 * s, 40 * s, 512 * s, 520 * s, 560 * s);
  bg.addColorStop(0, PALETTE.skinHighlight);
  bg.addColorStop(0.30, PALETTE.skinBase);
  bg.addColorStop(0.70, PALETTE.skinWarmMid);
  bg.addColorStop(1, '#7c4e2f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  // Super subtle organic skin pore variation (no spots/noise glare)
  for (let i = 0; i < (isSoftwareGl ? 900 : 2200); i++) {
    const px = ((i * 73856093) % 1000) / 1000 * size;
    const py = ((i * 19349663) % 1000) / 1000 * size;
    const rad = (0.7 + (i % 4) * 0.4) * s;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(218,166,126,0.035)' : 'rgba(90,50,26,0.04)';
    ctx.beginPath();
    ctx.arc(px, py, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // Smooth shaved-fade scalp shading along temples & behind ears (matches cropped buzz fade!)
  for (const side of [-1, 1]) {
    const fx = (512 + side * 240) * s;
    const fg = ctx.createRadialGradient(fx, 430 * s, 10 * s, fx, 430 * s, 145 * s);
    fg.addColorStop(0, 'rgba(32,26,22,0.52)');
    fg.addColorStop(0.55, 'rgba(42,32,24,0.22)');
    fg.addColorStop(1, 'rgba(42,32,24,0)');
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.arc(fx, 430 * s, 145 * s, 0, Math.PI * 2);
    ctx.fill();
  }

  // Soft warm forehead-to-hairline transition shadow
  const hlShadow = ctx.createLinearGradient(0, 290 * s, 0, 345 * s);
  hlShadow.addColorStop(0, 'rgba(22,18,15,0.65)');
  hlShadow.addColorStop(0.55, 'rgba(58,34,20,0.22)');
  hlShadow.addColorStop(1, 'rgba(58,34,20,0)');
  ctx.fillStyle = hlShadow;
  ctx.fillRect(320 * s, 285 * s, 384 * s, 65 * s);

  // Subtle sculpted eye-socket AO shading
  for (const side of [-1, 1]) {
    const ex = (512 + side * 58) * s;
    const ey = 468 * s;
    const sg = ctx.createRadialGradient(ex, ey, 6 * s, ex, ey, 54 * s);
    sg.addColorStop(0, 'rgba(92,50,28,0.48)');
    sg.addColorStop(0.6, 'rgba(104,58,34,0.18)');
    sg.addColorStop(1, 'rgba(104,58,34,0)');
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.ellipse(ex, ey, 58 * s, 36 * s, side * 0.06, 0, Math.PI * 2);
    ctx.fill();
  }

  // Soft feathered nose bridge side contours (ZERO rectangular edge!)
  for (const side of [-1, 1]) {
    const ng = ctx.createRadialGradient((512 + side * 24) * s, 512 * s, 4 * s, (512 + side * 24) * s, 512 * s, 32 * s);
    ng.addColorStop(0, 'rgba(98,54,30,0.30)');
    ng.addColorStop(1, 'rgba(98,54,30,0)');
    ctx.fillStyle = ng;
    ctx.beginPath();
    ctx.ellipse((512 + side * 24) * s, 512 * s, 26 * s, 56 * s, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // Subtle cheekbone warmth & under-cheek hollow contour
  for (const side of [-1, 1]) {
    const hg = ctx.createRadialGradient((512 + side * 98) * s, 608 * s, 8 * s, (512 + side * 98) * s, 608 * s, 58 * s);
    hg.addColorStop(0, 'rgba(94,52,28,0.26)');
    hg.addColorStop(1, 'rgba(94,52,28,0)');
    ctx.fillStyle = hg;
    ctx.beginPath();
    ctx.arc((512 + side * 98) * s, 608 * s, 58 * s, 0, Math.PI * 2);
    ctx.fill();
  }

  // Soft nostrils
  for (const side of [-1, 1]) {
    ctx.fillStyle = 'rgba(58,28,16,0.72)';
    ctx.beginPath();
    ctx.ellipse((512 + side * 14) * s, 566 * s, 7.5 * s, 3.8 * s, side * 0.22, 0, Math.PI * 2);
    ctx.fill();
  }

  // Subtle under-lip crease & soft far-lower under-chin AO (NO hard beard line!)
  const lipAO = ctx.createRadialGradient(512 * s, 676 * s, 4 * s, 512 * s, 676 * s, 34 * s);
  lipAO.addColorStop(0, 'rgba(72,38,22,0.24)');
  lipAO.addColorStop(1, 'rgba(72,38,22,0)');
  ctx.fillStyle = lipAO;
  ctx.beginPath();
  ctx.ellipse(512 * s, 676 * s, 38 * s, 16 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  const jawAO = ctx.createRadialGradient(512 * s, 800 * s, 20 * s, 512 * s, 800 * s, 165 * s);
  jawAO.addColorStop(0, 'rgba(62,32,18,0.36)');
  jawAO.addColorStop(0.55, 'rgba(62,32,18,0.14)');
  jawAO.addColorStop(1, 'rgba(62,32,18,0)');
  ctx.fillStyle = jawAO;
  ctx.beginPath();
  ctx.arc(512 * s, 800 * s, 165 * s, 0, Math.PI * 2);
  ctx.fill();

  // Natural rose-tan parted lips matching close-up reference!
  ctx.save();
  ctx.fillStyle = PALETTE.lipUpper;
  ctx.beginPath();
  ctx.moveTo(468 * s, 636 * s);
  ctx.quadraticCurveTo(494 * s, 620 * s, 512 * s, 626 * s);
  ctx.quadraticCurveTo(530 * s, 620 * s, 556 * s, 636 * s);
  ctx.quadraticCurveTo(512 * s, 643 * s, 468 * s, 636 * s);
  ctx.fill();

  ctx.fillStyle = '#331713';
  ctx.beginPath();
  ctx.ellipse(512 * s, 638 * s, 34 * s, 4.2 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  const lipGrad = ctx.createLinearGradient(0, 640 * s, 0, 666 * s);
  lipGrad.addColorStop(0, PALETTE.lipLower);
  lipGrad.addColorStop(0.55, '#a66052');
  lipGrad.addColorStop(1, PALETTE.skinWarmMid);
  ctx.fillStyle = lipGrad;
  ctx.beginPath();
  ctx.moveTo(470 * s, 638 * s);
  ctx.quadraticCurveTo(512 * s, 672 * s, 554 * s, 638 * s);
  ctx.quadraticCurveTo(512 * s, 644 * s, 470 * s, 638 * s);
  ctx.fill();
  ctx.restore();

  // Calm almond upper lashline & natural eyelid crease
  for (const side of [-1, 1]) {
    const ex = (512 + side * 58) * s;
    const ey = 468 * s;
    ctx.strokeStyle = 'rgba(28,16,12,0.82)';
    ctx.lineWidth = 4.6 * s;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ex - 26 * s, ey + 1 * s);
    ctx.quadraticCurveTo(ex, ey - 13 * s, ex + 26 * s, ey + 2 * s);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(72,38,22,0.52)';
    ctx.lineWidth = 2.4 * s;
    ctx.beginPath();
    ctx.moveTo(ex - 25 * s, ey - 12 * s);
    ctx.quadraticCurveTo(ex, ey - 22 * s, ex + 24 * s, ey - 11 * s);
    ctx.stroke();
  }

  // Soft natural feathered dark eyebrows (filled soft base + feathered strokes — NO comb stripes!)
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo((512 + side * 22) * s, 419 * s);
    ctx.quadraticCurveTo((512 + side * 66) * s, 410 * s, (512 + side * 108) * s, 424 * s);
    ctx.quadraticCurveTo((512 + side * 66) * s, 424 * s, (512 + side * 22) * s, 434 * s);
    ctx.closePath();
    ctx.filter = `blur(${Math.max(1, 2.2 * s)}px)`;
    ctx.fillStyle = 'rgba(24,18,15,0.72)';
    ctx.fill();
    ctx.filter = 'none';

    // Dense overlapping natural brow hair strokes inside silhouette
    for (let i = 0; i < 65; i++) {
      const t = i / 64;
      const bx = (512 + side * (22 + t * 84)) * s;
      const arch = Math.sin(t * Math.PI * 0.9) * 7 * s;
      const spread = (1 - Math.pow(t, 1.5) * 0.55) * 11 * s;
      const yOff = (Math.sin(i * 12.9898) * 0.5) * spread;
      ctx.strokeStyle = i % 3 === 0 ? 'rgba(18,14,12,0.55)' : 'rgba(38,28,22,0.35)';
      ctx.lineWidth = (1.6 + (1 - t) * 0.8) * s;
      ctx.beginPath();
      ctx.moveTo(bx, 425 * s - arch + yOff);
      ctx.lineTo(bx + side * 7 * s, 423 * s - arch + yOff * 0.8);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Matte-realistic roughness map (eliminates plastic shiny nose!)
  const rCanvas = document.createElement('canvas');
  rCanvas.width = 256;
  rCanvas.height = 256;
  const rCtx = rCanvas.getContext('2d')!;
  rCtx.fillStyle = '#c4c4c4'; // ~0.77 smooth matte human skin
  rCtx.fillRect(0, 0, 256, 256);
  const softT = rCtx.createRadialGradient(128, 128, 6, 128, 128, 38);
  softT.addColorStop(0, '#a6a6a6');
  softT.addColorStop(1, '#c4c4c4');
  rCtx.fillStyle = softT;
  rCtx.fillRect(88, 86, 80, 72);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.needsUpdate = true;

  return { map, roughnessMap };
}

function createHairTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = PALETTE.hairDark;
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 2000; i++) {
    const x = (i * 7919) % 512;
    const y = (i * 3571) % 512;
    ctx.strokeStyle = i % 3 === 0 ? 'rgba(54,58,64,0.22)' : 'rgba(8,9,10,0.45)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (i % 5) - 2, y + 12 + (i % 7));
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Smooth matte cotton fleece / athletic twill fabric texture (NO harsh plaid grid lines!).
 */
function createSmoothFabricTextures(baseHex: string, darkHex: string, lightHex: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, lightHex);
  grad.addColorStop(0.45, baseHex);
  grad.addColorStop(1, darkHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // True pseudo-random soft cotton-fleece micro-grain (ZERO periodic diagonal dot stripes!)
  let rng = 1337;
  const rand = () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  for (let i = 0; i < 6500; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const r = 1 + rand() * 2.2;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.012)' : 'rgba(0,0,0,0.016)';
    ctx.fillRect(x, y, r, r);
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.needsUpdate = true;
  return map;
}

function createGumSoleTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, '#b9853b');
  grad.addColorStop(0.55, PALETTE.gumSole);
  grad.addColorStop(1, PALETTE.gumSoleDark);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 128);
  for (let x = 0; x < 512; x += 6) {
    ctx.fillStyle = x % 12 === 0 ? 'rgba(60,36,12,0.14)' : 'rgba(255,222,165,0.06)';
    ctx.fillRect(x, 0, 2.2, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function buildSculptedHeadGeo(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 40, 30, -Math.PI / 2, Math.PI * 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = evaluateHeadVertex(pos.getX(i), pos.getY(i), pos.getZ(i));
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Conformed short-cropped hair cap generated from the EXACT SAME head vertex function,
 * offset smoothly outward by only 3.5mm so there is ZERO floating brim gap anywhere!
 */
function buildHairCapGeo(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 40, 24, -Math.PI / 2, Math.PI * 2, 0, Math.PI * 0.52);
  const pos = geo.attributes.position as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);

    const phi = Math.atan2(ux, uz);
    const frontness = Math.max(0, Math.cos(phi));
    const sideMask = Math.exp(-Math.pow((Math.abs(phi) - Math.PI * 0.5) / 0.42, 2));

    // Clamp hairline height strictly on unit sphere BEFORE mapping to exact skull surface!
    // Front forehead line sits clean & straight horizontally above eyebrows (uy >= 0.56).
    // Sides stop cleanly above ears (uy >= 0.25). Back wraps gently down nape (uy >= 0.02).
    const minUy =
      0.04 +
      frontness * 0.45 +
      sideMask * (1 - frontness) * 0.24;

    const clampedUy = Math.max(minUy, uy);
    const horizLen = Math.hypot(ux, uz);
    const targetHoriz = Math.sqrt(Math.max(0, 1 - clampedUy * clampedUy));
    const scaleH = horizLen > 1e-5 ? targetHoriz / horizLen : 0;
    const fx = ux * scaleH;
    const fz = uz * scaleH;

    const [hx, hy, hz] = evaluateHeadVertex(fx, clampedUy, fz);

    // Taper hair thickness smoothly to flush scalp right at hairline edge (zero step gap!)
    const edgeDist = Math.max(0, Math.min(1, (uy - minUy) / 0.14));
    const thick = 0.0012 + edgeDist * 0.0036;
    pos.setXYZ(i, hx + fx * thick, hy + clampedUy * thick, hz + fz * thick);
  }
  geo.computeVertexNormals();
  return geo;
}

function buildEarGeo(side: -1 | 1): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.024);
  shape.bezierCurveTo(0.013, 0.025, 0.016, 0.010, 0.014, -0.005);
  shape.bezierCurveTo(0.011, -0.020, 0.005, -0.027, -0.002, -0.021);
  shape.bezierCurveTo(-0.007, -0.015, -0.005, 0.016, 0, 0.024);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.006,
    bevelEnabled: true,
    bevelSegments: 3,
    steps: 1,
    bevelSize: 0.0035,
    bevelThickness: 0.0035,
  });
  geo.center();
  if (side < 0) geo.scale(-1, 1, 1);
  geo.rotateY(side * Math.PI * 0.36);
  geo.computeVertexNormals();
  return geo;
}

function buildHoodieTorsoGeo(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0.0),
    new THREE.Vector2(0.146, 0.0),
    new THREE.Vector2(0.158, 0.024), // soft bunched waist hem
    new THREE.Vector2(0.150, 0.056),
    new THREE.Vector2(0.156, 0.14),
    new THREE.Vector2(0.168, 0.25),
    new THREE.Vector2(0.192, 0.35), // athletic chest broadening
    new THREE.Vector2(0.214, 0.43), // broad soft rounded shoulders blending flush into sleeves!
    new THREE.Vector2(0.192, 0.48), // smooth trapezius slope
    new THREE.Vector2(0.088, 0.525), // clean open collar neckline
    new THREE.Vector2(0.001, 0.528),
  ];
  const geo = new THREE.LatheGeometry(pts, 36);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    const y = pos.getY(i);
    let z = pos.getZ(i);
    const yn = y / 0.525;
    x *= 1.12;
    z *= 0.72;
    if (z > 0 && yn > 0.48 && yn < 0.86) {
      const pec = Math.sin(((yn - 0.48) / 0.38) * Math.PI) * Math.exp(-Math.pow((Math.abs(x) - 0.082) / 0.075, 2));
      z += pec * 0.020;
    }
    if (z < 0 && yn > 0.52 && yn < 0.88) {
      z -= Math.sin(((yn - 0.52) / 0.36) * Math.PI) * 0.014;
    }
    if (yn < 0.26) {
      const ang = Math.atan2(z, x);
      const wave = (1 - yn / 0.26) * Math.sin(ang * 5 + yn * 8) * 0.0038;
      x += Math.cos(ang) * wave;
      z += Math.sin(ang) * wave;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Draped fleece hood collar wrapping ONLY behind the neck & sides (-Z),
 * leaving the entire front chin, jawline, lips & upper neck 100% OPEN just like the reference!
 */
function buildDrapedHoodCollarGeo(): THREE.BufferGeometry {
  const curvePts: THREE.Vector3[] = [];
  const segs = 20;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs; // 0 = left collarbone, 0.5 = back of neck, 1 = right collarbone
    const ang = Math.PI * 0.26 + t * Math.PI * 1.48; // sweeps through PI (strictly -Z behind neck!), OPEN in front (+Z)!
    const rX = 0.095 + Math.sin(t * Math.PI) * 0.026;
    const rZ = 0.102 + Math.sin(t * Math.PI) * 0.028;
    const x = Math.sin(ang) * rX;
    const z = Math.cos(ang) * rZ - 0.022;
    const y = -0.012 + Math.sin(t * Math.PI) * 0.032; // low front dip, softly raised folded hood behind neck
    curvePts.push(new THREE.Vector3(x, y, z));
  }
  const curve = new THREE.CatmullRomCurve3(curvePts);
  const geo = new THREE.TubeGeometry(curve, 26, 0.028, 12, false);
  // Gently taper the two front collar tips flush into the collarbone chest
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    let y = pos.getY(i);
    const z = pos.getZ(i);
    if (z > 0.01) {
      y -= (z - 0.01) * 0.35;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Smooth continuous tapered limb with rounded hemisphere-blended ends so joints never show dark steps! */
function buildSmoothLimbGeo(len: number, rTop: number, rMid: number, rBot: number, segs = 20): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, -len - rBot * 0.45),
    new THREE.Vector2(rBot * 0.65, -len - rBot * 0.30),
    new THREE.Vector2(rBot * 0.94, -len - rBot * 0.08),
    new THREE.Vector2(rBot, -len * 0.92),
    new THREE.Vector2(rMid * 0.94, -len * 0.60),
    new THREE.Vector2(rMid, -len * 0.34),
    new THREE.Vector2(rTop, -len * 0.08),
    new THREE.Vector2(rTop * 0.94, rTop * 0.14),
    new THREE.Vector2(rTop * 0.65, rTop * 0.34),
    new THREE.Vector2(0.001, rTop * 0.45),
  ];
  const geo = new THREE.LatheGeometry(pts, segs);
  geo.computeVertexNormals();
  return geo;
}

function buildShoeUpperGeo(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.048, -0.095);
  shape.bezierCurveTo(-0.056, -0.03, -0.058, 0.05, -0.048, 0.115);
  shape.bezierCurveTo(-0.036, 0.155, 0.036, 0.155, 0.048, 0.115);
  shape.bezierCurveTo(0.058, 0.05, 0.056, -0.03, 0.048, -0.095);
  shape.bezierCurveTo(0.035, -0.118, -0.035, -0.118, -0.048, -0.095);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.068,
    bevelEnabled: true,
    bevelSegments: 4,
    steps: 2,
    bevelSize: 0.008,
    bevelThickness: 0.012,
  });
  geo.rotateX(Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let y = pos.getY(i);
    const z = pos.getZ(i);
    if (z > 0.02 && y > -0.038) {
      const slope = Math.min(1, (z - 0.02) / 0.13);
      y -= slope * 0.032 * ((y + 0.038) / 0.042);
    }
    pos.setXYZ(i, pos.getX(i), y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

function buildGumSoleGeo(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.052, -0.102);
  shape.bezierCurveTo(-0.060, -0.03, -0.062, 0.05, -0.052, 0.122);
  shape.bezierCurveTo(-0.038, 0.164, 0.038, 0.164, 0.052, 0.122);
  shape.bezierCurveTo(0.062, 0.05, 0.060, -0.03, 0.052, -0.102);
  shape.bezierCurveTo(0.038, -0.124, -0.038, -0.124, -0.052, -0.102);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.030,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: 0.004,
    bevelThickness: 0.004,
  });
  geo.rotateX(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/** Smooth continuous rounded anatomical palm blending smoothly into the wrist (zero flat cut seam!) */
function buildSculptedPalmGeo(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 22, 16);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    x *= 0.038;
    y *= 0.015;
    z *= 0.052;
    // Gently narrow wrist end smoothly so it blends organically into cuff/forearm
    if (z < 0) {
      const wt = Math.min(1, -z / 0.052);
      x *= 1 - 0.34 * wt;
      y *= 1 + 0.25 * wt;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

export function createDriverCharacter(isSoftwareGl = false): DriverCharacterRig {
  const disposables: Array<{ dispose: () => void }> = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    disposables.push(t);
    return t;
  };

  // High-quality procedural PBR textures
  const faceMaps = createFaceTexture(isSoftwareGl);
  trackTex(faceMaps.map);
  trackTex(faceMaps.roughnessMap);

  const hairMap = trackTex(createHairTexture());
  const hoodieMap = trackTex(createSmoothFabricTextures(PALETTE.hoodieBase, PALETTE.hoodieDark, PALETTE.hoodieLight));
  const pantsMap = trackTex(createSmoothFabricTextures(PALETTE.pantsBase, PALETTE.pantsDark, PALETTE.pantsLight));
  const gumSoleMap = trackTex(createGumSoleTexture());

  const faceMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: faceMaps.map,
      roughnessMap: faceMaps.roughnessMap,
      roughness: 0.82,
      metalness: 0.0,
    })
  );
  const skinMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(PALETTE.skinBase),
      roughness: 0.72,
      metalness: 0.0,
    })
  );
  const hairMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: hairMap,
      color: 0x929498,
      roughness: 0.78,
      metalness: 0.0,
    })
  );
  const hoodieMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: hoodieMap,
      roughness: 0.90,
      metalness: 0.0,
    })
  );
  const cuffMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(PALETTE.hoodieDark),
      roughness: 0.92,
      metalness: 0.0,
    })
  );
  const pantsMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: pantsMap,
      roughness: 0.88,
      metalness: 0.0,
    })
  );
  const shoeUpperMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(PALETTE.shoeWhite),
      roughness: 0.64,
      metalness: 0.0,
    })
  );
  const gumSoleMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: gumSoleMap,
      roughness: 0.80,
      metalness: 0.0,
    })
  );
  const scleraMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe6dcd2,
      roughness: 0.16,
      metalness: 0.0,
    })
  );
  const irisMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2c180c,
      roughness: 0.08,
      metalness: 0.04,
    })
  );
  const pupilMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x090706 }));
  const catchlightMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xfaf6f0 }));
  const nailMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xb78464, // subtle natural skin-tinted fingernail (zero white sticker dots!)
      roughness: 0.44,
      metalness: 0.0,
    })
  );

  // Smooth reusable geometries
  const phalanxGeo = trackGeo(buildSmoothLimbGeo(1, 0.46, 0.44, 0.40, 12));
  const knuckleGeo = trackGeo(new THREE.SphereGeometry(0.45, 10, 8));
  const palmGeo = trackGeo(buildSculptedPalmGeo());
  const nailGeo = trackGeo(new THREE.SphereGeometry(0.24, 8, 6));
  const earGeoL = trackGeo(buildEarGeo(1));
  const earGeoR = trackGeo(buildEarGeo(-1));
  const eyeBallGeo = trackGeo(new THREE.SphereGeometry(0.0112, 18, 14));
  const irisGeo = trackGeo(new THREE.CircleGeometry(0.0056, 18));
  const pupilGeo = trackGeo(new THREE.CircleGeometry(0.0028, 14));
  const catchGeo = trackGeo(new THREE.CircleGeometry(0.0010, 10));
  const upperLidGeo = trackGeo(new THREE.SphereGeometry(0.0121, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.54));
  const lowerLidGeo = trackGeo(new THREE.SphereGeometry(0.0120, 16, 10, 0, Math.PI * 2, Math.PI * 0.68, Math.PI * 0.32));

  const castShadowMesh = <T extends THREE.Mesh>(m: T): T => {
    m.castShadow = !isSoftwareGl;
    m.receiveShadow = true;
    return m;
  };

  /** Smooth anatomical hand with seamless palm + 5 naturally tapered 2-segment fingers! */
  const buildHand = (side: -1 | 1): ArticulatedHand => {
    const hRoot = new THREE.Group();
    const palm = castShadowMesh(new THREE.Mesh(palmGeo, skinMat));
    palm.position.set(0, 0, 0.006);
    hRoot.add(palm);

    const makeFinger = (
      basePos: [number, number, number],
      proxLen: number,
      distLen: number,
      radius: number,
      restRot: [number, number, number],
      isThumb = false
    ): ArticulatedFinger => {
      const basePivot = new THREE.Group();
      basePivot.position.set(basePos[0], basePos[1], basePos[2]);
      basePivot.rotation.set(restRot[0], restRot[1], restRot[2]);

      const seg1 = castShadowMesh(new THREE.Mesh(phalanxGeo, skinMat));
      seg1.rotation.x = -Math.PI / 2;
      seg1.scale.set(radius * 2.1, proxLen, radius * 1.95);
      basePivot.add(seg1);

      const distalPivot = new THREE.Group();
      distalPivot.position.set(0, 0, proxLen);
      const midKn = castShadowMesh(new THREE.Mesh(knuckleGeo, skinMat));
      midKn.scale.setScalar(radius * 1.92);
      distalPivot.add(midKn);

      const seg2 = castShadowMesh(new THREE.Mesh(phalanxGeo, skinMat));
      seg2.rotation.x = -Math.PI / 2;
      seg2.scale.set(radius * 1.9, distLen, radius * 1.78);
      distalPivot.add(seg2);

      const nail = new THREE.Mesh(nailGeo, nailMat);
      nail.scale.set(radius * 2.1, radius * 0.35, radius * 2.2);
      nail.position.set(0, radius * 0.78, distLen * 0.88);
      distalPivot.add(nail);

      basePivot.add(distalPivot);
      hRoot.add(basePivot);

      return {
        basePivot,
        distalPivot,
        restRotX: restRot[0],
        restRotY: restRot[1],
        restRotZ: restRot[2],
        isThumb,
      };
    };

    const thumbSide = -side;
    const thumb = makeFinger([thumbSide * 0.030, -0.004, 0.002], 0.035, 0.028, 0.0094, [0.16, thumbSide * 0.68, thumbSide * 0.22], true);
    const index = makeFinger([thumbSide * 0.022, 0.002, 0.044], 0.037, 0.030, 0.0082, [0.06, thumbSide * 0.06, 0]);
    const middle = makeFinger([thumbSide * 0.004, 0.004, 0.048], 0.041, 0.032, 0.0084, [0.05, 0.0, 0]);
    const ring = makeFinger([-thumbSide * 0.013, 0.002, 0.044], 0.037, 0.029, 0.0079, [0.07, -thumbSide * 0.05, 0]);
    const pinky = makeFinger([-thumbSide * 0.027, -0.002, 0.037], 0.029, 0.024, 0.0070, [0.10, -thumbSide * 0.11, 0]);

    return { root: hRoot, thumb, index, middle, ring, pinky };
  };

  // === FULL ARTICULATED HUMANOID SKELETON ===
  const root = new THREE.Group();
  const pelvis = new THREE.Group();
  pelvis.position.set(0, 0.90, 0);
  root.add(pelvis);

  // Smooth rounded dark pants pelvis blending flush into thighs
  const pelvisMesh = castShadowMesh(new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.150, 26, 20)), pantsMat));
  pelvisMesh.scale.set(1.12, 0.78, 0.80);
  pelvisMesh.position.set(0, 0.022, -0.006);
  pelvis.add(pelvisMesh);

  // Spine & Chest (green fleece hoodie!)
  const spine = new THREE.Group();
  spine.position.set(0, 0.08, 0);
  pelvis.add(spine);

  const hoodieTorso = castShadowMesh(new THREE.Mesh(trackGeo(buildHoodieTorsoGeo()), hoodieMat));
  hoodieTorso.position.set(0, -0.028, 0);
  spine.add(hoodieTorso);

  const chest = new THREE.Group();
  chest.position.set(0, 0.24, 0);
  spine.add(chest);

  // Open draped fleece hood collar behind neck (exposes full neck, jawline & lips!)
  const hoodCollar = castShadowMesh(new THREE.Mesh(trackGeo(buildDrapedHoodCollarGeo()), hoodieMat));
  hoodCollar.position.set(0, 0.245, -0.004);
  chest.add(hoodCollar);

  // Neck + Sculpted Head Group
  const neck = new THREE.Group();
  neck.position.set(0, 0.268, 0.0);
  chest.add(neck);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.112, 0.006);
  // Balanced natural adult head-to-shoulder proportion matching reference image!
  headGroup.scale.set(1.09, 1.08, 1.09);

  const neckMesh = castShadowMesh(new THREE.Mesh(trackGeo(buildSmoothLimbGeo(0.118, 0.050, 0.053, 0.060, 20)), skinMat));
  neckMesh.position.set(0, 0.088, 0);
  neck.add(neckMesh);

  const headMesh = castShadowMesh(new THREE.Mesh(trackGeo(buildSculptedHeadGeo()), faceMat));
  headGroup.add(headMesh);

  const earL = castShadowMesh(new THREE.Mesh(trackGeo(earGeoL), skinMat));
  earL.position.set(0.081, -0.004, -0.010);
  const earR = castShadowMesh(new THREE.Mesh(trackGeo(earGeoR), skinMat));
  earR.position.set(-0.081, -0.004, -0.010);
  headGroup.add(earL, earR);

  // Calm natural almond-shaped dark brown eyes with upper & lower eyelids
  const eyelids: THREE.Mesh[] = [];
  for (const side of [-1, 1]) {
    const eyePivot = new THREE.Group();
    eyePivot.position.set(side * 0.0275, 0.0115, 0.0808);
    const ball = new THREE.Mesh(eyeBallGeo, scleraMat);
    const iris = new THREE.Mesh(irisGeo, irisMat);
    iris.position.set(0, 0, 0.0110);
    const pupil = new THREE.Mesh(pupilGeo, pupilMat);
    pupil.position.set(0, 0, 0.0113);
    const catchL = new THREE.Mesh(catchGeo, catchlightMat);
    catchL.position.set(side * 0.0014 + 0.0014, 0.0018, 0.0116);
    // Natural calm upper eyelid covers top ~25% of iris (eliminates startled stare!)
    const uLid = new THREE.Mesh(upperLidGeo, skinMat);
    uLid.rotation.x = -0.34;
    const lLid = new THREE.Mesh(lowerLidGeo, skinMat);
    lLid.rotation.x = -0.18;
    eyelids.push(uLid);
    eyePivot.add(ball, iris, pupil, catchL, uLid, lLid);
    headGroup.add(eyePivot);
  }

  // Conformed cropped black hair cap (flush against scalp, ZERO gap!)
  const hairCap = castShadowMesh(new THREE.Mesh(trackGeo(buildHairCapGeo()), hairMat));
  headGroup.add(hairCap);

  neck.add(headGroup);

  // === SMOOTH FK SKELETON ARMS (idle, walk, sit_bench, enter_vehicle, exit_vehicle) ===
  const upperArmGeo = trackGeo(buildSmoothLimbGeo(0.285, 0.058, 0.052, 0.046, 20));
  const forearmGeo = trackGeo(buildSmoothLimbGeo(0.265, 0.046, 0.040, 0.032, 20));
  const cuffGeo = trackGeo(new THREE.CylinderGeometry(0.036, 0.034, 0.042, 18));

  const buildFkArm = (side: -1 | 1) => {
    const shPivot = new THREE.Group();
    // Recessed cleanly inside rounded hoodie shoulder slope (NO popped ball!)
    shPivot.position.set(side * 0.194, 0.185, 0.0);
    const upper = castShadowMesh(new THREE.Mesh(upperArmGeo, hoodieMat));
    shPivot.add(upper);

    const elPivot = new THREE.Group();
    elPivot.position.set(0, -0.285, 0);
    const fore = castShadowMesh(new THREE.Mesh(forearmGeo, hoodieMat));
    const cuff = castShadowMesh(new THREE.Mesh(cuffGeo, cuffMat));
    cuff.position.set(0, -0.252, 0);
    elPivot.add(fore, cuff);

    const hand = buildHand(side);
    hand.root.position.set(0, -0.278, 0.0);
    hand.root.rotation.x = Math.PI / 2;
    elPivot.add(hand.root);
    shPivot.add(elPivot);
    chest.add(shPivot);

    return { shPivot, elPivot, hand };
  };

  const fkLeft = buildFkArm(1);
  const fkRight = buildFkArm(-1);

  // === WORLD-SPACE SEATED IK ARMS (smooth sleeves + cuffs + 5-finger articulated hands on wheel/controls!) ===
  const ikArmGroup = new THREE.Group();
  ikArmGroup.visible = false;
  const ikUpperGeo = trackGeo(new THREE.CylinderGeometry(0.046, 0.058, ARM_UPPER_LEN, 18));
  const ikLowerGeo = trackGeo(new THREE.CylinderGeometry(0.032, 0.046, ARM_LOWER_LEN, 18));
  const ikElbowGeo = trackGeo(new THREE.SphereGeometry(0.046, 16, 14));
  const ikCuffGeo = trackGeo(new THREE.CylinderGeometry(0.031, 0.034, 0.042, 18));
  const ikShoulderCapGeo = trackGeo(new THREE.SphereGeometry(0.060, 16, 14));

  const buildIkArm = (side: -1 | 1) => {
    const shCap = castShadowMesh(new THREE.Mesh(ikShoulderCapGeo, hoodieMat));
    const upper = castShadowMesh(new THREE.Mesh(ikUpperGeo, hoodieMat));
    const elbow = castShadowMesh(new THREE.Mesh(ikElbowGeo, hoodieMat));
    const lower = castShadowMesh(new THREE.Mesh(ikLowerGeo, hoodieMat));
    const cuff = castShadowMesh(new THREE.Mesh(ikCuffGeo, cuffMat));
    const hand = buildHand(side);
    ikArmGroup.add(shCap, upper, elbow, lower, cuff, hand.root);
    return { shCap, upper, elbow, lower, cuff, hand };
  };
  const ikLeft = buildIkArm(1);
  const ikRight = buildIkArm(-1);

  // === SMOOTH LEGS, DARK PANTS & WHITE SNEAKERS WITH BROWN GUM SOLES ===
  const thighGeo = trackGeo(buildSmoothLimbGeo(0.41, 0.089, 0.075, 0.061, 22));
  const shinGeo = trackGeo(buildSmoothLimbGeo(0.395, 0.061, 0.057, 0.041, 22));
  const shoeUpperGeo = trackGeo(buildShoeUpperGeo());
  const gumSoleGeo = trackGeo(buildGumSoleGeo());
  const shoeCollarGeo = trackGeo(new THREE.TorusGeometry(0.042, 0.007, 10, 18));

  const buildLeg = (side: -1 | 1) => {
    const hipPivot = new THREE.Group();
    hipPivot.position.set(side * 0.094, -0.025, 0);
    const thigh = castShadowMesh(new THREE.Mesh(thighGeo, pantsMat));
    hipPivot.add(thigh);

    const kneePivot = new THREE.Group();
    kneePivot.position.set(0, -0.41, 0);
    const shin = castShadowMesh(new THREE.Mesh(shinGeo, pantsMat));
    kneePivot.add(shin);

    const anklePivot = new THREE.Group();
    anklePivot.position.set(0, -0.395, 0);
    const footGroup = new THREE.Group();
    const shoeUpper = castShadowMesh(new THREE.Mesh(shoeUpperGeo, shoeUpperMat));
    shoeUpper.position.set(0, -0.008, 0.015);
    const shoeCollar = castShadowMesh(new THREE.Mesh(shoeCollarGeo, shoeUpperMat));
    shoeCollar.rotation.x = Math.PI / 2;
    shoeCollar.position.set(0, -0.004, -0.015);
    const gumSole = castShadowMesh(new THREE.Mesh(gumSoleGeo, gumSoleMat));
    gumSole.position.set(0, -0.061, 0.015);
    footGroup.add(shoeUpper, shoeCollar, gumSole);
    anklePivot.add(footGroup);

    kneePivot.add(anklePivot);
    hipPivot.add(kneePivot);
    pelvis.add(hipPivot);

    return { hipPivot, kneePivot, anklePivot };
  };

  const legL = buildLeg(1);
  const legR = buildLeg(-1);

  const poseState = createInitialDriverPoseState('sit_drive');
  const _ikUp = new THREE.Vector3(0, 1, 0);
  const _ikA = new THREE.Vector3();
  const _ikB = new THREE.Vector3();
  const _ikDir = new THREE.Vector3();
  const _ikMid = new THREE.Vector3();

  const applyFingerCurl = (f: ArticulatedFinger, c: FingerCurlAngles) => {
    if (f.isThumb) {
      f.basePivot.rotation.set(f.restRotX + c.mcp * 0.65, f.restRotY - c.splay * 0.3, f.restRotZ);
      f.distalPivot.rotation.x = c.pip * 0.9;
    } else {
      f.basePivot.rotation.set(f.restRotX + c.mcp, f.restRotY + c.splay, f.restRotZ);
      f.distalPivot.rotation.x = c.pip;
    }
  };

  const applyHandPose = (hand: ArticulatedHand, pose: HandFingerPose) => {
    applyFingerCurl(hand.thumb, pose.thumb);
    applyFingerCurl(hand.index, pose.index);
    applyFingerCurl(hand.middle, pose.middle);
    applyFingerCurl(hand.ring, pose.ring);
    applyFingerCurl(hand.pinky, pose.pinky);
  };

  const placeSeg = (mesh: THREE.Mesh, start: Vec3, end: Vec3) => {
    _ikA.set(start.x, start.y, start.z);
    _ikB.set(end.x, end.y, end.z);
    _ikDir.subVectors(_ikB, _ikA);
    const len = _ikDir.length();
    if (len < 1e-5) return;
    _ikMid.addVectors(_ikA, _ikB).multiplyScalar(0.5);
    mesh.position.copy(_ikMid);
    _ikDir.multiplyScalar(1 / len);
    mesh.quaternion.setFromUnitVectors(_ikUp, _ikDir);
  };

  const setHeadVisible = (visible: boolean) => {
    headGroup.visible = visible;
    neck.visible = visible;
    hoodCollar.visible = visible;
  };

  const setBodyVisible = (visible: boolean) => {
    pelvis.visible = visible;
  };

  const setUseWorldArmIK = (enabled: boolean) => {
    fkLeft.shPivot.visible = !enabled;
    fkRight.shPivot.visible = !enabled;
    ikArmGroup.visible = enabled;
  };

  const updatePose = (mode: DriverAnimMode, dt: number, opts?: DriverPoseOptions) => {
    const p = stepDriverPose(poseState, mode, dt, opts);

    pelvis.position.set(p.pelvisOffsetX, 0.90 + p.pelvisOffsetY, p.pelvisOffsetZ);
    pelvis.rotation.set(p.pelvis.x, p.pelvis.y, p.pelvis.z);
    spine.rotation.set(p.spine.x, p.spine.y, p.spine.z);
    chest.rotation.set(p.chest.x, p.chest.y, p.chest.z);
    neck.rotation.set(p.neck.x, p.neck.y, p.neck.z);
    headGroup.rotation.set(p.head.x, p.head.y, p.head.z);

    // Calm resting eyelid (-0.34) closes smoothly to +0.52 during natural blinks!
    const lidPitch = -0.34 + p.blinkWeight * 0.86;
    for (let i = 0; i < eyelids.length; i++) {
      eyelids[i].rotation.x = lidPitch;
    }

    if (fkLeft.shPivot.visible) {
      fkLeft.shPivot.rotation.set(p.leftShoulder.x, p.leftShoulder.y, p.leftShoulder.z);
      fkLeft.elPivot.rotation.set(p.leftElbow.x, p.leftElbow.y, p.leftElbow.z);
      applyHandPose(fkLeft.hand, p.leftFingers);
    }
    if (fkRight.shPivot.visible) {
      fkRight.shPivot.rotation.set(p.rightShoulder.x, p.rightShoulder.y, p.rightShoulder.z);
      fkRight.elPivot.rotation.set(p.rightElbow.x, p.rightElbow.y, p.rightElbow.z);
      applyHandPose(fkRight.hand, p.rightFingers);
    }

    legL.hipPivot.rotation.set(p.leftHip.x, p.leftHip.y, p.leftHip.z);
    legL.kneePivot.rotation.set(p.leftKnee.x, p.leftKnee.y, p.leftKnee.z);
    legL.anklePivot.rotation.set(p.leftAnkle.x, p.leftAnkle.y, p.leftAnkle.z);
    legR.hipPivot.rotation.set(p.rightHip.x, p.rightHip.y, p.rightHip.z);
    legR.kneePivot.rotation.set(p.rightKnee.x, p.rightKnee.y, p.rightKnee.z);
    legR.anklePivot.rotation.set(p.rightAnkle.x, p.rightAnkle.y, p.rightAnkle.z);
  };

  const applySingleArmIK = (
    arm: typeof ikLeft,
    shoulder: Vec3,
    target: Vec3,
    poleHint: Vec3
  ) => {
    const res = solveTwoBoneIK(shoulder, target, poleHint, ARM_UPPER_LEN, ARM_LOWER_LEN);
    arm.shCap.position.set(shoulder.x, shoulder.y, shoulder.z);
    placeSeg(arm.upper, shoulder, res.elbow);
    arm.elbow.position.set(res.elbow.x, res.elbow.y, res.elbow.z);
    placeSeg(arm.lower, res.elbow, res.hand);
    _ikA.set(res.elbow.x, res.elbow.y, res.elbow.z);
    _ikB.set(res.hand.x, res.hand.y, res.hand.z);
    _ikDir.subVectors(_ikB, _ikA).normalize();
    arm.cuff.position.set(
      res.hand.x - _ikDir.x * 0.030,
      res.hand.y - _ikDir.y * 0.030,
      res.hand.z - _ikDir.z * 0.030
    );
    arm.cuff.quaternion.setFromUnitVectors(_ikUp, _ikDir);

    arm.hand.root.position.set(res.hand.x, res.hand.y, res.hand.z);
    arm.hand.root.lookAt(
      res.hand.x + _ikDir.x * 0.25,
      res.hand.y + _ikDir.y * 0.25,
      res.hand.z + _ikDir.z * 0.25
    );
  };

  const applySeatedArmIK = (
    parentGroup: THREE.Group,
    leftShoulder: Vec3,
    leftTarget: Vec3,
    leftPoleHint: Vec3,
    rightShoulder: Vec3,
    rightTarget: Vec3,
    rightPoleHint: Vec3,
    _leftGrip: HandGripMode = 'wheel',
    _rightGrip: HandGripMode = 'wheel',
    _dt = 0.016
  ) => {
    if (ikArmGroup.parent !== parentGroup) {
      parentGroup.add(ikArmGroup);
    }
    applySingleArmIK(ikLeft, leftShoulder, leftTarget, leftPoleHint);
    applySingleArmIK(ikRight, rightShoulder, rightTarget, rightPoleHint);
    applyHandPose(ikLeft.hand, poseState.current.leftFingers);
    applyHandPose(ikRight.hand, poseState.current.rightFingers);
  };

  const applyTerrainFootIK = (
    leftHeightOff: number,
    rightHeightOff: number,
    slopePitch: number,
    slopeRoll: number
  ) => {
    const clampedL = THREE.MathUtils.clamp(leftHeightOff, -0.18, 0.22);
    const clampedR = THREE.MathUtils.clamp(rightHeightOff, -0.18, 0.22);
    const pitch = THREE.MathUtils.clamp(slopePitch, -0.45, 0.45);
    const roll = THREE.MathUtils.clamp(slopeRoll, -0.35, 0.35);

    // Lower pelvis slightly to the lower foot so downhill shoe never floats above slope
    const minDrop = Math.min(clampedL, clampedR);
    pelvis.position.y += Math.max(-0.14, minDrop * 0.72);

    // Bend uphill hip & knee subtly to lift higher foot onto rock/slope
    const liftL = Math.max(0, clampedL - minDrop);
    const liftR = Math.max(0, clampedR - minDrop);
    legL.hipPivot.rotation.x -= liftL * 1.95;
    legL.kneePivot.rotation.x += liftL * 3.15;
    legR.hipPivot.rotation.x -= liftR * 1.95;
    legR.kneePivot.rotation.x += liftR * 3.15;

    // Align shoe soles cleanly parallel to ground slope normal
    legL.anklePivot.rotation.x -= pitch * 0.85 + liftL * 1.0;
    legL.anklePivot.rotation.z += roll * 0.8;
    legR.anklePivot.rotation.x -= pitch * 0.85 + liftR * 1.0;
    legR.anklePivot.rotation.z += roll * 0.8;
  };

  updatePose('idle', 0.016);

  return {
    root,
    pelvis,
    spine,
    chest,
    neck,
    headGroup,
    leftShoulderPivot: fkLeft.shPivot,
    leftElbowPivot: fkLeft.elPivot,
    leftHand: fkLeft.hand,
    rightShoulderPivot: fkRight.shPivot,
    rightElbowPivot: fkRight.elPivot,
    rightHand: fkRight.hand,
    leftHipPivot: legL.hipPivot,
    leftKneePivot: legL.kneePivot,
    leftAnklePivot: legL.anklePivot,
    rightHipPivot: legR.hipPivot,
    rightKneePivot: legR.kneePivot,
    rightAnklePivot: legR.anklePivot,
    ikArmGroup,
    setHeadVisible,
    setBodyVisible,
    setUseWorldArmIK,
    applySeatedArmIK,
    applyTerrainFootIK,
    updatePose,
    dispose: () => {
      for (const item of disposables) {
        item.dispose();
      }
    },
  };
}
