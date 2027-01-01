import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  TRACK_WIDTH,
  WHEELBASE,
  WHEEL_RADIUS,
  type VehicleState,
} from '../physics';
import {
  PAINT_COLORS,
  type PaintColorId,
} from '../settings';
import {
  createDashScreenController,
  type DashScreenController,
  type ProceduralTextureLibrary,
} from '../textures';
import { getAltitudeMeters, getCompassDegrees, getCompassLabel } from '../worldMath';
import {
  computeSteeringHandTargets,
  type HandActionState,
  type IgnitionPhase,
  type Vec3,
} from '../drivingRealism';
import { createDriverCharacter } from '../characters/driverCharacter';
import type { HandGripMode } from '../characters/driverPose';
import {
  createBrushedMetalTextureSet,
  createDigitalClusterController,
  createReverseOverlayController,
  type DigitalClusterController,
  type ReverseOverlayController,
} from './digitalCluster';
import { createWindscreenRainController, type SerializedWindscreenMudSplat } from './windscreenRain';
import { createMudMaskController, type SerializedMudMaskState } from './mudMask';

export interface VehicleMirrorSlots {
  rear: THREE.Mesh;
  left: THREE.Mesh;
  right: THREE.Mesh;
}

export interface VehicleRig {
  root: THREE.Group;
  body: THREE.Group;
  paintMaterials: THREE.MeshStandardMaterial[];
  mirrorMaterials: THREE.MeshPhysicalMaterial[];
  glassMaterial: THREE.MeshPhysicalMaterial;
  headlightBeams: THREE.Group;
  headlightSpots: THREE.SpotLight[];
  headlightBulbs: THREE.MeshStandardMaterial;
  taillightMat: THREE.MeshStandardMaterial;
  cockpitCameraAnchor: THREE.Object3D;
  chaseCameraAnchor: THREE.Object3D;
  exhaustTip: THREE.Object3D;
  wheels: Array<{ pivot: THREE.Group; spin: THREE.Group }>;
  steeringWheel: THREE.Group;
  driverHands: THREE.Group;
  doorLeftPivot: THREE.Group;
  doorRightPivot: THREE.Group;
  speedoNeedle: THREE.Object3D;
  tachoNeedle: THREE.Object3D;
  gearLever: THREE.Group;
  transferLever: THREE.Group;
  handbrakeLever: THREE.Group;
  pedalClutch: THREE.Object3D;
  pedalBrake: THREE.Object3D;
  pedalThrottle: THREE.Object3D;
  wiperLeft: THREE.Group;
  wiperRight: THREE.Group;
  dashScreen: DashScreenController;
  midScreen: MidScreenController;
  digitalCluster: DigitalClusterController;
  reverseOverlay: ReverseOverlayController;
  mirrors: VehicleMirrorSlots;
  touchscreenMesh: THREE.Mesh;
  interactables: Array<{ mesh: THREE.Object3D; action: 'touchscreen' | 'diff' | 'lights' | 'wipers' | 'door' | 'horn' | 'ignition' | 'dome' }>;
  contactShadow: THREE.Mesh;
  setPaintColor: (id: PaintColorId) => void;
  setShowHands: (visible: boolean) => void;
  setDriverHeadVisible?: (visible: boolean) => void;
  setMirrorTexture: (slot: 'rear' | 'left' | 'right', texture: THREE.Texture | null) => void;
  setReverseCameraTexture: (texture: THREE.Texture | null, active: boolean, steerAngleRad: number, distanceM: number) => void;
  setCockpitExtras: (extras: {
    handAction: HandActionState;
    indicatorDir: -1 | 0 | 1;
    indicatorBlinkOn: boolean;
    hornHeld: boolean;
    fuelPct: number;
    tempPct: number;
    clockTime?: string;
    clockDate?: string;
    rainIntensity?: number;
    wetness?: number;
    nightFactor?: number;
    dt?: number;
  }) => void;
  updateFromState: (state: VehicleState, clearcoatFlake: boolean, isNightOrFog?: boolean) => void;
  setEnvMap: (envMap: THREE.Texture | null) => void;
  setShadowMirrorProxyMode?: (useProxy: boolean) => void;
  setRoofLightsEnabled?: (enabled: boolean) => void;
  serializeMudState?: () => {
    mask: Omit<SerializedMudMaskState, 'version' | 'mudBuildup' | 'mudDryness' | 'mudHood' | 'mudSides' | 'mudGlass' | 'wheelMud'>;
    windshieldSplats: SerializedWindscreenMudSplat[];
    windshieldSmear: number;
  };
  hydrateMudState?: (
    data: Partial<SerializedMudMaskState>,
    windshieldSplats?: SerializedWindscreenMudSplat[],
    windshieldSmear?: number
  ) => void;
  getMudTelemetry?: () => {
    windshieldMud: number;
    smear: number;
    sideMud: number;
    hoodMud: number;
    glassMud: number;
  };
  dispose: () => void;
}

interface MidScreenController {
  texture: THREE.CanvasTexture;
  update: (gear: number, speedKmh: number, lowRange: boolean, diffLock: boolean, ignitionPhase: IgnitionPhase) => void;
  dispose: () => void;
}

/**
 * Lossless static batching helper: merges direct static child meshes of `group`
 * grouped by (material.uuid, castShadow, receiveShadow) into single draw calls.
 */
function mergeStaticChildMeshes(
  group: THREE.Group,
  exclude: Set<THREE.Object3D>,
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T
): number {
  group.updateMatrix();
  const buckets = new Map<
    string,
    {
      material: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      geometries: THREE.BufferGeometry[];
      meshes: THREE.Mesh[];
    }
  >();

  for (const child of [...group.children]) {
    if (!(child instanceof THREE.Mesh)) continue;
    if (exclude.has(child)) continue;
    const mat = child.material;
    if (Array.isArray(mat) || mat.transparent) continue;
    if (mat instanceof THREE.MeshBasicMaterial && mat.map) continue;

    child.updateMatrix();
    const key = `${mat.uuid}|${child.castShadow ? 1 : 0}|${child.receiveShadow ? 1 : 0}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: mat,
        castShadow: child.castShadow,
        receiveShadow: child.receiveShadow,
        geometries: [],
        meshes: [],
      };
      buckets.set(key, bucket);
    }

    const src = child.geometry.index ? child.geometry.toNonIndexed() : child.geometry.clone();
    src.applyMatrix4(child.matrix);

    if (!src.getAttribute('normal')) {
      src.computeVertexNormals();
    }
    if (!src.getAttribute('uv')) {
      const count = src.getAttribute('position').count;
      src.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
    }
    for (const attrName of Object.keys(src.attributes)) {
      if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
        src.deleteAttribute(attrName);
      }
    }

    bucket.geometries.push(src);
    bucket.meshes.push(child);
  }

  let savedDrawCalls = 0;
  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < 2) {
      for (const g of bucket.geometries) g.dispose();
      continue;
    }
    const merged = mergeGeometries(bucket.geometries, false);
    for (const g of bucket.geometries) g.dispose();
    if (!merged) continue;

    const mergedMesh = new THREE.Mesh(trackGeo(merged), bucket.material);
    mergedMesh.castShadow = bucket.castShadow;
    mergedMesh.receiveShadow = bucket.receiveShadow;
    mergedMesh.matrixAutoUpdate = false;
    mergedMesh.updateMatrix();
    for (const m of bucket.meshes) {
      group.remove(m);
    }
    group.add(mergedMesh);
    savedDrawCalls += bucket.meshes.length - 1;
  }
  return savedDrawCalls;
}

/** Flip U coordinate on mirror glass planes so live rear camera textures reflect naturally like glass mirrors. */
function flipPlaneGeometryU(geo: THREE.PlaneGeometry): THREE.PlaneGeometry {
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) {
    uv.setX(i, 1 - uv.getX(i));
  }
  uv.needsUpdate = true;
  return geo;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

// Horizontal mesh grille texture (original dark hexagonal/diamond wire mesh, no brand logo)
function createHorizontalMeshGrilleTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 128);
  ctx.fillStyle = '#0c0e0d';
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = '#2c312e';
  ctx.lineWidth = 3;
  for (let y = 8; y < 128; y += 14) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }
  ctx.strokeStyle = '#1e2220';
  ctx.lineWidth = 2;
  for (let x = 0; x < 256; x += 18) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 9, 128);
    ctx.moveTo(x + 9, 0);
    ctx.lineTo(x, 128);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1);
  return tex;
}

// Bronze 8-hole off-road wheel face texture (deep dark 8 holes + lug bolts + satin bronze rim dish)
function createBronze8HoleFaceTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size, size);
  const cx = size / 2;
  const cy = size / 2;

  // Satin bronze radial dish base
  const grad = ctx.createRadialGradient(cx, cy, 18, cx, cy, 126);
  grad.addColorStop(0, '#785a35');
  grad.addColorStop(0.32, '#9e7642');
  grad.addColorStop(0.75, '#8c6638');
  grad.addColorStop(0.92, '#b0864d');
  grad.addColorStop(1, '#584023');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, 128, 0, Math.PI * 2);
  ctx.fill();

  // Outer beadlock bolt accents
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    ctx.fillStyle = '#d3b27e';
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * 114, cy + Math.sin(a) * 114, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // 8 recessed dark circular holes around wheel face
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const hx = cx + Math.cos(a) * 76;
    const hy = cy + Math.sin(a) * 76;
    ctx.fillStyle = '#47331b';
    ctx.beginPath();
    ctx.arc(hx, hy, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0f100f';
    ctx.beginPath();
    ctx.arc(hx, hy, 15.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Center raised matte hub & 5 wheel nuts (zero logo!)
  ctx.fillStyle = '#252321';
  ctx.beginPath();
  ctx.arc(cx, cy, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#a47d47';
  ctx.lineWidth = 4;
  ctx.stroke();

  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
    ctx.fillStyle = '#c4c7c4';
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * 23, cy + Math.sin(a) * 23, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// High-contrast analog RPM (0..8) and Speedometer (0..180 km/h) dial textures
function createClusterDial(
  label: string,
  min: number,
  max: number,
  step: number,
  redlineStart: number,
  accentHex: string
): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size, size);
  const cx = size / 2;
  const cy = size / 2;

  ctx.fillStyle = '#0e1110';
  ctx.fillRect(0, 0, size, size);

  // Brushed outer bezel ring
  ctx.strokeStyle = '#5c635f';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.arc(cx, cy, 118, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#262b28';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, 108, 0, Math.PI * 2);
  ctx.stroke();

  const startAng = Math.PI * 0.78;
  const endAng = Math.PI * 2.22;
  const span = endAng - startAng;

  // Redline / high-speed arc
  const redT = (redlineStart - min) / (max - min);
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, 98, startAng + span * redT, endAng);
  ctx.stroke();

  const subCount = ((max - min) / step) * 2;
  for (let i = 0; i <= subCount; i++) {
    const t = i / subCount;
    const ang = startAng + span * t;
    const major = i % 2 === 0;
    const r0 = major ? 80 : 89;
    const r1 = 104;
    ctx.strokeStyle = t >= redT ? accentHex : '#eef2ec';
    ctx.lineWidth = major ? 4 : 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
    ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
    ctx.stroke();

    if (major) {
      const val = Math.round(min + t * (max - min));
      ctx.fillStyle = t >= redT ? accentHex : '#eef2ec';
      ctx.font = 'bold 20px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(val), cx + Math.cos(ang) * 61, cy + Math.sin(ang) * 61);
    }
  }

  ctx.fillStyle = '#9aa39d';
  ctx.font = '600 14px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, cx, cy + 52);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Vertical digital MID screen placed BETWEEN the two analog gauges (Gear + km/h!)
function createMidScreenController(): MidScreenController {
  const [c, ctx] = makeCanvas(160, 256);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  let lastKey = '';

  const update = (
    gear: number,
    speedKmh: number,
    lowRange: boolean,
    diffLock: boolean,
    ignitionPhase: IgnitionPhase
  ) => {
    const isOff = ignitionPhase === 'off';
    const gearText = gear === -1 ? 'R' : gear === 0 ? 'N' : String(gear);
    const spd = Math.round(speedKmh);
    const key = isOff ? 'OFF' : `${gearText}-${spd}-${lowRange ? 1 : 0}-${diffLock ? 1 : 0}-${ignitionPhase}`;
    if (key === lastKey) return;
    lastKey = key;

    if (isOff) {
      ctx.fillStyle = '#07090a';
      ctx.fillRect(0, 0, 160, 256);
      texture.needsUpdate = true;
      return;
    }

    ctx.fillStyle = '#090e11';
    ctx.fillRect(0, 0, 160, 256);

    // Subtle crisp blue-tinted MID bezel line
    ctx.strokeStyle = 'rgba(130, 190, 225, 0.35)';
    ctx.lineWidth = 4;
    ctx.strokeRect(5, 5, 150, 246);

    // Top status icons row (4H/4L + Diff Lock)
    ctx.font = 'bold 18px monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = lowRange ? '#e88b35' : '#58b87d';
    ctx.fillText(lowRange ? '4L' : '4H', 16, 36);
    ctx.textAlign = 'right';
    ctx.fillStyle = diffLock ? '#e88b35' : '#3a464d';
    ctx.fillText('LOCK', 144, 36);

    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(16, 52);
    ctx.lineTo(144, 52);
    ctx.stroke();

    // Big Gear indicator (exact manual gear: R, N, 1..6)
    ctx.fillStyle = '#8aa1ad';
    ctx.font = '600 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(ignitionPhase === 'cranking' ? 'START' : 'GEAR', 80, 78);
    ctx.fillStyle = gear === 0 ? '#58b87d' : gear === -1 ? '#e85b35' : '#f4f7f5';
    ctx.font = 'bold 56px monospace';
    ctx.fillText(gearText, 80, 128);

    // Digital Speed km/h
    ctx.fillStyle = '#e89038';
    ctx.font = 'bold 52px monospace';
    ctx.fillText(String(spd), 80, 196);
    ctx.fillStyle = '#9db0b8';
    ctx.font = '600 16px sans-serif';
    ctx.fillText('km/h', 80, 224);

    texture.needsUpdate = true;
  };

  update(0, 0, false, false, 'off');
  return {
    texture,
    update,
    dispose: () => texture.dispose(),
  };
}

// 6-speed shift pattern cap texture (1-3-5 / 2-4-6 + R)
function createShiftKnobCapTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(128, 128);
  ctx.fillStyle = '#181a19';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#d8dcd8';
  ctx.lineWidth = 4;
  ctx.beginPath();
  // Horizontal rail
  ctx.moveTo(22, 64); ctx.lineTo(94, 64);
  // 1-2, 3-4, 5-6 verticals
  ctx.moveTo(22, 38); ctx.lineTo(22, 90);
  ctx.moveTo(58, 38); ctx.lineTo(58, 90);
  ctx.moveTo(94, 38); ctx.lineTo(94, 90);
  // R stub
  ctx.moveTo(94, 64); ctx.lineTo(110, 64); ctx.lineTo(110, 38);
  ctx.stroke();

  ctx.fillStyle = '#eef1ed';
  ctx.font = 'bold 17px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('1', 22, 28);
  ctx.fillText('3', 58, 28);
  ctx.fillText('5', 94, 28);
  ctx.fillText('2', 22, 110);
  ctx.fillText('4', 58, 110);
  ctx.fillText('6', 94, 110);
  ctx.fillStyle = '#e88235';
  ctx.fillText('R', 110, 28);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Sculptural rounded slab using ExtrudeGeometry + smooth rounded bevels (replaces boxy BoxGeometry)
function createRoundedSlabGeo(
  w: number,
  h: number,
  d: number,
  cornerR = 0.06,
  bevel = 0.025,
  bevelSegs = 2
): THREE.ExtrudeGeometry {
  const b = Math.min(bevel, Math.min(w, h, d) * 0.28);
  const iw = Math.max(0.01, w - b * 2);
  const ih = Math.max(0.01, h - b * 2);
  const id = Math.max(0.006, d - b * 2);
  const r = Math.min(cornerR, iw * 0.45, ih * 0.45);
  const hw = iw * 0.5;
  const hh = ih * 0.5;
  const s = new THREE.Shape();
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + r);
  s.lineTo(hw, hh - r);
  s.quadraticCurveTo(hw, hh, hw - r, hh);
  s.lineTo(-hw + r, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - r);
  s.lineTo(-hw, -hh + r);
  s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: id,
    bevelEnabled: true,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: bevelSegs,
    curveSegments: 5,
  });
  geo.center();
  return geo;
}

// Smooth round flared wheel arch using ExtrudeGeometry with curved bevels
function createCurvedFenderFlareGeo(outerR: number, innerR: number, depth: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  s.absarc(0, 0, outerR, 0.04, Math.PI - 0.04, false);
  s.absarc(0, 0, innerR, Math.PI - 0.04, 0.04, true);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.024,
    bevelSize: 0.022,
    bevelSegments: 2,
    curveSegments: 14,
  });
  geo.rotateY(Math.PI / 2);
  geo.center();
  return geo;
}

// Gently crowned curved bonnet (hood) side profile extruded laterally across vehicle width
function createSculptedHoodGeo(width: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.56, -0.22);
  s.lineTo(-0.56, 0.25);
  s.quadraticCurveTo(-0.18, 0.30, 0.34, 0.24);
  s.quadraticCurveTo(0.54, 0.21, 0.56, 0.04);
  s.lineTo(0.56, -0.22);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: width - 0.1,
    bevelEnabled: true,
    bevelThickness: 0.055,
    bevelSize: 0.04,
    bevelSegments: 3,
    curveSegments: 8,
  });
  geo.rotateY(Math.PI / 2);
  geo.center();
  return geo;
}

// Curved tubular metal helper using CatmullRomCurve3 + TubeGeometry
function createTubeGeo(
  points: Array<[number, number, number]>,
  radius: number,
  tubularSegs = 20,
  radialSegs = 8
): THREE.TubeGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  return new THREE.TubeGeometry(curve, tubularSegs, radius, radialSegs, false);
}

// LatheGeometry contoured round all-terrain tyre profile (bulging sidewalls + flat-crown tread shoulders)
function createContouredTyreGeo(radius: number, width: number): THREE.LatheGeometry {
  const hw = width * 0.5;
  const innerR = radius * 0.58;
  const shoulderR = radius * 0.96;
  const bulgeX = hw * 1.07;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(innerR, -hw * 0.86),
    new THREE.Vector2(innerR + (radius - innerR) * 0.25, -hw * 0.96),
    new THREE.Vector2(innerR + (radius - innerR) * 0.58, -bulgeX),
    new THREE.Vector2(shoulderR, -hw * 0.93),
    new THREE.Vector2(radius, -hw * 0.72),
    new THREE.Vector2(radius * 1.012, 0),
    new THREE.Vector2(radius, hw * 0.72),
    new THREE.Vector2(shoulderR, hw * 0.93),
    new THREE.Vector2(innerR + (radius - innerR) * 0.58, bulgeX),
    new THREE.Vector2(innerR + (radius - innerR) * 0.25, hw * 0.96),
    new THREE.Vector2(innerR, hw * 0.86),
  ];
  const geo = new THREE.LatheGeometry(pts, 28);
  geo.rotateZ(Math.PI / 2);
  return geo;
}

// LatheGeometry wound steel winch drum with flanged ends
function createWinchDrumGeo(): THREE.LatheGeometry {
  const pts = [
    new THREE.Vector2(0.02, -0.14),
    new THREE.Vector2(0.085, -0.14),
    new THREE.Vector2(0.085, -0.115),
    new THREE.Vector2(0.068, -0.105),
    new THREE.Vector2(0.072, -0.05),
    new THREE.Vector2(0.068, 0.0),
    new THREE.Vector2(0.072, 0.05),
    new THREE.Vector2(0.068, 0.105),
    new THREE.Vector2(0.085, 0.115),
    new THREE.Vector2(0.085, 0.14),
    new THREE.Vector2(0.02, 0.14),
  ];
  const geo = new THREE.LatheGeometry(pts, 14);
  geo.rotateZ(Math.PI / 2);
  return geo;
}

// LatheGeometry flared safari snorkel cyclone intake cap
function createSnorkelCycloneGeo(): THREE.LatheGeometry {
  const pts = [
    new THREE.Vector2(0.044, -0.08),
    new THREE.Vector2(0.052, -0.02),
    new THREE.Vector2(0.088, 0.01),
    new THREE.Vector2(0.095, 0.055),
    new THREE.Vector2(0.082, 0.072),
    new THREE.Vector2(0.012, 0.078),
  ];
  return new THREE.LatheGeometry(pts, 16);
}

// Draw original stylized Munnar twin-peaks mountain logo onto any canvas context
function drawMountainEmblem(ctx: CanvasRenderingContext2D, cx: number, cy: number, scale: number, accent = '#e69f48'): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  // Subtle sunrise disc behind peaks
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(0, -10, 22, Math.PI, Math.PI * 2);
  ctx.fill();

  // Back peak (misty slate)
  ctx.fillStyle = '#d5e2df';
  ctx.beginPath();
  ctx.moveTo(-48, 24);
  ctx.lineTo(-10, -28);
  ctx.lineTo(14, 0);
  ctx.lineTo(30, -18);
  ctx.lineTo(54, 24);
  ctx.closePath();
  ctx.fill();

  // Fore shaded ridge facets
  ctx.fillStyle = '#1f2b27';
  ctx.beginPath();
  ctx.moveTo(-10, -28);
  ctx.lineTo(-2, 24);
  ctx.lineTo(14, 0);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(30, -18);
  ctx.lineTo(24, 24);
  ctx.lineTo(54, 24);
  ctx.closePath();
  ctx.fill();

  // Horizon trail line
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-54, 26);
  ctx.lineTo(54, 26);
  ctx.stroke();

  ctx.restore();
}

// Original metallic crest badge: mountain logo + "OFF ROAD EXPERIENCE"
function createMountainLogoBadgeTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 256);
  ctx.fillStyle = '#151b19';
  ctx.fillRect(0, 0, 512, 256);

  // Outer brushed rim
  ctx.strokeStyle = '#c9a66b';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.roundRect(10, 10, 492, 236, 26);
  ctx.stroke();

  drawMountainEmblem(ctx, 256, 86, 1.55, '#e89d42');

  ctx.fillStyle = '#f4f2ea';
  ctx.font = '800 48px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('OFF ROAD', 256, 168);

  ctx.fillStyle = '#e89d42';
  ctx.font = '700 28px ui-monospace, monospace';
  ctx.fillText('E X P E R I E N C E', 256, 212);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Clean original number plate reading "OFF ROAD EXPERIENCE" (no real brands or reg codes)
function createNumberPlateTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 128);
  ctx.fillStyle = '#ece9df';
  ctx.fillRect(0, 0, 512, 128);

  // Dark border frame + blue left expedition band
  ctx.strokeStyle = '#191e1c';
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, 502, 118);
  ctx.fillStyle = '#1e3c32';
  ctx.fillRect(10, 10, 88, 108);
  drawMountainEmblem(ctx, 54, 62, 0.56, '#e89d42');

  ctx.fillStyle = '#151918';
  ctx.font = '900 44px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('OFF ROAD', 298, 46);
  ctx.fillStyle = '#8b4e1b';
  ctx.font = '800 28px ui-monospace, monospace';
  ctx.fillText('EXPERIENCE', 298, 90);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Subtle expedition door decal stripe with mountain emblem & "OFF ROAD EXPERIENCE"
function createSideExpeditionDecalTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 128);
  ctx.clearRect(0, 0, 512, 128);

  // Tapered amber/cream graphic stripe
  ctx.fillStyle = 'rgba(232, 157, 66, 0.88)';
  ctx.beginPath();
  ctx.moveTo(16, 86);
  ctx.lineTo(496, 86);
  ctx.lineTo(482, 98);
  ctx.lineTo(4, 98);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = 'rgba(242, 238, 224, 0.72)';
  ctx.fillRect(128, 104, 344, 5);

  drawMountainEmblem(ctx, 74, 54, 0.76, '#e89d42');

  ctx.fillStyle = '#f2efe6';
  ctx.font = '800 30px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('OFF ROAD', 136, 46);
  ctx.fillStyle = '#e89d42';
  ctx.font = '700 18px ui-monospace, monospace';
  ctx.fillText('EXPERIENCE · 4X4', 138, 72);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Wheel-zone directional Kerala laterite mud splatter decal (transparent, scales opacity by mudBuildup)
function createBodyMudSplatterTexture(seedOffset = 0): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 192);
  ctx.clearRect(0, 0, 512, 192);

  let s = 4219 + seedOffset * 971;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const colors = ['#6b361f', '#572b17', '#7b4125', '#4b2413', '#844b2c'];

  // Spray concentrated along bottom rocker & fanning backward from front (x~410) & rear (x~95) wheel arches
  const sources = [95, 415];
  for (let i = 0; i < 165; i++) {
    const srcX = sources[rand() < 0.55 ? 1 : 0];
    const spreadX = (rand() - 0.72) * 260;
    const px = Math.max(8, Math.min(504, srcX + spreadX));
    const py = 186 - Math.pow(rand(), 1.65) * 140;
    const rx = 4 + rand() * 18;
    const ry = rx * (0.45 + rand() * 0.55);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-0.35 + (rand() - 0.5) * 0.7);
    ctx.globalAlpha = 0.35 + rand() * 0.55;
    ctx.fillStyle = colors[Math.floor(rand() * colors.length)];
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // Lower thick splash rim along sill
  const grad = ctx.createLinearGradient(0, 128, 0, 192);
  grad.addColorStop(0, 'rgba(92,46,24,0)');
  grad.addColorStop(1, 'rgba(78,39,20,0.88)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 128, 512, 64);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Create an original compact 2-door boxy 4x4 rig
export function createCompact4x4(
  textures: ProceduralTextureLibrary,
  isSoftwareGl: boolean,
  initialPaint: PaintColorId = 'forest'
): VehicleRig {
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

  const paintSpec = PAINT_COLORS.find((p) => p.id === initialPaint) ?? PAINT_COLORS[0];

  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  // --- MATERIALS (Distinct roughness contrast, clearcoat flake body, matte sand hardtop) ---
  const bodyPaint = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: paintSpec.bodyHex,
      metalness: 0.60,
      roughness: 1.0,
      roughnessMap: textures.paintRoughness,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      clearcoatNormalMap: textures.flakeNormal,
      clearcoatNormalScale: new THREE.Vector2(0.22, 0.22),
      envMapIntensity: 0.72,
    })
  );
  const hardTopPaint = trackMat(
    new THREE.MeshStandardMaterial({
      color: paintSpec.roofHex, // matte composite sand-coloured hard top
      map: textures.hardTopAlbedo,
      normalMap: textures.hardTopNormal,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: textures.hardTopRoughness,
      metalness: 0.0,
      roughness: 1.0,
      envMapIntensity: 0.0,
    })
  );
  const matteCladding = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x323635,
      map: textures.plasticGrainAlbedo,
      normalMap: textures.plasticGrainNormal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: textures.plasticGrainRoughness,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.0,
    })
  );
  const darkMetal = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x262b29, roughness: 0.44, metalness: 0.78, envMapIntensity: 0.45 })
  );
  const brushedTex = createBrushedMetalTextureSet(isSoftwareGl ? 1 : 4);
  disposables.push(brushedTex);

  const brushedTrim = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc8ceca,
      map: brushedTex.albedo,
      normalMap: brushedTex.normal,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: brushedTex.roughness,
      roughness: 1.0,
      metalness: 0.92,
      envMapIntensity: 1.25,
    })
  );
  const bronzeWheelMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x9b7440, roughness: 0.34, metalness: 0.82, envMapIntensity: 0.50 })
  );
  const orangeStitchMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xc9692a, roughness: 0.88, metalness: 0.0, envMapIntensity: 0.0 })
  );
  const stitchBandMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.stitchAlbedo,
      roughness: 0.84,
      metalness: 0.0,
      envMapIntensity: 0.0,
    })
  );
  const orangeAccentMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd46b27, roughness: 0.48, metalness: 0.05, envMapIntensity: 0.15 })
  );
  const seatLeather = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x222425,
      map: textures.leatherAlbedo,
      normalMap: textures.leatherNormal,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughnessMap: textures.leatherRoughness,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.08,
    })
  );
  const dashMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x242627,
      map: textures.leatherAlbedo,
      normalMap: textures.leatherNormal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: textures.leatherRoughness,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.06,
    })
  );
  const doorCardMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x252828,
      map: textures.leatherAlbedo,
      normalMap: textures.leatherNormal,
      normalScale: new THREE.Vector2(0.5, 0.5),
      roughnessMap: textures.leatherRoughness,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.06,
    })
  );
  // Subtle warm-amber interior ambient light strips (strictly below bloom threshold 1.85)
  const ambientLightStripMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe6a14c,
      emissive: 0xe39234,
      emissiveIntensity: 0.72,
      roughness: 0.35,
      metalness: 0.0,
    })
  );
  const glassMaterial = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xc8e0dd,
      transparent: true,
      opacity: isSoftwareGl ? 0.22 : 0.18,
      roughness: 0.04,
      metalness: 0.12,
      ior: 1.5,
      depthWrite: false,
      clearcoat: 1.0,
      envMapIntensity: 1.35,
    })
  );
  // Dynamic persistent CanvasTexture mud mask controller (zero auto-fade; dries lighter & washes off in rain/streams!)
  const mudMask = createMudMaskController(isSoftwareGl);
  const sideGlassDirtMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: mudMask.sideGlassTex,
      transparent: true,
      opacity: 0.94,
      roughness: 0.84,
      metalness: 0.0,
      depthWrite: false,
      side: THREE.DoubleSide,
      envMapIntensity: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -3,
    })
  );
  const mirrorMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xaec4cf,
      metalness: 0.95,
      roughness: 0.06,
      envMapIntensity: 1.45,
    })
  );
  const liveMirrorRearMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xdce6ea }));
  const liveMirrorLeftMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xdce6ea }));
  const liveMirrorRightMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xdce6ea }));
  const headlightBulbs = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xfff0cc,
      emissiveIntensity: 3.8,
      roughness: 0.1,
    })
  );
  const taillightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x8f1812,
      emissive: 0xff2b1c,
      emissiveIntensity: 0.15,
      roughness: 0.18,
    })
  );
  const brakeLampMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xb81a14,
      emissive: 0xff1e12,
      emissiveIntensity: 0.08,
      roughness: 0.14,
    })
  );
  const reverseLampMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe6e8e8,
      emissive: 0xf4fbff,
      emissiveIntensity: 0.0,
      roughness: 0.15,
    })
  );
  const indLeftMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc27020,
      emissive: 0xff9b1e,
      emissiveIntensity: 0.08,
      roughness: 0.35,
      metalness: 0.0,
      envMapIntensity: 0.0,
    })
  );
  const indRightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc27020,
      emissive: 0xff9b1e,
      emissiveIntensity: 0.08,
      roughness: 0.35,
      metalness: 0.0,
      envMapIntensity: 0.0,
    })
  );
  const mountainLogoTex = trackTex(createMountainLogoBadgeTexture());
  const numberPlateTex = trackTex(createNumberPlateTexture());
  const sideDecalTex = trackTex(createSideExpeditionDecalTexture());
  const mudSideTexL = trackTex(createBodyMudSplatterTexture(1));
  const mudSideTexR = trackTex(createBodyMudSplatterTexture(2));
  const badgeMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: mountainLogoTex,
      roughness: 0.38,
      metalness: 0.12,
      emissive: 0xffffff,
      emissiveMap: mountainLogoTex,
      emissiveIntensity: 0.16,
      envMapIntensity: 0.25,
    })
  );
  const plateMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: numberPlateTex,
      roughness: 0.45,
      metalness: 0.1,
      envMapIntensity: 0.15,
    })
  );
  const sideDecalMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: sideDecalTex,
      transparent: true,
      roughness: 0.44,
      metalness: 0.08,
      emissive: 0xffffff,
      emissiveMap: sideDecalTex,
      emissiveIntensity: 0.14,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    })
  );
  const bodyMudMatL = trackMat(
    new THREE.MeshStandardMaterial({
      map: mudMask.sideLeftTex,
      transparent: true,
      opacity: 0.96,
      roughness: 0.65,
      metalness: 0.0,
      depthWrite: false,
      envMapIntensity: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -3,
    })
  );
  const bodyMudMatR = trackMat(
    new THREE.MeshStandardMaterial({
      map: mudMask.sideRightTex,
      transparent: true,
      opacity: 0.96,
      roughness: 0.65,
      metalness: 0.0,
      depthWrite: false,
      envMapIntensity: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -3,
    })
  );
  const hoodMudMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: mudMask.hoodTex,
      transparent: true,
      opacity: 0.94,
      roughness: 0.78,
      metalness: 0.0,
      depthWrite: false,
      envMapIntensity: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -3,
    })
  );
  const tyreMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.tyreAlbedo,
      normalMap: textures.tyreNormal,
      normalScale: new THREE.Vector2(1.2, 1.2),
      roughnessMap: textures.tyreRoughness,
      roughness: 1.0, // roughnessMap centered firmly at 0.90 matte rubber
      metalness: 0.0,
      envMapIntensity: 0.0,
    })
  );
  const meshGrilleTex = trackTex(createHorizontalMeshGrilleTexture());
  const grilleMeshMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: meshGrilleTex,
      roughness: 0.65,
      metalness: 0.35,
      envMapIntensity: 0.25,
    })
  );
  const wheelFaceTex = trackTex(createBronze8HoleFaceTexture());
  const wheelFaceMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: wheelFaceTex,
      roughness: 0.34,
      metalness: 0.72,
      envMapIntensity: 0.50,
    })
  );

  // Soft radial contact shadow decal beneath chassis
  const contactShadow = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(3.0, 4.9)),
    trackMat(
      new THREE.MeshBasicMaterial({
        map: textures.contactShadow,
        transparent: true,
        opacity: 0.56,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
      })
    )
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.045;
  contactShadow.renderOrder = 1;
  root.add(contactShadow);

  // --- EXTERIOR: ORIGINAL SCULPTED CURVED 4X4 "OFF ROAD EXPERIENCE" (NO boxy slabs, NO real brands!) ---
  const chassisFrame = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.48, 0.19, 3.84, 0.08, 0.03, 1)), matteCladding);
  chassisFrame.position.set(0, 0.12, -0.02);
  chassisFrame.castShadow = true;
  body.add(chassisFrame);

  const floorPan = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.80, 0.11, 3.52, 0.08, 0.02, 1)), matteCladding);
  floorPan.position.set(0, 0.24, -0.08);
  body.add(floorPan);

  const bodyMudOverlays: THREE.Mesh[] = [];
  const decalOverlays: THREE.Mesh[] = [];

  const flareArchGeo = trackGeo(createCurvedFenderFlareGeo(0.57, 0.43, 0.22));
  const rearQGeo = trackGeo(createRoundedSlabGeo(0.14, 0.72, 1.24, 0.11, 0.032, 2));
  const frontCowlGeo = trackGeo(createRoundedSlabGeo(0.14, 0.72, 0.38, 0.1, 0.03, 2));
  const aPillarGeo = trackGeo(createRoundedSlabGeo(0.095, 0.78, 0.1, 0.035, 0.02, 2));
  const bPillarGeo = trackGeo(createRoundedSlabGeo(0.098, 0.72, 0.115, 0.035, 0.02, 2));
  const cPillarGeo = trackGeo(createRoundedSlabGeo(0.115, 0.72, 0.24, 0.055, 0.026, 2));
  const topRailGeo = trackGeo(createRoundedSlabGeo(0.1, 0.11, 1.42, 0.04, 0.024, 2));

  for (const side of [-1, 1]) {
    // Tubular rock-slider side steps (TubeGeometry sweeping cleanly into frame)
    const sliderGeo = trackGeo(
      createTubeGeo(
        [
          [side * 0.84, 0.16, -0.66],
          [side * 1.06, 0.14, -0.58],
          [side * 1.08, 0.14, 0.10],
          [side * 1.06, 0.14, 0.76],
          [side * 0.84, 0.16, 0.84],
        ],
        0.042,
        18,
        8
      )
    );
    const slider = new THREE.Mesh(sliderGeo, darkMetal);
    slider.castShadow = true;
    body.add(slider);

    const stepPad = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.18, 0.038, 1.32, 0.04, 0.012, 1)), matteCladding);
    stepPad.position.set(side * 1.02, 0.168, 0.11);
    body.add(stepPad);

    const rocker = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.13, 0.17, 1.48, 0.05, 0.024, 1)), matteCladding);
    rocker.position.set(side * 0.89, 0.29, 0.12);
    body.add(rocker);

    // Sculpted curved rear quarter panel & front wing
    const rearQuarter = new THREE.Mesh(rearQGeo, bodyPaint);
    rearQuarter.position.set(side * 0.895, 0.66, -1.16);
    rearQuarter.castShadow = true;
    rearQuarter.receiveShadow = true;
    body.add(rearQuarter);

    const frontCowl = new THREE.Mesh(frontCowlGeo, bodyPaint);
    frontCowl.position.set(side * 0.895, 0.66, 0.76);
    frontCowl.castShadow = true;
    body.add(frontCowl);

    // Rounded A, B, C pillars (sand hardtop greenhouse)
    const aPillar = new THREE.Mesh(aPillarGeo, bodyPaint);
    aPillar.position.set(side * 0.855, 1.32, 0.74);
    aPillar.rotation.x = -0.14;
    aPillar.castShadow = true;
    body.add(aPillar);

    const bPillar = new THREE.Mesh(bPillarGeo, hardTopPaint);
    bPillar.position.set(side * 0.865, 1.36, -0.44);
    bPillar.castShadow = true;
    body.add(bPillar);

    const cPillar = new THREE.Mesh(cPillarGeo, hardTopPaint);
    cPillar.position.set(side * 0.865, 1.36, -1.66);
    cPillar.castShadow = true;
    body.add(cPillar);

    const topRail = new THREE.Mesh(topRailGeo, hardTopPaint);
    topRail.position.set(side * 0.865, 1.67, -1.06);
    body.add(topRail);

    const rearQuarterGlass = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.06, 0.54)), glassMaterial);
    rearQuarterGlass.position.set(side * 0.885, 1.36, -1.06);
    rearQuarterGlass.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    rearQuarterGlass.renderOrder = 2;
    body.add(rearQuarterGlass);

    // Smooth round flared wheel-arch fenders hugging front & rear treaded tyres
    for (const wz of [WHEELBASE * 0.5, -WHEELBASE * 0.5]) {
      const flare = new THREE.Mesh(flareArchGeo, matteCladding);
      flare.position.set(side * 0.96, 0.34, wz);
      flare.castShadow = true;
      flare.receiveShadow = true;
      body.add(flare);
    }

    // Rounded lower rear mud flaps
    const flap = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.32, 0.34, 0.032, 0.04, 0.008, 1)), matteCladding);
    flap.position.set(side * 0.86, 0.04, -WHEELBASE * 0.5 - 0.52);
    body.add(flap);

    // Curved bonnet latches
    const latch = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.042, 0.11, 0.055, 0.015, 0.008, 1)), darkMetal);
    latch.position.set(side * 0.87, 0.88, 1.68);
    body.add(latch);

    // Directional wheel-zone mud splatter decal strip along lower body flanks & rear quarter
    const mudFlank = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(3.15, 0.62)),
      side > 0 ? bodyMudMatL : bodyMudMatR
    );
    mudFlank.position.set(side * 0.969, 0.56, -0.05);
    mudFlank.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    mudFlank.renderOrder = 2;
    body.add(mudFlank);
    bodyMudOverlays.push(mudFlank);
  }

  // --- SCULPTED CURVED BONNET (HOOD) + POWER DOME + ROUNDED FRONT FASCIA ---
  const hoodBase = new THREE.Mesh(trackGeo(createSculptedHoodGeo(1.82)), bodyPaint);
  hoodBase.position.set(0, 0.68, 1.36);
  hoodBase.castShadow = true;
  hoodBase.receiveShadow = true;
  body.add(hoodBase);

  // Rounded sculpted power dome & cooling louver vent
  const powerDome = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.86, 0.09, 0.86, 0.16, 0.034, 3)), bodyPaint);
  powerDome.position.set(0, 0.975, 1.30);
  powerDome.castShadow = true;
  body.add(powerDome);
  const hoodVent = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.66, 0.036, 0.09, 0.02, 0.008, 1)), matteCladding);
  hoodVent.position.set(0, 1.008, 1.64);
  body.add(hoodVent);

  // Upward-facing bonnet mud mask overlay (washes off faster in heavy rain than vertical side flanks!)
  const hoodMudOverlay = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.66, 0.88)), hoodMudMat);
  hoodMudOverlay.rotation.x = -Math.PI / 2;
  hoodMudOverlay.position.set(0, 1.028, 1.28);
  hoodMudOverlay.renderOrder = 2;
  hoodMudOverlay.visible = false;
  body.add(hoodMudOverlay);
  bodyMudOverlays.push(hoodMudOverlay);

  // Rounded curved front fascia + horizontal mesh grille
  const fascia = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.86, 0.58, 0.18, 0.14, 0.035, 3)), bodyPaint);
  fascia.position.set(0, 0.66, 1.87);
  fascia.castShadow = true;
  body.add(fascia);

  const grilleRecess = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.06, 0.34, 0.06, 0.08, 0.015, 2)), grilleMeshMat);
  grilleRecess.position.set(0, 0.67, 1.945);
  body.add(grilleRecess);

  const grilleSurroundTop = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.12, 0.034, 0.075, 0.015, 0.01, 1)), matteCladding);
  grilleSurroundTop.position.set(0, 0.845, 1.96);
  const grilleSurroundBot = grilleSurroundTop.clone();
  grilleSurroundBot.position.set(0, 0.495, 1.96);
  body.add(grilleSurroundTop, grilleSurroundBot);

  for (let i = 0; i < 4; i++) {
    const slat = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.0, 0.022, 0.035, 0.01, 0.006, 1)), darkMetal);
    slat.position.set(0, 0.56 + i * 0.074, 1.972);
    body.add(slat);
  }

  // Original Front Grille Mountain Crest Badge ("OFF ROAD EXPERIENCE") seated cleanly proud of slats
  const frontBadgeFrame = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.32, 0.165, 0.028, 0.025, 0.008, 1)), brushedTrim);
  frontBadgeFrame.position.set(0, 0.675, 1.995);
  body.add(frontBadgeFrame);
  const frontBadgeFace = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.295, 0.145)), badgeMat);
  frontBadgeFace.position.set(0, 0.675, 2.012);
  body.add(frontBadgeFace);
  decalOverlays.push(frontBadgeFace);

  // Round Sculpted Projector LED Headlights + Independent Left/Right Indicators + Rear Tail/Brake/Reverse/Indicator Clusters
  const lampBezelGeo = trackGeo(new THREE.TorusGeometry(0.105, 0.024, 10, 22));
  const lampLensGeo = trackGeo(new THREE.SphereGeometry(0.095, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5));
  for (const side of [-1, 1]) {
    // Front round LED headlight inside sculpted bezel pod
    const pod = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.126, 0.132, 0.08, 20)), darkMetal);
    pod.rotation.x = Math.PI / 2;
    pod.position.set(side * 0.72, 0.695, 1.94);
    body.add(pod);
    const bezel = new THREE.Mesh(lampBezelGeo, brushedTrim);
    bezel.position.set(side * 0.72, 0.695, 1.972);
    body.add(bezel);
    const bulb = new THREE.Mesh(lampLensGeo, headlightBulbs);
    bulb.rotation.x = Math.PI / 2;
    bulb.scale.set(1, 0.35, 1);
    bulb.position.set(side * 0.72, 0.695, 1.968);
    body.add(bulb);

    // Front independent amber turn indicator pod (side > 0 = vehicle left)
    const indMat = side > 0 ? indLeftMat : indRightMat;
    const turn = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.22, 0.048, 0.042, 0.018, 0.008, 1)), indMat);
    turn.position.set(side * 0.72, 0.545, 1.972);
    body.add(turn);

    // Rear rounded lamp housing holding separate TAIL, BRAKE, INDICATOR & REVERSE sections
    const tailHousing = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.16, 0.38, 0.085, 0.04, 0.018, 2)), matteCladding);
    tailHousing.position.set(side * 0.78, 0.72, -1.805);
    body.add(tailHousing);

    const tailLed = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.11, 0.085, 0.032, 0.015, 0.006, 1)), taillightMat);
    tailLed.position.set(side * 0.78, 0.825, -1.845);
    body.add(tailLed);

    const brakeLed = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.11, 0.085, 0.032, 0.015, 0.006, 1)), brakeLampMat);
    brakeLed.position.set(side * 0.78, 0.725, -1.845);
    body.add(brakeLed);

    const rearInd = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.052, 0.072, 0.032, 0.014, 0.006, 1)), indMat);
    rearInd.position.set(side * 0.81, 0.615, -1.845);
    body.add(rearInd);

    const revLed = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.052, 0.072, 0.032, 0.014, 0.006, 1)), reverseLampMat);
    revLed.position.set(side * 0.75, 0.615, -1.845);
    body.add(revLed);
  }

  // Sculpted High-Clearance Steel Winch Bumper + Tubular Bull-Bar Stinger + Wound LatheGeometry Winch Drum + Front Plate
  const frontBumper = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.94, 0.25, 0.3, 0.08, 0.032, 2)), matteCladding);
  frontBumper.position.set(0, 0.3, 2.01);
  frontBumper.castShadow = true;
  body.add(frontBumper);

  const bullBarGeo = trackGeo(
    createTubeGeo(
      [
        [-0.62, 0.39, 2.05],
        [-0.58, 0.72, 2.16],
        [-0.38, 0.85, 2.21],
        [0.0, 0.87, 2.22],
        [0.38, 0.85, 2.21],
        [0.58, 0.72, 2.16],
        [0.62, 0.39, 2.05],
      ],
      0.028,
      24,
      8
    )
  );
  const bullBar = new THREE.Mesh(bullBarGeo, darkMetal);
  bullBar.castShadow = true;
  body.add(bullBar);

  const winchDrum = new THREE.Mesh(trackGeo(createWinchDrumGeo()), brushedTrim);
  winchDrum.position.set(0, 0.415, 2.075);
  body.add(winchDrum);
  const winchFairlead = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.28, 0.072, 0.042, 0.02, 0.008, 1)), brushedTrim);
  winchFairlead.position.set(0, 0.365, 2.158);
  body.add(winchFairlead);

  const skidPlate = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.88, 0.06, 0.44, 0.05, 0.015, 1)), brushedTrim);
  skidPlate.position.set(0, 0.14, 1.92);
  skidPlate.rotation.x = -0.35;
  body.add(skidPlate);

  // Front "OFF ROAD EXPERIENCE" Number Plate mounted cleanly below winch fairlead
  const plateBack = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.49, 0.132, 0.02, 0.015, 0.005, 1)), darkMetal);
  plateBack.position.set(0, 0.228, 2.162);
  body.add(plateBack);
  const frontPlate = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.46, 0.115)), plateMat);
  frontPlate.position.set(0, 0.228, 2.176);
  body.add(frontPlate);
  decalOverlays.push(frontPlate);

  const fogLensMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffd268,
      emissive: 0xffbb3a,
      emissiveIntensity: 0.08,
      roughness: 0.16,
      metalness: 0.1,
    })
  );
  for (const side of [-1, 1]) {
    // Tubular recovery tow shackle loop
    const shackle = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.036, 0.013, 8, 12)), orangeStitchMat);
    shackle.position.set(side * 0.54, 0.25, 2.18);
    shackle.rotation.y = Math.PI / 2;
    body.add(shackle);

    const fogHousing = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.06, 0.064, 0.06, 16)), matteCladding);
    fogHousing.rotation.x = Math.PI / 2;
    fogHousing.position.set(side * 0.78, 0.28, 2.14);
    body.add(fogHousing);
    const fogLens = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(0.048, 16)), fogLensMat);
    fogLens.position.set(side * 0.78, 0.28, 2.173);
    body.add(fogLens);
  }

  // Sculpted Rear Tailgate + Rounded Rear Bumper + Rear Plate + Tailgate Mountain Emblem + Spare Wheel
  const tailgate = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.78, 0.72, 0.12, 0.09, 0.03, 2)), bodyPaint);
  tailgate.position.set(0, 0.66, -1.78);
  tailgate.castShadow = true;
  body.add(tailgate);

  const rearBumper = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.94, 0.24, 0.26, 0.08, 0.032, 2)), matteCladding);
  rearBumper.position.set(0, 0.28, -1.89);
  rearBumper.castShadow = true;
  body.add(rearBumper);

  const rearPlate = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.44, 0.11)), plateMat);
  rearPlate.position.set(0, 0.29, -2.025);
  rearPlate.rotation.y = Math.PI;
  body.add(rearPlate);
  decalOverlays.push(rearPlate);

  const rearBadge = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.28, 0.14)), badgeMat);
  rearBadge.position.set(-0.52, 0.85, -1.844);
  rearBadge.rotation.y = Math.PI;
  body.add(rearBadge);
  decalOverlays.push(rearBadge);

  const rearGlass = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.56, 0.56)), glassMaterial);
  rearGlass.position.set(0, 1.36, -1.78);
  rearGlass.rotation.y = Math.PI;
  rearGlass.renderOrder = 2;
  body.add(rearGlass);

  const spareMount = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.28, 0.24, 0.18, 0.06, 0.02, 1)), matteCladding);
  spareMount.position.set(0, 0.86, -1.86);
  body.add(spareMount);

  const spareWheel = createBronze8HoleWheel(trackGeo, tyreMat, bronzeWheelMat, wheelFaceMat, matteCladding, 0.42, 0.26);
  spareWheel.rotation.set(0, Math.PI / 2, 0);
  spareWheel.position.set(0, 0.9, -2.02);
  body.add(spareWheel);

  // Curved Safari Snorkel (TubeGeometry hugging wing + A-pillar + LatheGeometry cyclone intake cone)
  const snorkelTube = new THREE.Mesh(
    trackGeo(
      createTubeGeo(
        [
          [0.92, 0.86, 1.24],
          [0.96, 0.92, 0.98],
          [0.97, 0.98, 0.78],
          [0.955, 1.34, 0.73],
          [0.945, 1.72, 0.67],
        ],
        0.046,
        22,
        10
      )
    ),
    matteCladding
  );
  snorkelTube.castShadow = true;
  body.add(snorkelTube);
  const snorkelHead = new THREE.Mesh(trackGeo(createSnorkelCycloneGeo()), matteCladding);
  snorkelHead.position.set(0.945, 1.79, 0.67);
  body.add(snorkelHead);

  // Sculpted Sand-Coloured Hard Top Roof + Tubular Expedition Roof Rack + Rounded Cargo Case
  const roof = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.86, 0.13, 2.56, 0.14, 0.04, 3)), hardTopPaint);
  roof.position.set(0, 1.72, -0.52);
  roof.castShadow = true;
  roof.receiveShadow = true;
  body.add(roof);

  const roofHeader = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.84, 0.1, 0.16, 0.08, 0.025, 2)), bodyPaint);
  roofHeader.position.set(0, 1.7, 0.7);
  body.add(roofHeader);

  // Tubular Roof Rack Perimeter Loop & Arched Crossbars
  const rackLoop = new THREE.Mesh(
    trackGeo(
      createTubeGeo(
        [
          [-0.76, 1.85, -1.62],
          [-0.78, 1.85, 0.48],
          [0.0, 1.86, 0.56],
          [0.78, 1.85, 0.48],
          [0.76, 1.85, -1.62],
          [0.0, 1.85, -1.68],
          [-0.76, 1.85, -1.62],
        ],
        0.026,
        32,
        8
      )
    ),
    darkMetal
  );
  body.add(rackLoop);
  for (let i = 0; i < 4; i++) {
    const zBar = -1.42 + i * 0.58;
    const bar = new THREE.Mesh(
      trackGeo(createTubeGeo([[-0.76, 1.835, zBar], [0, 1.85, zBar], [0.76, 1.835, zBar]], 0.02, 8, 6)),
      darkMetal
    );
    body.add(bar);
  }
  const cargoBox = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.76, 0.2, 0.56, 0.08, 0.028, 2)), darkMetal);
  cargoBox.position.set(-0.26, 1.93, -1.06);
  cargoBox.castShadow = true;
  body.add(cargoBox);
  const orangeBoards = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.32, 0.058, 0.98, 0.05, 0.015, 1)), orangeStitchMat);
  orangeBoards.position.set(0.46, 1.875, -0.82);
  body.add(orangeBoards);

  // Rear Exhaust Tip
  const exhaustPipe = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.042, 0.042, 0.42, 12)), brushedTrim);
  exhaustPipe.rotation.x = Math.PI / 2;
  exhaustPipe.position.set(-0.54, 0.15, -1.88);
  body.add(exhaustPipe);
  const exhaustTip = new THREE.Object3D();
  exhaustTip.position.set(-0.54, 0.15, -2.1);
  body.add(exhaustTip);

  // Flat Upright Windshield + Animated Raindrops Overlay (physically cleared by wipers!) + Animated Wipers
  const windshield = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.62, 0.68)), glassMaterial);
  windshield.position.set(0, 1.32, 0.76);
  windshield.rotation.x = -0.14;
  windshield.renderOrder = 3;
  body.add(windshield);

  const windscreenRain = createWindscreenRainController(isSoftwareGl);
  const rainGlassMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: windscreenRain.texture,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  const rainGlass = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.6, 0.66)), rainGlassMat);
  rainGlass.position.set(0, 1.321, 0.768);
  rainGlass.rotation.x = -0.14;
  rainGlass.renderOrder = 4;
  rainGlass.visible = false;
  body.add(rainGlass);

  // Realistic articulated wiper assembly (pivot cap nut, tapered curved arm, yoke bridge, slim rubber squeegee blade)
  const buildRealisticWiper = (): THREE.Group => {
    const g = new THREE.Group();
    const cap = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.024, 0.028, 0.026, 12)), matteCladding);
    cap.rotation.x = Math.PI / 2;
    cap.position.set(0, 0, 0.015);
    const armCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.006, 0.022),
      new THREE.Vector3(-0.14, 0.018, 0.032),
      new THREE.Vector3(-0.29, 0.022, 0.026),
    ]);
    const armMesh = new THREE.Mesh(trackGeo(new THREE.TubeGeometry(armCurve, 10, 0.009, 6, false)), darkMetal);
    const yoke = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.18, 0.014, 0.016, 0.004, 0.003, 1)), matteCladding);
    yoke.position.set(-0.31, 0.026, 0.023);
    const rubberMat = matteCladding;
    const bladeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.54, 0.02, 0.014),
      new THREE.Vector3(-0.31, 0.022, 0.012),
      new THREE.Vector3(-0.08, 0.02, 0.014),
    ]);
    const bladeRubber = new THREE.Mesh(trackGeo(new THREE.TubeGeometry(bladeCurve, 12, 0.007, 6, false)), rubberMat);
    const bladeSpine = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.46, 0.012, 0.014)), darkMetal);
    bladeSpine.position.set(-0.31, 0.022, 0.018);
    g.add(cap, armMesh, yoke, bladeRubber, bladeSpine);
    return g;
  };

  const wiperLeft = buildRealisticWiper();
  wiperLeft.position.set(0.46, 1.0, 0.84);
  wiperLeft.rotation.x = -0.14;
  body.add(wiperLeft);

  const wiperRight = buildRealisticWiper();
  wiperRight.position.set(-0.18, 1.0, 0.84);
  wiperRight.rotation.x = -0.14;
  body.add(wiperRight);

  // --- TWO ANIMATED HINGING SCULPTED DOORS (curved outer skins, mountain logo decals, mud splatter, indicator repeaters, live wing mirrors!) ---
  const doorSkinGeo = trackGeo(createRoundedSlabGeo(0.085, 0.72, 1.04, 0.08, 0.024, 2));
  const doorHandleExtGeo = trackGeo(createRoundedSlabGeo(0.048, 0.046, 0.16, 0.02, 0.01, 1));
  const doorMudMat = bodyMudMatL;
  const createDoor = (side: number): { pivot: THREE.Group; mirrorGlass: THREE.Mesh; intHandle: THREE.Mesh } => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.89, 0.66, 0.58);

    // Curved beveled outer painted door skin
    const outerSkin = new THREE.Mesh(doorSkinGeo, bodyPaint);
    outerSkin.position.set(side * 0.01, 0, -0.52);
    outerSkin.castShadow = true;
    outerSkin.receiveShadow = true;
    pivot.add(outerSkin);

    // Subtle "OFF ROAD EXPERIENCE" mountain logo decal stripe on outer door
    const doorDecal = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.86, 0.215)), sideDecalMat);
    doorDecal.position.set(side * 0.056, 0.12, -0.52);
    doorDecal.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    doorDecal.renderOrder = 2;
    pivot.add(doorDecal);

    // Lower door wheel-spray mud decal (moves cleanly with swinging door & uses dynamic side mask!)
    const doorMud = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.0, 0.42)), side > 0 ? bodyMudMatL : bodyMudMatR);
    doorMud.position.set(side * 0.057, -0.14, -0.52);
    doorMud.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    doorMud.renderOrder = 2;
    pivot.add(doorMud);
    bodyMudOverlays.push(doorMud);

    // Curved exterior door handle
    const extHandle = new THREE.Mesh(doorHandleExtGeo, darkMetal);
    extHandle.position.set(side * 0.058, 0.2, -0.84);
    pivot.add(extHandle);

    // Rounded door upper window frame + glass
    const winPostRear = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.065, 0.7, 0.08, 0.025, 0.014, 1)), matteCladding);
    winPostRear.position.set(side * -0.01, 0.69, -0.99);
    const winTop = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.065, 0.075, 1.0, 0.025, 0.014, 1)), matteCladding);
    winTop.position.set(side * -0.01, 1.01, -0.5);
    const doorGlass = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.9, 0.58)), glassMaterial);
    doorGlass.position.set(side * -0.01, 0.68, -0.52);
    doorGlass.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    doorGlass.renderOrder = 3;
    const doorGlassDirt = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.9, 0.58)), sideGlassDirtMat);
    doorGlassDirt.position.set(side * 0.004, 0.68, -0.52);
    doorGlassDirt.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    doorGlassDirt.renderOrder = 4;
    pivot.add(winPostRear, winTop, doorGlass, doorGlassDirt);

    // Detailed INNER DOOR PANEL (faces cabin interior!)
    const card = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.06, 0.66, 0.98, 0.05, 0.015, 1)), doorCardMat);
    card.position.set(-side * 0.032, 0, -0.52);
    pivot.add(card);

    // Molded rounded armrest pad + orange contrast stitch stripe
    const armrest = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.095, 0.078, 0.62, 0.03, 0.016, 1)), seatLeather);
    armrest.position.set(-side * 0.075, 0.08, -0.56);
    pivot.add(armrest);
    const armStitch = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.02, 0.012, 0.58)), orangeStitchMat);
    armStitch.position.set(-side * 0.118, 0.12, -0.56);
    pivot.add(armStitch);

    // Interior brushed door pull handle
    const intHandle = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.032, 0.046, 0.14, 0.016, 0.008, 1)), brushedTrim);
    intHandle.position.set(-side * 0.07, 0.21, -0.78);
    pivot.add(intHandle);

    // Round lower door speaker grille
    const spkRing = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.115, 0.115, 0.03, 20)), brushedTrim);
    spkRing.rotation.z = Math.PI / 2;
    spkRing.position.set(-side * 0.06, -0.15, -0.26);
    const spkCore = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.098, 0.098, 0.036, 18)), matteCladding);
    spkCore.rotation.z = Math.PI / 2;
    spkCore.position.set(-side * 0.06, -0.15, -0.26);
    pivot.add(spkRing, spkCore);

    // Sculpted Wing Mirror with amber indicator repeater strip
    const mArm = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.22, 0.042, 0.055, 0.02, 0.01, 1)), matteCladding);
    mArm.position.set(side * 0.14, 0.39, -0.16);
    const mShell = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.155, 0.215, 0.088, 0.045, 0.02, 2)), matteCladding);
    mShell.position.set(side * 0.26, 0.41, -0.16);
    mShell.castShadow = true;
    const indMat = side > 0 ? indLeftMat : indRightMat;
    const mRepeater = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.095, 0.018, 0.02, 0.006, 0.004, 1)), indMat);
    mRepeater.position.set(side * 0.28, 0.41, -0.116);
    const mGlassGeo = trackGeo(flipPlaneGeometryU(new THREE.PlaneGeometry(0.128, 0.184)));
    const mGlass = new THREE.Mesh(mGlassGeo, side > 0 ? liveMirrorLeftMat : liveMirrorRightMat);
    mGlass.position.set(side * 0.26, 0.41, -0.207);
    mGlass.rotation.y = Math.PI;
    pivot.add(mArm, mShell, mRepeater, mGlass);

    mergeStaticChildMeshes(pivot, new Set([doorGlass, doorGlassDirt, mGlass, intHandle, doorDecal, doorMud, mRepeater]), trackGeo);

    return { pivot, mirrorGlass: mGlass, intHandle };
  };
  const doorLeft = createDoor(1);
  const doorRight = createDoor(-1);
  const doorLeftPivot = doorLeft.pivot;
  const doorRightPivot = doorRight.pivot;
  body.add(doorLeftPivot, doorRightPivot);

  // --- RIGHT-HAND-DRIVE DETAILED COCKPIT INTERIOR (driver at x = -0.44) ---
  // Sculpted stitched-leather dashboard cowl + brushed metal lower trim + subtle ambient strip
  const dashboard = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.66, 0.36, 0.42, 0.06, 0.026, 2)), dashMat);
  dashboard.position.set(0, 0.85, 0.56);
  body.add(dashboard);

  const dashStitchLine = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.62, 0.007, 0.012)), stitchBandMat);
  dashStitchLine.position.set(0, 1.031, 0.351);
  body.add(dashStitchLine);

  const dashMetalTrim = new THREE.Mesh(trackGeo(createRoundedSlabGeo(1.62, 0.024, 0.018, 0.008, 0.005, 1)), brushedTrim);
  dashMetalTrim.position.set(0, 0.865, 0.348);
  body.add(dashMetalTrim);

  const dashAmbientStrip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.56, 0.008, 0.01)), ambientLightStripMat);
  dashAmbientStrip.position.set(0, 0.848, 0.347);
  body.add(dashAmbientStrip);

  // Warm overhead cabin dome light is the SOLE interior light (never driven by exterior headlights!)
  const cabinAmbientLight = new THREE.PointLight(0xffdfb0, 0, 2.5, 2.0);
  cabinAmbientLight.position.set(0, 1.56, 0.16);
  body.add(cabinAmbientLight);

  // Passenger flat grab handle (+X side centered cleanly below & between the two round vents)
  const grabBar = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.017, 0.017, 0.31, 10)), brushedTrim);
  grabBar.rotation.z = Math.PI / 2;
  grabBar.position.set(0.475, 0.80, 0.295);
  body.add(grabBar);
  for (const dx of [-0.145, 0.145]) {
    const gPost = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.032, 0.032, 0.06)), matteCladding);
    gPost.position.set(0.475 + dx, 0.80, 0.325);
    body.add(gPost);
  }

  // Round Air Vents (4 total: flanking touchscreen + outer edges!)
  const makeVent = (x: number, y: number, z: number) => {
    const ring = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.048, 0.008, 10, 22)), brushedTrim);
    ring.position.set(x, y, z);
    const hole = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(0.044, 18)), matteCladding);
    hole.position.set(x, y, z + 0.001);
    hole.rotation.y = Math.PI;
    const louver = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.072, 0.008, 0.008)), brushedTrim);
    louver.position.set(x, y, z - 0.002);
    body.add(ring, hole, louver);
  };
  makeVent(0.71, 0.93, 0.348);  // Outer left
  makeVent(0.24, 0.93, 0.348);  // Center left
  makeVent(-0.18, 0.93, 0.348); // Center right
  makeVent(-0.72, 0.93, 0.348); // Outer right

  // 3 Tactile Rotary AC Knobs below center touchscreen
  for (let i = -1; i <= 1; i++) {
    const knobRing = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.032, 0.034, 0.025, 16)), brushedTrim);
    knobRing.rotation.x = Math.PI / 2;
    knobRing.position.set(0.03 + i * 0.088, 0.81, 0.34);
    const knobCap = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.03, 14)), matteCladding);
    knobCap.rotation.x = Math.PI / 2;
    knobCap.position.set(0.03 + i * 0.088, 0.81, 0.335);
    body.add(knobRing, knobCap);
  }

  // Central Touchscreen with live Compass/Altitude/Inclinometer OR Reverse Camera + Dynamic Guide Lines
  const screenAniso = isSoftwareGl ? 1 : 16;
  const dashScreen = createDashScreenController(screenAniso);
  const reverseOverlay = createReverseOverlayController(screenAniso);
  const screenMat = trackMat(
    new THREE.MeshBasicMaterial({ map: dashScreen.texture, fog: false, toneMapped: false })
  );
  const screenBezel = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.326, 0.194, 0.032)), matteCladding);
  screenBezel.position.set(0.03, 1.13, 0.452);
  body.add(screenBezel);
  const screenInnerFrame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.312, 0.18, 0.034)), matteCladding);
  screenInnerFrame.position.set(0.03, 1.13, 0.45);
  body.add(screenInnerFrame);
  const screenMesh = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(0.295, 0.165)),
    screenMat
  );
  screenMesh.position.set(0.03, 1.13, 0.431);
  screenMesh.rotation.y = Math.PI;
  body.add(screenMesh);

  const reverseOverlayMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: reverseOverlay.texture,
      transparent: true,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    })
  );
  const reverseOverlayMesh = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(0.295, 0.165)),
    reverseOverlayMat
  );
  reverseOverlayMesh.position.set(0.03, 1.13, 0.4295);
  reverseOverlayMesh.rotation.y = Math.PI;
  reverseOverlayMesh.visible = false;
  reverseOverlayMesh.renderOrder = 5;
  body.add(reverseOverlayMesh);

  // Sharp High-Resolution Widescreen Digital Instrument Cluster (2048x768 OLED, rounded binnacle hood)
  const clusterHood = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.58, 0.245, 0.165, 0.045, 0.022, 2)), dashMat);
  clusterHood.position.set(-0.44, 1.155, 0.545);
  body.add(clusterHood);
  const clusterStitch = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.56, 0.006, 0.012)), stitchBandMat);
  clusterStitch.position.set(-0.44, 1.279, 0.464);
  body.add(clusterStitch);
  const clusterMetalSurround = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.548, 0.214, 0.016)), brushedTrim);
  clusterMetalSurround.position.set(-0.44, 1.155, 0.461);
  body.add(clusterMetalSurround);

  const digitalCluster = createDigitalClusterController(screenAniso);
  const digitalClusterMat = trackMat(
    new THREE.MeshBasicMaterial({ map: digitalCluster.texture, fog: false, toneMapped: false })
  );
  const digitalClusterMesh = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(0.528, 0.198)),
    digitalClusterMat
  );
  digitalClusterMesh.position.set(-0.44, 1.155, 0.451);
  digitalClusterMesh.rotation.y = Math.PI;
  body.add(digitalClusterMesh);

  // Legacy dummy references kept cleanly for VehicleRig & GLB loader compatibility
  const midScreen = createMidScreenController();
  const tachoNeedle = new THREE.Object3D();
  const speedoNeedle = new THREE.Object3D();

  // Physical Diff Lock Toggle Switch on center dash below AC knobs
  const diffSwitchBase = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.056, 0.036, 0.022)), brushedTrim);
  diffSwitchBase.position.set(0.03, 0.725, 0.342);
  body.add(diffSwitchBase);
  const diffSwitchLedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2e2d29,
      emissive: 0xe6982a,
      emissiveIntensity: 0.0,
      roughness: 0.3,
    })
  );
  const diffSwitchCap = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.04, 0.024, 0.028)), diffSwitchLedMat);
  diffSwitchCap.position.set(0.03, 0.725, 0.332);
  body.add(diffSwitchCap);

  // Center Console + Stitched 6-Speed Gear Lever + 4H/4L Lever + Handbrake Lever + Ambient Side Strips!
  const consoleBox = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.3, 0.34, 1.18)), dashMat);
  consoleBox.position.set(0.0, 0.43, -0.02);
  body.add(consoleBox);
  for (const side of [-1, 1]) {
    const cStrip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.008, 0.008, 0.92)), ambientLightStripMat);
    cStrip.position.set(side * 0.148, 0.59, -0.04);
    body.add(cStrip);
  }

  const shiftCapTex = trackTex(createShiftKnobCapTexture());
  const gearBoot = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.09, 0.11, 10)), seatLeather);
  gearBoot.position.set(-0.04, 0.65, 0.16);
  body.add(gearBoot);

  const gearLever = new THREE.Group();
  gearLever.position.set(-0.04, 0.62, 0.16);
  const gShaft = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.012, 0.015, 0.32, 8)), brushedTrim);
  gShaft.position.set(0, 0.16, 0);
  const gKnob = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.038, 14, 12)), seatLeather);
  gKnob.scale.set(0.95, 1.1, 0.95);
  gKnob.position.set(0, 0.34, 0);
  const gCap = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(0.024, 16)), trackMat(new THREE.MeshBasicMaterial({ map: shiftCapTex })));
  gCap.rotation.x = -Math.PI / 2;
  gCap.position.set(0, 0.382, 0);
  gearLever.add(gShaft, gKnob, gCap);
  body.add(gearLever);

  // 4H / 4L Transfer Lever
  const transferLever = new THREE.Group();
  transferLever.position.set(0.075, 0.62, 0.12);
  const tShaft = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.01, 0.012, 0.25, 8)), brushedTrim);
  tShaft.position.set(0, 0.125, 0);
  const tKnob = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.045, 0.042, 0.058)), orangeAccentMat);
  tKnob.position.set(0, 0.25, 0);
  transferLever.add(tShaft, tKnob);
  body.add(transferLever);

  // Animated Handbrake Lever (pulls up smoothly on Space/handbrake!)
  const handbrakeLever = new THREE.Group();
  handbrakeLever.position.set(0.055, 0.6, -0.22);
  const hbArm = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.034, 0.034, 0.28)), seatLeather);
  hbArm.position.set(0, 0.03, 0.14);
  const hbStitch = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.038, 0.009, 0.18)), stitchBandMat);
  hbStitch.position.set(0, 0.048, 0.15);
  const hbBtn = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.012, 0.012, 0.025, 8)), brushedTrim);
  hbBtn.rotation.x = Math.PI / 2;
  hbBtn.position.set(0, 0.03, 0.29);
  handbrakeLever.add(hbArm, hbStitch, hbBtn);
  body.add(handbrakeLever);

  // Interior Rearview Mirror (true live reflection plane!)
  const rvmStem = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.012, 0.012, 0.12, 8)), matteCladding);
  rvmStem.position.set(0, 1.61, 0.58);
  const rvmBody = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.268, 0.088, 0.042, 0.02, 0.01, 1)), matteCladding);
  rvmBody.position.set(0, 1.54, 0.55);
  const rvmGlassGeo = trackGeo(flipPlaneGeometryU(new THREE.PlaneGeometry(0.244, 0.068)));
  const rvmGlass = new THREE.Mesh(rvmGlassGeo, liveMirrorRearMat);
  rvmGlass.position.set(0, 1.54, 0.527);
  rvmGlass.rotation.y = Math.PI;
  body.add(rvmStem, rvmBody, rvmGlass);

  // Overhead Cabin Dome Light Console + Hand-Pressed Rocker Switch (key K — SOLE cabin light!)
  const domeHousing = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.24, 0.036, 0.14, 0.03, 0.012, 2)), matteCladding);
  domeHousing.position.set(0, 1.652, 0.21);
  body.add(domeHousing);
  const domeLensMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe6dfd0,
      emissive: 0xffd794,
      emissiveIntensity: 0.0,
      roughness: 0.32,
      metalness: 0.0,
    })
  );
  const domeLens = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.14, 0.018, 0.09, 0.02, 0.005, 1)), domeLensMat);
  domeLens.position.set(-0.025, 1.632, 0.21);
  body.add(domeLens);
  const domeSwitch = new THREE.Mesh(trackGeo(createRoundedSlabGeo(0.036, 0.022, 0.046, 0.008, 0.004, 1)), brushedTrim);
  domeSwitch.position.set(0.075, 1.63, 0.21);
  body.add(domeSwitch);

  // Slim Sun Visors
  for (const side of [-1, 1]) {
    const visor = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.54, 0.085, 0.024)), matteCladding);
    visor.position.set(side * 0.46, 1.65, 0.62);
    visor.rotation.x = 0.55;
    body.add(visor);
  }

  // Animated Pedals (Clutch, Brake, Accelerator) in driver footwell (x = -0.44)
  const makePedal = (x: number, w: number, h: number) => {
    const pivot = new THREE.Object3D();
    pivot.position.set(x, 0.63, 0.58);
    const arm = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.018, 0.22, 0.018)), brushedTrim);
    arm.position.set(0, -0.11, -0.05);
    const pad = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w, h, 0.02)), matteCladding);
    pad.position.set(0, -0.22, -0.07);
    pivot.add(arm, pad);
    body.add(pivot);
    return pivot;
  };
  const pedalClutch = makePedal(-0.31, 0.065, 0.08);
  const pedalBrake = makePedal(-0.44, 0.08, 0.085);
  const pedalThrottle = makePedal(-0.56, 0.052, 0.13);

  // Black Bolstered Seats with Orange Contrast Stitching (Front 2 + Rear bench!)
  for (const side of [-1, 1]) {
    const seatGroup = new THREE.Group();
    seatGroup.position.set(side * 0.44, 0.5, -0.14);
    const base = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.54, 0.14, 0.52)), seatLeather);
    const bolsterL = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.09, 0.19, 0.48)), seatLeather);
    bolsterL.position.set(0.24, 0.04, 0);
    const bolsterR = bolsterL.clone();
    bolsterR.position.x = -0.24;
    const stitchL = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.016, 0.014, 0.46)), orangeStitchMat);
    stitchL.position.set(0.21, 0.136, 0);
    const stitchR = stitchL.clone();
    stitchR.position.x = -0.21;

    const back = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.5, 0.62, 0.12)), seatLeather);
    back.position.set(0, 0.34, -0.22);
    back.rotation.x = -0.16;
    const backStitchL = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.016, 0.56, 0.016)), orangeStitchMat);
    backStitchL.position.set(0.2, 0.34, -0.155);
    backStitchL.rotation.x = -0.16;
    const backStitchR = backStitchL.clone();
    backStitchR.position.x = -0.2;

    const headrest = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.25, 0.18, 0.1)), seatLeather);
    headrest.position.set(0, 0.72, -0.28);
    seatGroup.add(base, bolsterL, bolsterR, stitchL, stitchR, back, backStitchL, backStitchR, headrest);
    body.add(seatGroup);
  }

  // Rear bench seat
  const rearCushion = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.42, 0.14, 0.46)), seatLeather);
  rearCushion.position.set(0, 0.56, -1.04);
  const rearBack = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.4, 0.56, 0.12)), seatLeather);
  rearBack.position.set(0, 0.88, -1.26);
  rearBack.rotation.x = -0.14;
  const rearStitch = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.32, 0.014, 0.014)), orangeStitchMat);
  rearStitch.position.set(0, 1.11, -1.17);
  body.add(rearCushion, rearBack, rearStitch);

  // Three-Spoke Steering Wheel (NO brand logo!) + Visible Ignition Key + 2-Bone IK Driver Arms
  const wheelCenterVec: Vec3 = { x: -0.44, y: 0.97, z: 0.14 };
  const wheelTiltX = 0.32;
  const wheelRimRadius = 0.195;

  const steeringCol = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.042, 0.052, 0.32, 12)), matteCladding);
  steeringCol.position.set(-0.44, 0.92, 0.30);
  steeringCol.rotation.x = Math.PI * 0.5 + wheelTiltX;
  body.add(steeringCol);

  // Visible Ignition Lock Barrel & Turning Key on the driver's RIGHT side of steering column (-X side in RHD)
  const ignitionBarrelPos = new THREE.Vector3(-0.56, 0.94, 0.25);
  const ignitionBarrel = new THREE.Group();
  ignitionBarrel.position.copy(ignitionBarrelPos);
  ignitionBarrel.rotation.y = Math.PI * 0.56; // faces outward-right & back toward driver camera
  ignitionBarrel.rotation.x = 0.08;
  const lockHousing = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.032, 0.036, 0.065, 16)), matteCladding);
  lockHousing.rotation.x = Math.PI / 2;
  const lockBezel = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.03, 0.006, 8, 18)), brushedTrim);
  lockBezel.position.z = 0.034;
  const lockFace = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(0.025, 16)), darkMetal);
  lockFace.position.z = 0.035;
  ignitionBarrel.add(lockHousing, lockBezel, lockFace);

  const ignitionKey = new THREE.Group();
  ignitionKey.position.set(0, 0, 0.038);
  const keyBlade = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.006, 0.015, 0.036)), brushedTrim);
  keyBlade.position.set(0, 0, 0.016);
  const keyBow = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.014, 0.048, 0.052)), matteCladding);
  keyBow.position.set(0, 0, 0.052);
  const keyAccent = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.016, 0.022, 0.016)), orangeAccentMat);
  keyAccent.position.set(0, 0.018, 0.072);
  const keyGripAnchor = new THREE.Object3D();
  keyGripAnchor.position.set(0, 0, 0.058);
  ignitionKey.add(keyBlade, keyBow, keyAccent, keyGripAnchor);
  ignitionBarrel.add(ignitionKey);
  body.add(ignitionBarrel);

  // Light Stalk (driver's RIGHT, -X side of column) & Wiper Stalk (driver's LEFT, +X side of column)
  const lightStalk = new THREE.Group();
  lightStalk.position.set(-0.50, 0.96, 0.24);
  const lBar = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.0085, 0.011, 0.14, 8)), matteCladding);
  lBar.rotation.z = Math.PI / 2;
  lBar.position.set(-0.07, 0, 0);
  const lTip = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.013, 0.013, 0.032, 10)), brushedTrim);
  lTip.rotation.z = Math.PI / 2;
  lTip.position.set(-0.135, 0, 0);
  lightStalk.add(lBar, lTip);
  body.add(lightStalk);

  const wiperStalk = new THREE.Group();
  wiperStalk.position.set(-0.38, 0.96, 0.24);
  const wBar = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.0085, 0.011, 0.14, 8)), matteCladding);
  wBar.rotation.z = Math.PI / 2;
  wBar.position.set(0.07, 0, 0);
  const wTip = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.013, 0.013, 0.032, 10)), brushedTrim);
  wTip.rotation.z = Math.PI / 2;
  wTip.position.set(0.135, 0, 0);
  wiperStalk.add(wBar, wTip);
  body.add(wiperStalk);

  const steeringWheel = new THREE.Group();
  steeringWheel.position.set(wheelCenterVec.x, wheelCenterVec.y, wheelCenterVec.z);
  steeringWheel.rotation.x = wheelTiltX;
  const rim = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(wheelRimRadius, 0.023, 14, 34)), seatLeather);
  const hub = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.068, 0.068, 0.042, 18)), dashMat);
  hub.rotation.x = Math.PI / 2;
  const hornPad = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.052, 0.054, 0.014, 20)), matteCladding);
  hornPad.rotation.x = Math.PI / 2;
  hornPad.position.set(0, 0, -0.024);
  const hornRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.036, 0.0035, 8, 22)), brushedTrim);
  hornRing.position.set(0, 0, -0.031);
  const topMarker = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.024, 0.049, 0.046)), orangeAccentMat);
  topMarker.position.set(0, wheelRimRadius, 0);
  steeringWheel.add(rim, hub, hornPad, hornRing, topMarker);

  // 3 spokes (9, 3, and 6 o'clock with brushed metallic trim accent on lower spoke)
  for (const ang of [Math.PI, 0, -Math.PI / 2]) {
    const spoke = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.165, 0.032, 0.02)), ang === -Math.PI / 2 ? brushedTrim : darkMetal);
    spoke.position.set(Math.cos(ang) * 0.105, Math.sin(ang) * 0.105, 0);
    spoke.rotation.z = ang;
    steeringWheel.add(spoke);
  }
  body.add(steeringWheel);

  // Full Sculpted 3D Driver Character (matches user visual reference: warm tan skin, feathered brows,
  // cropped black hair, forest-green fleece hoodie, dark pants, white shoes w/ brown gum soles,
  // articulated 5-finger hands + 2-bone analytical IK for steering wheel & cabin controls!)
  const driverHands = new THREE.Group();
  const driverChar = createDriverCharacter(isSoftwareGl);
  // Seat driver snugly in the RHD seat (seat cushion top y=0.57, backrest front z=-0.30)
  driverChar.root.position.set(-0.44, -0.22, -0.26);
  driverChar.setUseWorldArmIK(true);
  driverChar.updatePose('sit_drive', 0.016, { leftGrip: 'wheel', rightGrip: 'wheel' });
  driverHands.add(driverChar.root, driverChar.ikArmGroup);
  body.add(driverHands);

  const leftShoulder: Vec3 = { x: -0.23, y: 1.15, z: -0.31 };  // driver's left (+X, near console/gear knob)
  const rightShoulder: Vec3 = { x: -0.65, y: 1.15, z: -0.31 }; // driver's right (-X, near door/ignition key)
  const leftPoleHint: Vec3 = { x: -0.02, y: 0.78, z: -0.08 };
  const rightPoleHint: Vec3 = { x: -0.86, y: 0.78, z: -0.08 };

  const _gearKnobPos = new THREE.Vector3();
  const _transferKnobPos = new THREE.Vector3();
  const _keyGripPos = new THREE.Vector3();
  const _doorHandlePos = new THREE.Vector3();
  const _lightStalkPos = new THREE.Vector3();
  const _wiperStalkPos = new THREE.Vector3();
  const _hornPadPos = new THREE.Vector3(-0.44, 0.96, 0.095);
  const _diffSwitchPos = new THREE.Vector3(0.03, 0.725, 0.305);
  const _touchscreenPos = new THREE.Vector3(0.03, 1.165, 0.39);
  const _domeSwitchPos = new THREE.Vector3(0.06, 1.62, 0.21);
  const _handbrakeKnobPos = new THREE.Vector3();

  // Soft Volumetric Light Beam shader (smooth longitudinal + Fresnel rim fade — ZERO hard oval edges!)
  const makeSoftBeamMat = (colorHex: number, strength: number) =>
    trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uColor: { value: new THREE.Color(colorHex) },
          uStrength: { value: strength },
        },
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vNormalV;
          varying vec3 vViewPos;
          void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vViewPos = -mvPos.xyz;
            vNormalV = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: `
          uniform vec3 uColor;
          uniform float uStrength;
          varying vec2 vUv;
          varying vec3 vNormalV;
          varying vec3 vViewPos;
          void main() {
            // vUv.y = 1 near nozzle apex, 0 at far open mouth
            float nearFade = smoothstep(1.0, 0.86, vUv.y);
            float farFade = pow(smoothstep(0.0, 0.78, vUv.y), 1.6);
            vec3 V = normalize(vViewPos);
            float rim = pow(abs(dot(normalize(vNormalV), V)), 2.2);
            float alpha = nearFade * farFade * rim * uStrength;
            gl_FragColor = vec4(uColor * alpha, alpha);
          }
        `,
      })
    );

  // Headlight Volumetric Light Cones + Real SpotLights strictly ahead of bumper (z = +2.24, ZERO cabin bleed!)
  const headlightBeams = new THREE.Group();
  const coneGeo = trackGeo(new THREE.ConeGeometry(2.15, 13.5, 22, 1, true));
  const coneMat = makeSoftBeamMat(0xffe7ba, 0.14);
  const headlightSpots: THREE.SpotLight[] = [];
  for (const side of [-1, 1]) {
    const beam = new THREE.Mesh(coneGeo, coneMat);
    beam.rotation.x = -Math.PI / 2 - 0.08;
    beam.position.set(side * 0.72, 0.56, 8.95);
    beam.visible = false;
    headlightBeams.add(beam);

    const spot = new THREE.SpotLight(0xffe7b8, 0, 52, Math.PI * 0.24, 0.62, 1.15);
    spot.position.set(side * 0.72, 0.72, 2.24);
    spot.target.position.set(side * 0.72, -1.6, 24);
    headlightBeams.add(spot, spot.target);
    headlightSpots.push(spot);
  }
  body.add(headlightBeams);

  // Amber Low-Mount Fog Lamp Volumetric Cones + Wide Short SpotLights strictly ahead of bumper (key L)
  const fogBeams = new THREE.Group();
  const fogConeGeo = trackGeo(new THREE.ConeGeometry(1.9, 8.2, 20, 1, true));
  const fogConeMat = makeSoftBeamMat(0xffc656, 0.18);
  const fogSpots: THREE.SpotLight[] = [];
  for (const side of [-1, 1]) {
    const fBeam = new THREE.Mesh(fogConeGeo, fogConeMat);
    fBeam.rotation.x = -Math.PI / 2 - 0.12;
    fBeam.position.set(side * 0.78, 0.28, 6.2);
    fogBeams.add(fBeam);

    const fSpot = new THREE.SpotLight(0xffcb5e, 0, 30, Math.PI * 0.34, 0.72, 1.25);
    fSpot.position.set(side * 0.78, 0.32, 2.28);
    fSpot.target.position.set(side * 1.15, -0.4, 14);
    fogBeams.add(fSpot, fSpot.target);
    fogSpots.push(fSpot);
  }
  fogBeams.visible = false;
  body.add(fogBeams);

  // Unlockable Roof LED Light Bar (purchased at summit tea shop)
  const roofLightBar = new THREE.Group();
  const rlbHousing = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(1.18, 0.085, 0.11)),
    darkMetal
  );
  rlbHousing.position.set(0, 1.97, 0.62);
  roofLightBar.add(rlbHousing);
  const rlbLensMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xfff5db,
      emissiveIntensity: 0.25,
      roughness: 0.16,
    })
  );
  const rlbLens = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.1, 0.048, 0.025)), rlbLensMat);
  rlbLens.position.set(0, 1.97, 0.675);
  roofLightBar.add(rlbLens);
  const rlbSpot = new THREE.SpotLight(0xfff4d6, 0, 96, Math.PI * 0.28, 0.52, 1.0);
  rlbSpot.position.set(0, 1.99, 0.72);
  rlbSpot.target.position.set(0, 0.0, 34);
  roofLightBar.add(rlbSpot, rlbSpot.target);
  const rlbBeamGeo = trackGeo(new THREE.ConeGeometry(3.4, 18.5, 22, 1, true));
  const rlbBeamMat = makeSoftBeamMat(0xfff2d2, 0.1);
  const rlbBeam = new THREE.Mesh(rlbBeamGeo, rlbBeamMat);
  rlbBeam.rotation.x = -Math.PI / 2 - 0.08;
  rlbBeam.position.set(0, 1.25, 10.6);
  rlbBeam.visible = false;
  roofLightBar.add(rlbBeam);
  roofLightBar.visible = false;
  body.add(roofLightBar);
  let roofLightsOwned = false;
  const setRoofLightsEnabled = (enabled: boolean) => {
    roofLightsOwned = enabled;
    roofLightBar.visible = enabled;
    if (!enabled) {
      rlbSpot.intensity = 0;
      rlbBeam.visible = false;
    }
  };

  // Camera anchors (positioned at driver eyes IN FRONT of headrest at z = -0.42 so zero clipping & full view of cluster above wheel!)
  const cockpitCameraAnchor = new THREE.Object3D();
  cockpitCameraAnchor.position.set(-0.40, 1.425, -0.22);
  body.add(cockpitCameraAnchor);

  const chaseCameraAnchor = new THREE.Object3D();
  chaseCameraAnchor.position.set(0, 2.55, -6.2);
  root.add(chaseCameraAnchor);

  // --- 4 ARTICULATED SUSPENSION WHEELS + COILOVERS, WISHBONES, SHOCK DAMPERS & BRAKE ROTORS ---
  const wheelCoords = [
    { x: TRACK_WIDTH * 0.5, z: WHEELBASE * 0.5 },   // 0: pass-front (+X) -> state.wheels[1]
    { x: -TRACK_WIDTH * 0.5, z: WHEELBASE * 0.5 },  // 1: driver-front (-X) -> state.wheels[0]
    { x: TRACK_WIDTH * 0.5, z: -WHEELBASE * 0.5 },  // 2: pass-rear (+X) -> state.wheels[3]
    { x: -TRACK_WIDTH * 0.5, z: -WHEELBASE * 0.5 }, // 3: driver-rear (-X) -> state.wheels[2]
  ];
  const suspSteelMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x26292e, roughness: 0.48, metalness: 0.82 })
  );
  const coilPaintMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xb83828, roughness: 0.36, metalness: 0.35 })
  );
  const chromeRodMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd8dfe6, roughness: 0.16, metalness: 0.96 })
  );
  const rotorMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x6b7076, roughness: 0.38, metalness: 0.88 })
  );
  const caliperMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xa63426, roughness: 0.42, metalness: 0.45 })
  );

  // Build shared helical coilover spring TubeGeometry (centered along Y from 0 to 1 for live scaling!)
  const coilPts: THREE.Vector3[] = [];
  const coilTurns = 5.5;
  const coilSegs = 40;
  for (let s = 0; s <= coilSegs; s++) {
    const t = s / coilSegs;
    const ang = t * Math.PI * 2 * coilTurns;
    coilPts.push(new THREE.Vector3(Math.cos(ang) * 0.056, t, Math.sin(ang) * 0.056));
  }
  const coilGeo = trackGeo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(coilPts), 36, 0.011, 6, false));
  const armTubeGeo = trackGeo(new THREE.CylinderGeometry(0.024, 0.026, 1.0, 7));
  const damperBodyGeo = trackGeo(new THREE.CylinderGeometry(0.032, 0.030, 0.24, 8));
  const pistonRodGeo = trackGeo(new THREE.CylinderGeometry(0.014, 0.014, 1.0, 6));
  const rotorGeo = trackGeo(new THREE.CylinderGeometry(0.19, 0.19, 0.024, 18));
  rotorGeo.rotateZ(Math.PI * 0.5);
  const caliperGeo = trackGeo(new THREE.BoxGeometry(0.055, 0.12, 0.085));

  interface SuspRigEntry {
    pivot: THREE.Group;
    spin: THREE.Group;
    upperArm: THREE.Mesh;
    lowerArm: THREE.Mesh;
    coil: THREE.Mesh;
    damper: THREE.Mesh;
    rod: THREE.Mesh;
    innerX: number;
    z: number;
  }
  const wheels: SuspRigEntry[] = [];
  const _suspUp = new THREE.Vector3(0, 1, 0);
  const _suspA = new THREE.Vector3();
  const _suspB = new THREE.Vector3();
  const _suspDir = new THREE.Vector3();

  for (let i = 0; i < 4; i++) {
    const wc = wheelCoords[i];
    const sideSign = wc.x > 0 ? 1 : -1;
    const innerX = sideSign * 0.42;

    const pivot = new THREE.Group();
    pivot.position.set(wc.x, -0.25, wc.z);
    const spin = createBronze8HoleWheel(trackGeo, tyreMat, bronzeWheelMat, wheelFaceMat, matteCladding, WHEEL_RADIUS, 0.31);
    pivot.add(spin);

    // Brake disc rotor & caliper mounted cleanly inside wheel barrel (rotates with steer, not spin!)
    const rotor = new THREE.Mesh(rotorGeo, rotorMat);
    rotor.position.set(-sideSign * 0.06, 0, 0);
    const caliper = new THREE.Mesh(caliperGeo, caliperMat);
    caliper.position.set(-sideSign * 0.06, 0.04, 0.15);
    pivot.add(rotor, caliper);

    // Articulated suspension hardware connected between chassis rail and wheel knuckle
    const upperArm = new THREE.Mesh(armTubeGeo, suspSteelMat);
    const lowerArm = new THREE.Mesh(armTubeGeo, suspSteelMat);
    const coil = new THREE.Mesh(coilGeo, coilPaintMat);
    const damper = new THREE.Mesh(damperBodyGeo, suspSteelMat);
    const rod = new THREE.Mesh(pistonRodGeo, chromeRodMat);
    root.add(pivot, upperArm, lowerArm, coil, damper, rod);
    wheels.push({ pivot, spin, upperArm, lowerArm, coil, damper, rod, innerX, z: wc.z });
  }

  // --- POOLED SOFT ROUND WHEEL MUD/WATER SPLASH PARTICLES (ZERO square sprites, zero GC!) ---
  const MAX_SPLASH = 120;
  const splashPos = new Float32Array(MAX_SPLASH * 3);
  const splashCol = new Float32Array(MAX_SPLASH * 3);
  const splashVel = new Float32Array(MAX_SPLASH * 3);
  const splashLife = new Float32Array(MAX_SPLASH);
  let splashHead = 0;
  let splashSpawnAccum = 0;
  for (let i = 0; i < MAX_SPLASH; i++) {
    splashPos[i * 3 + 1] = -999;
    splashLife[i] = 0;
  }
  const splashGeo = trackGeo(new THREE.BufferGeometry());
  splashGeo.setAttribute('position', new THREE.BufferAttribute(splashPos, 3));
  splashGeo.setAttribute('color', new THREE.BufferAttribute(splashCol, 3));
  const splashMat = trackMat(
    new THREE.PointsMaterial({
      size: 0.22,
      map: textures.softParticle,
      alphaTest: 0.02,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      sizeAttenuation: true,
    })
  );
  const wheelSplashPoints = new THREE.Points(splashGeo, splashMat);
  wheelSplashPoints.frustumCulled = false;
  root.add(wheelSplashPoints);

  // --- LOSSLESS STATIC MESH MERGING (collapses ~85 static chassis/interior meshes into ~10 draw calls!) ---
  const bodyMergeExclusions = new Set<THREE.Object3D>([
    screenMesh,
    reverseOverlayMesh,
    digitalClusterMesh,
    rvmGlass,
    diffSwitchCap,
    dashAmbientStrip,
    domeSwitch,
    domeLens,
    ...decalOverlays,
    ...bodyMudOverlays,
  ]);
  mergeStaticChildMeshes(body, bodyMergeExclusions, trackGeo);

  let cockpitExtras = {
    handAction: null as HandActionState | null,
    indicatorDir: 0 as -1 | 0 | 1,
    indicatorBlinkOn: false,
    hornHeld: false,
    fuelPct: 0.78,
    tempPct: 0.25,
    clockTime: '',
    clockDate: '',
    rainIntensity: 0,
    wetness: 0,
    nightFactor: 0,
    dt: 0.016,
  };
  let reverseCamActive = false;
  let reverseCamTex: THREE.Texture | null = null;

  const setMirrorTexture = (slot: 'rear' | 'left' | 'right', texture: THREE.Texture | null) => {
    const mat = slot === 'rear' ? liveMirrorRearMat : slot === 'left' ? liveMirrorLeftMat : liveMirrorRightMat;
    if (mat.map !== texture) {
      mat.map = texture;
      mat.needsUpdate = true;
    }
  };

  const setReverseCameraTexture = (
    texture: THREE.Texture | null,
    active: boolean,
    steerAngleRad: number,
    distanceM: number
  ) => {
    reverseCamTex = texture;
    reverseCamActive = active && Boolean(texture);
    reverseOverlayMesh.visible = reverseCamActive;
    if (reverseCamActive) {
      if (screenMat.map !== texture) {
        screenMat.map = texture;
        screenMat.needsUpdate = true;
      }
      reverseOverlay.update(steerAngleRad, distanceM);
    } else if (screenMat.map !== dashScreen.texture) {
      screenMat.map = dashScreen.texture;
      screenMat.needsUpdate = true;
    }
  };

  const setCockpitExtras: VehicleRig['setCockpitExtras'] = (extras) => {
    cockpitExtras = {
      handAction: extras.handAction,
      indicatorDir: extras.indicatorDir,
      indicatorBlinkOn: extras.indicatorBlinkOn,
      hornHeld: extras.hornHeld,
      fuelPct: extras.fuelPct,
      tempPct: extras.tempPct,
      clockTime: extras.clockTime ?? cockpitExtras.clockTime,
      clockDate: extras.clockDate ?? cockpitExtras.clockDate,
      rainIntensity: extras.rainIntensity ?? cockpitExtras.rainIntensity,
      wetness: extras.wetness ?? cockpitExtras.wetness,
      nightFactor: extras.nightFactor ?? cockpitExtras.nightFactor,
      dt: extras.dt ?? cockpitExtras.dt,
    };
  };

  const setPaintColor = (id: PaintColorId) => {
    const spec = PAINT_COLORS.find((p) => p.id === id) ?? PAINT_COLORS[0];
    bodyPaint.color.setHex(spec.bodyHex);
    hardTopPaint.color.setHex(spec.roofHex);
  };

  const setShowHands = (visible: boolean) => {
    driverHands.visible = visible;
  };

  const setDriverHeadVisible = (visible: boolean) => {
    driverChar.setHeadVisible(visible);
  };

  const updateFromState = (state: VehicleState, clearcoatFlake: boolean, isNightOrFog = false) => {
    root.position.set(state.x, state.y, state.z);
    root.rotation.set(0, state.heading, 0);

    body.rotation.order = 'YXZ';
    // Corrected roll sign: matches physics.ts right-handed terrainRoll & centrifugal corner lean!
    body.rotation.set(state.pitch, 0, state.roll);

    bodyPaint.clearcoatNormalScale.set(clearcoatFlake ? 0.18 : 0, clearcoatFlake ? 0.18 : 0);

    // 4-wheel exact ground-contact hub alignment, tyre sidewall deformation & live suspension articulation
    const mapIdx = [1, 0, 3, 2];
    const alignStrut = (mesh: THREE.Mesh, ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
      _suspA.set(ax, ay, az);
      _suspB.set(bx, by, bz);
      _suspDir.subVectors(_suspB, _suspA);
      const len = Math.max(0.06, _suspDir.length());
      mesh.position.addVectors(_suspA, _suspB).multiplyScalar(0.5);
      mesh.scale.set(1, len, 1);
      mesh.quaternion.setFromUnitVectors(_suspUp, _suspDir.normalize());
    };
    let avgContactLocalY = 0;
    for (let i = 0; i < 4; i++) {
      const ws = state.wheels[mapIdx[i]];
      const wp = wheels[i];
      const wc = wheelCoords[i];
      const sideSign = wc.x > 0 ? 1 : -1;

      // Exact physics wheel hub Y relative to chassis origin (0cm sink/float on slopes, rocks, potholes & tar!)
      const hubLocalY = THREE.MathUtils.clamp(ws.wheelCenterY - state.y, -0.58, 0.25);
      wp.pivot.position.y = hubLocalY;
      wp.pivot.rotation.y = i < 2 ? state.steerAngle : 0;
      wp.spin.rotation.x = ws.spinAngle;

      // Subtle realistic rubber sidewall squash under load (keeps tyre round & grounded!)
      const squish = Math.min(0.042, ws.tyreDeflection ?? 0.012);
      const sy = 1 - squish * 0.72;
      const sx = 1 + squish * 0.45;
      wp.spin.scale.set(sx, sy, 1 + squish * 0.18);

      // Chassis mount points tilted dynamically with body pitch & roll
      const bodyAtInnerY = -wp.z * Math.sin(state.pitch) + wp.innerX * Math.sin(state.roll);
      const upperChassisY = bodyAtInnerY + 0.06;
      const lowerChassisY = bodyAtInnerY - 0.22;
      const towerChassisY = bodyAtInnerY + 0.22;
      const hubInnerX = wc.x - sideSign * 0.21;

      // Upper & lower wishbone A-arms
      alignStrut(wp.upperArm, wp.innerX, upperChassisY, wp.z, hubInnerX, hubLocalY + 0.14, wp.z);
      alignStrut(wp.lowerArm, wp.innerX, lowerChassisY, wp.z, hubInnerX, hubLocalY - 0.12, wp.z);

      // Helical coilover spring stretching/compressing cleanly between frame tower and knuckle perch
      _suspA.set(hubInnerX - sideSign * 0.04, hubLocalY - 0.08, wp.z);
      _suspB.set(wp.innerX + sideSign * 0.14, towerChassisY, wp.z);
      _suspDir.subVectors(_suspB, _suspA);
      const coilLen = Math.max(0.14, _suspDir.length());
      wp.coil.position.copy(_suspA);
      wp.coil.scale.set(1, coilLen, 1);
      wp.coil.quaternion.setFromUnitVectors(_suspUp, _suspDir.normalize());

      // Hydraulic shock damper body + chrome piston shaft
      alignStrut(wp.rod, _suspA.x, _suspA.y, _suspA.z, _suspB.x, _suspB.y, _suspB.z);
      wp.damper.position.lerpVectors(_suspA, _suspB, 0.34);
      wp.damper.quaternion.copy(wp.rod.quaternion);

      avgContactLocalY += ws.worldY - state.y;
    }

    // Contact shadow hugs exact average tyre contact patch elevation (never floating or buried!)
    contactShadow.position.y = avgContactLocalY * 0.25 + 0.025;

    // Animated steering wheel (±1.5 turns each side) & subtle horn pad press
    steeringWheel.rotation.z = -state.steeringWheelAngle;
    hornPad.position.z = cockpitExtras.hornHeld ? -0.017 : -0.024;
    hornRing.position.z = cockpitExtras.hornHeld ? -0.024 : -0.031;

    // Stalks & diff switch indicator LED
    const effBeamForStalk = state.passLight ? 'high' : state.headlightMode;
    lightStalk.rotation.x = effBeamForStalk === 'high' ? -0.34 : effBeamForStalk === 'low' ? -0.18 : 0;
    wiperStalk.rotation.x = state.washerActive ? 0.34 : state.wipers ? 0.22 : 0;
    domeSwitch.rotation.x = state.domeLight ? -0.22 : 0.16;
    const diffOn = state.diffLockFront || state.diffLockRear;
    diffSwitchLedMat.color.setHex(diffOn ? 0xe89b32 : 0x2e2d29);
    diffSwitchLedMat.emissiveIntensity = diffOn ? 1.2 : 0.0;
    diffSwitchCap.rotation.x = diffOn ? -0.18 : 0.12;

    // Visible ignition key rotates around lock cylinder
    ignitionKey.rotation.z = -state.ignitionKeyAngle * 1.65;

    // Keep legacy needle dummies synced
    const startAng = Math.PI * 0.72;
    const sweep = Math.PI * 1.44;
    const rpmNorm = Math.max(Math.min(1, state.rpm / 8000), state.needleSweep);
    const speedNorm = Math.max(Math.min(1, state.speedKmh / 180), state.needleSweep);
    tachoNeedle.rotation.z = startAng - rpmNorm * sweep;
    speedoNeedle.rotation.z = startAng - speedNorm * sweep;

    // Pedals, 6-speed gear lever, 4H/4L lever, handbrake lever
    pedalThrottle.rotation.x = state.throttleSmoothed * 0.34;
    pedalBrake.rotation.x = state.brakeSmoothed * 0.34;
    pedalClutch.rotation.x = state.clutchSmoothed * 0.38;
    gearLever.rotation.set(state.gearLeverPitch, 0, state.gearLeverRoll);
    transferLever.rotation.x = state.lowRange ? -0.32 : 0.24;
    handbrakeLever.rotation.x = -state.handbrakeSmoothed * 0.48;

    // Compute live body-space coordinates for all interactive cockpit controls
    gearLever.updateMatrix();
    _gearKnobPos.set(0, 0.34, 0).applyMatrix4(gearLever.matrix);
    transferLever.updateMatrix();
    _transferKnobPos.set(0, 0.25, 0).applyMatrix4(transferLever.matrix);
    handbrakeLever.updateMatrix();
    _handbrakeKnobPos.set(0, 0.04, 0.24).applyMatrix4(handbrakeLever.matrix);
    ignitionBarrel.updateMatrix();
    ignitionKey.updateMatrix();
    _keyGripPos.set(0, 0, 0.058).applyMatrix4(ignitionKey.matrix).applyMatrix4(ignitionBarrel.matrix);
    lightStalk.updateMatrix();
    _lightStalkPos.set(-0.125, 0, 0).applyMatrix4(lightStalk.matrix);
    wiperStalk.updateMatrix();
    _wiperStalkPos.set(0.125, 0, 0).applyMatrix4(wiperStalk.matrix);
    doorRightPivot.updateMatrix();
    _doorHandlePos.copy(doorRight.intHandle.position).applyMatrix4(doorRightPivot.matrix);

    const grips = computeSteeringHandTargets(
      state.steeringWheelAngle,
      wheelCenterVec,
      wheelTiltX,
      wheelRimRadius
    );

    // Route LEFT hand (gear, wipers, washer, transfer, diff, handbrake, touchscreen) & RIGHT hand (ignition, horn, lights, door, dome)
    let leftTarget: Vec3 = grips.left;
    let rightTarget: Vec3 = grips.right;
    let leftGrip: HandGripMode = 'wheel';
    let rightGrip: HandGripMode = 'wheel';

    const ha = cockpitExtras.handAction;
    if (state.shiftHandBlend > 0.005) {
      const b = THREE.MathUtils.clamp(state.shiftHandBlend, 0, 1);
      leftGrip = 'knob';
      leftTarget = {
        x: THREE.MathUtils.lerp(grips.left.x, _gearKnobPos.x, b),
        y: THREE.MathUtils.lerp(grips.left.y, _gearKnobPos.y + 0.035, b),
        z: THREE.MathUtils.lerp(grips.left.z, _gearKnobPos.z - 0.025, b),
      };
    } else if (ha && ha.hand === 'left' && ha.blend > 0.005) {
      const b = THREE.MathUtils.clamp(ha.blend, 0, 1);
      leftGrip =
        ha.type === 'wipers' || ha.type === 'washer'
          ? 'stalk'
          : ha.type === 'touchscreen' || ha.type === 'diff'
          ? 'touch'
          : 'knob';
      const goal =
        ha.type === 'wipers' || ha.type === 'washer'
          ? _wiperStalkPos
          : ha.type === 'transfer'
          ? _transferKnobPos
          : ha.type === 'diff'
          ? _diffSwitchPos
          : ha.type === 'handbrake'
          ? _handbrakeKnobPos
          : ha.type === 'touchscreen'
          ? _touchscreenPos
          : _gearKnobPos;
      leftTarget = {
        x: THREE.MathUtils.lerp(grips.left.x, goal.x, b),
        y: THREE.MathUtils.lerp(grips.left.y, goal.y, b),
        z: THREE.MathUtils.lerp(grips.left.z, goal.z, b),
      };
    }

    if (ha && ha.hand === 'right' && ha.blend > 0.005 && ha.type !== 'ignition' && state.ignitionPhase !== 'cranking') {
      const b = THREE.MathUtils.clamp(ha.blend, 0, 1);
      rightGrip =
        ha.type === 'lights'
          ? 'stalk'
          : ha.type === 'dome' || ha.type === 'horn'
          ? 'touch'
          : 'knob';
      const goal =
        ha.type === 'horn'
          ? _hornPadPos
          : ha.type === 'lights'
          ? _lightStalkPos
          : ha.type === 'door'
          ? _doorHandlePos
          : ha.type === 'dome'
          ? _domeSwitchPos
          : _keyGripPos;
      rightTarget = {
        x: THREE.MathUtils.lerp(grips.right.x, goal.x, b),
        y: THREE.MathUtils.lerp(grips.right.y, goal.y, b),
        z: THREE.MathUtils.lerp(grips.right.z, goal.z, b),
      };
    } else if (state.ignitionHandBlend > 0.005) {
      const b = THREE.MathUtils.clamp(state.ignitionHandBlend, 0, 1);
      rightGrip = 'stalk';
      rightTarget = {
        x: THREE.MathUtils.lerp(grips.right.x, _keyGripPos.x, b),
        y: THREE.MathUtils.lerp(grips.right.y, _keyGripPos.y, b),
        z: THREE.MathUtils.lerp(grips.right.z, _keyGripPos.z, b),
      };
    }

    const dtChar = Math.max(0.001, Math.min(0.1, cockpitExtras.dt ?? 0.016));
    driverChar.updatePose('sit_drive', dtChar, {
      steerAngle: state.steerAngle,
      throttle: state.throttleSmoothed,
      brake: state.brakeSmoothed,
      clutch: state.clutchSmoothed,
      leftGrip,
      rightGrip,
    });
    driverChar.applySeatedArmIK(
      driverHands,
      leftShoulder,
      leftTarget,
      leftPoleHint,
      rightShoulder,
      rightTarget,
      rightPoleHint,
      leftGrip,
      rightGrip,
      dtChar
    );

    // Doors swing outward smoothly around front hinges
    doorLeftPivot.rotation.y = -state.doorAngle;
    doorRightPivot.rotation.y = state.doorAngle;

    // Wipers sweep cleanly across windshield (toggle F or washer auto-sweep J)
    const wipersSweeping = state.wipers || state.washerActive;
    const wSweep = wipersSweeping ? Math.abs(Math.sin(state.wiperPhase)) * 1.15 : 0;
    wiperLeft.rotation.z = -wSweep;
    wiperRight.rotation.z = -wSweep;

    // Raindrops + persistent wheel mud splatters + dry smear vs wet wipe arcs + feathered washer mist (J)
    const dtStep = Math.max(0.001, Math.min(0.1, cockpitExtras.dt ?? 0.016));
    const rainAmt = cockpitExtras.rainIntensity ?? 0;
    const wetAmt = cockpitExtras.wetness ?? 0;
    const nightAmt = cockpitExtras.nightFactor ?? 0;
    const wheelMudSpray =
      state.surface === 'mud'
        ? Math.min(1, 0.58 + state.mudFactor * 0.65 + rainAmt * 0.25)
        : state.surface === 'grass'
        ? 0.24
        : 0;
    const hasRainDrops = windscreenRain.update(
      dtStep,
      rainAmt,
      state.wipers,
      state.wiperPhase,
      state.speedKmh,
      wheelMudSpray,
      state.washerActive,
      state.mudDryness
    );
    rainGlass.visible = hasRainDrops;

    // Persistent dynamic mud masks on flanks, doors, hood/roof, and side door glass (ZERO auto-fade!)
    const mudVis = mudMask.update({
      dt: dtStep,
      wheelMudSpray,
      speedKmh: state.speedKmh,
      rainIntensity: rainAmt,
      inStream: state.surface === 'stream',
      mudBuildup: state.mudBuildup,
      mudDryness: state.mudDryness,
      mudHood: state.mudHood,
      mudSides: state.mudSides,
      mudGlass: state.mudGlass,
      wheelMud: state.wheelMud,
    });
    const dryRough = 0.42 + state.mudDryness * 0.52;
    bodyMudMatL.roughness = dryRough;
    bodyMudMatR.roughness = dryRough;
    hoodMudMat.roughness = dryRough;
    sideGlassDirtMat.roughness = dryRough;
    bodyMudMatL.envMapIntensity = (1 - state.mudDryness) * 0.28;
    bodyMudMatR.envMapIntensity = (1 - state.mudDryness) * 0.28;
    hoodMudMat.envMapIntensity = (1 - state.mudDryness) * 0.32;
    for (const m of bodyMudOverlays) {
      m.visible = m === hoodMudOverlay ? mudVis.hasHoodMud : mudVis.hasSideMud;
    }
    sideGlassDirtMat.opacity = mudVis.hasGlassMud ? 0.94 : 0.0;

    // Pooled soft round wheel mud/water splash particle update (ZERO dry-tar smoke, zero GC!)
    const inSplashSurface =
      state.surface === 'mud' ||
      state.surface === 'stream' ||
      (state.surface === 'tar' && rainAmt > 0.25 && state.speedKmh > 12);
    if (inSplashSurface && state.speedKmh > 3.2) {
      const rate = (state.surface === 'stream' ? 54 : state.surface === 'mud' ? 38 : 20) * Math.min(2, state.speedKmh / 18);
      splashSpawnAccum += dtStep * rate;
      const isWater = state.surface === 'stream' || state.surface === 'tar';
      const colR = isWater ? 0.82 : 0.42 + state.mudDryness * 0.16;
      const colG = isWater ? 0.90 : 0.22 + state.mudDryness * 0.10;
      const colB = isWater ? 0.96 : 0.12 + state.mudDryness * 0.06;
      while (splashSpawnAccum >= 1) {
        splashSpawnAccum -= 1;
        const idx = splashHead;
        splashHead = (splashHead + 1) % MAX_SPLASH;
        const wi = idx & 3;
        const wc = wheelCoords[wi];
        const wp = wheels[wi];
        const i3 = idx * 3;
        splashPos[i3] = wc.x + (Math.random() - 0.5) * 0.22;
        // Spawn flush at actual wheel contact patch!
        splashPos[i3 + 1] = wp.pivot.position.y - WHEEL_RADIUS + 0.08;
        splashPos[i3 + 2] = wc.z - 0.26 + (Math.random() - 0.5) * 0.14;
        const sp = 0.8 + Math.min(4.2, state.speedKmh * 0.14);
        splashVel[i3] = (wc.x > 0 ? 1 : -1) * (0.45 + Math.random() * 0.9);
        splashVel[i3 + 1] = 1.15 + Math.random() * 2.1;
        splashVel[i3 + 2] = -sp * (0.6 + Math.random() * 0.65);
        splashCol[i3] = colR;
        splashCol[i3 + 1] = colG;
        splashCol[i3 + 2] = colB;
        splashLife[idx] = 0.35 + Math.random() * 0.38;
      }
    }
    let anySplash = false;
    for (let i = 0; i < MAX_SPLASH; i++) {
      if (splashLife[i] <= 0) continue;
      anySplash = true;
      splashLife[i] -= dtStep;
      const i3 = i * 3;
      if (splashLife[i] <= 0) {
        splashPos[i3 + 1] = -999;
        continue;
      }
      splashVel[i3 + 1] -= 9.2 * dtStep;
      splashPos[i3] += splashVel[i3] * dtStep;
      splashPos[i3 + 1] += splashVel[i3 + 1] * dtStep;
      splashPos[i3 + 2] += splashVel[i3 + 2] * dtStep;
    }
    wheelSplashPoints.visible = anySplash;
    if (anySplash) {
      splashGeo.attributes.position.needsUpdate = true;
      splashGeo.attributes.color.needsUpdate = true;
    }

    // Subtle rain wetness gloss on painted body panels & roof during rain vs dusty dried mud
    const bodyWetGloss = Math.min(1, wetAmt);
    const mudMatte = state.mudBuildup * (0.12 + state.mudDryness * 0.24);
    bodyPaint.roughness = Math.max(0.14, 0.28 - bodyWetGloss * 0.14 + mudMatte);
    hardTopPaint.roughness = Math.max(0.2, 0.34 - bodyWetGloss * 0.14 + mudMatte * 0.85);
    tyreMat.color.setRGB(
      1.0 - state.wheelMud * (0.36 - state.mudDryness * 0.16),
      1.0 - state.wheelMud * (0.48 - state.mudDryness * 0.12),
      1.0 - state.wheelMud * (0.56 - state.mudDryness * 0.1)
    );
    if ('clearcoat' in bodyPaint) {
      (bodyPaint as THREE.MeshPhysicalMaterial).clearcoat = Math.max(0.12, 0.55 + bodyWetGloss * 0.42 - state.mudBuildup * 0.38);
      (bodyPaint as THREE.MeshPhysicalMaterial).clearcoatRoughness = Math.max(0.05, 0.18 - bodyWetGloss * 0.12 + state.mudDryness * state.mudBuildup * 0.18);
    }

    // Headlights: H cycles off -> low -> high; hold N for momentary pass high-beam flash!
    const effBeam = state.passLight ? 'high' : state.headlightMode;
    const beamOn = effBeam !== 'off';
    const isHigh = effBeam === 'high';
    headlightBeams.visible = beamOn;
    const nightBoost = nightAmt > 0.25 || isNightOrFog ? 1 + nightAmt * 1.95 : 1.0;
    coneMat.uniforms.uStrength.value = (isHigh ? 0.14 : 0.07) + nightAmt * (isHigh ? 0.18 : 0.1) + rainAmt * 0.06;
    for (const beam of headlightBeams.children) {
      if (beam instanceof THREE.Mesh) {
        beam.visible = beamOn && (nightAmt > 0.12 || rainAmt > 0.18 || isNightOrFog || isHigh);
        beam.scale.set(isHigh ? 1.12 : 0.92, isHigh ? 1.48 : 0.85, isHigh ? 1.08 : 0.9);
      }
    }
    for (let i = 0; i < headlightSpots.length; i++) {
      const spot = headlightSpots[i];
      const side = i === 0 ? -1 : 1;
      spot.intensity = beamOn ? (isHigh ? 9.2 : 4.2) * nightBoost : 0;
      spot.distance = isHigh ? 98 : (nightAmt > 0.25 ? 48 : 38);
      spot.angle = isHigh ? Math.PI * 0.21 : Math.PI * 0.26;
      spot.penumbra = isHigh ? 0.46 : 0.65;
      spot.target.position.set(side * 0.72, isHigh ? 0.35 : -1.6, isHigh ? 46 : 24);
      spot.target.updateMatrixWorld();
    }
    headlightBulbs.emissiveIntensity = beamOn
      ? (isHigh ? 6.8 : 3.2) * (nightAmt > 0.25 || isNightOrFog ? 1.25 : 0.9)
      : 0.06;

    fogBeams.visible = state.fogLights;
    fogConeMat.uniforms.uStrength.value = 0.11 + nightAmt * 0.12 + rainAmt * 0.08;
    fogLensMat.emissiveIntensity = state.fogLights ? (nightAmt > 0.2 ? 4.4 : 2.8) : 0.08;
    for (const fSpot of fogSpots) {
      fSpot.intensity = state.fogLights ? 4.6 + nightAmt * 3.8 : 0;
    }

    if (roofLightsOwned) {
      const rlbActive = beamOn && isHigh;
      rlbLensMat.emissiveIntensity = rlbActive ? (nightAmt > 0.2 ? 6.2 : 3.2) : 0.12;
      rlbSpot.intensity = rlbActive ? 6.8 + nightAmt * 6.5 : 0;
      rlbBeam.visible = rlbActive && (nightAmt > 0.12 || rainAmt > 0.2 || isNightOrFog);
      rlbBeamMat.uniforms.uStrength.value = 0.06 + nightAmt * 0.11;
    }

    // Working exterior signal lamps: tail, brake, reverse, independent left/right amber indicators
    taillightMat.emissiveIntensity = beamOn ? 1.65 + nightAmt * 0.85 : 0.06;
    const braking = state.brakeSmoothed > 0.12 || state.handbrakeSmoothed > 0.2;
    brakeLampMat.emissiveIntensity = braking ? 4.4 : 0.04;
    reverseLampMat.emissiveIntensity = state.gear === -1 ? 4.2 : 0.0;
    const leftIndOn = cockpitExtras.indicatorDir === -1 && cockpitExtras.indicatorBlinkOn;
    const rightIndOn = cockpitExtras.indicatorDir === 1 && cockpitExtras.indicatorBlinkOn;
    indLeftMat.emissiveIntensity = leftIndOn ? 3.8 : 0.06;
    indRightMat.emissiveIntensity = rightIndOn ? 3.8 : 0.06;

    // CABIN LIGHTING: Dome light (key K, hand-pressed switch) is the SOLE light inside the cabin!
    // Exterior headlights NEVER light the interior.
    domeLensMat.emissiveIntensity = state.domeLight ? 3.2 : 0.0;
    cabinAmbientLight.intensity = state.domeLight ? 2.85 : 0.0;
    ambientLightStripMat.emissiveIntensity = state.domeLight ? 0.52 : 0.0;

    // Sharp 2048x768 digital OLED cluster (with real IST clock & date!)
    digitalCluster.update({
      speedKmh: state.speedKmh,
      rpm: state.rpm,
      gear: state.gear,
      fuelPct: cockpitExtras.fuelPct,
      tempPct: cockpitExtras.tempPct,
      lowRange: state.lowRange,
      diffLock: diffOn,
      headlights: beamOn,
      headlightMode: state.headlightMode,
      passLight: state.passLight,
      domeLight: state.domeLight,
      fogLights: state.fogLights,
      handbrake: state.handbrakeSmoothed > 0.2,
      doorsOpen: state.doorsOpen,
      indicatorDir: cockpitExtras.indicatorDir,
      indicatorBlinkOn: cockpitExtras.indicatorBlinkOn,
      warningLampsOn: state.warningLampsOn,
      needleSweep: state.needleSweep,
      ignitionPhase: state.ignitionPhase,
      altitudeM: getAltitudeMeters(state.y),
      clockTime: cockpitExtras.clockTime,
      clockDate: cockpitExtras.clockDate,
    });

    // Live central touchscreen (reverse camera feed in R, compass/inclinometer otherwise)
    const ignitionPowered = state.ignitionPhase !== 'off';
    screenMat.color.setHex(ignitionPowered || reverseCamActive ? 0xffffff : 0x0c0f0e);
    if (!reverseCamActive && ignitionPowered) {
      if (screenMat.map !== dashScreen.texture) {
        screenMat.map = dashScreen.texture;
        screenMat.needsUpdate = true;
      }
      dashScreen.update({
        altitudeM: getAltitudeMeters(state.y),
        compassDeg: getCompassDegrees(state.heading),
        compassDir: getCompassLabel(state.heading),
        lowRange: state.lowRange,
        diffFront: state.diffLockFront,
        diffRear: state.diffLockRear,
        pitchDeg: (-state.pitch * 180) / Math.PI,
        rollDeg: (state.roll * 180) / Math.PI,
        surface: state.surface,
        speedKmh: state.speedKmh,
      });
    } else if (reverseCamActive && reverseCamTex && screenMat.map !== reverseCamTex) {
      screenMat.map = reverseCamTex;
      screenMat.needsUpdate = true;
    }
  };

  const setEnvMap = (envMap: THREE.Texture | null) => {
    const bodyToggled = (bodyPaint.envMap === null) !== (envMap === null);
    const mirrorToggled = (mirrorMat.envMap === null) !== (envMap === null);
    const glassToggled = (glassMaterial.envMap === null) !== (envMap === null);
    bodyPaint.envMap = envMap;
    mirrorMat.envMap = envMap;
    glassMaterial.envMap = envMap;
    brushedTrim.envMap = envMap;
    darkMetal.envMap = envMap;
    bronzeWheelMat.envMap = envMap;
    wheelFaceMat.envMap = envMap;
    if (bodyToggled) bodyPaint.needsUpdate = true;
    if (mirrorToggled) mirrorMat.needsUpdate = true;
    if (glassToggled) glassMaterial.needsUpdate = true;
  };

  return {
    root,
    body,
    paintMaterials: [bodyPaint, hardTopPaint],
    mirrorMaterials: [mirrorMat],
    glassMaterial,
    headlightBeams,
    headlightSpots,
    headlightBulbs,
    taillightMat,
    cockpitCameraAnchor,
    chaseCameraAnchor,
    exhaustTip,
    wheels,
    steeringWheel,
    driverHands,
    doorLeftPivot,
    doorRightPivot,
    speedoNeedle,
    tachoNeedle,
    gearLever,
    transferLever,
    handbrakeLever,
    pedalClutch,
    pedalBrake,
    pedalThrottle,
    wiperLeft,
    wiperRight,
    dashScreen,
    midScreen,
    digitalCluster,
    reverseOverlay,
    mirrors: {
      rear: rvmGlass,
      left: doorLeft.mirrorGlass,
      right: doorRight.mirrorGlass,
    },
    touchscreenMesh: screenMesh,
    interactables: [
      { mesh: screenMesh, action: 'touchscreen' },
      { mesh: diffSwitchCap, action: 'diff' },
      { mesh: lTip, action: 'lights' },
      { mesh: wTip, action: 'wipers' },
      { mesh: doorRight.intHandle, action: 'door' },
      { mesh: hornPad, action: 'horn' },
      { mesh: keyBow, action: 'ignition' },
      { mesh: domeSwitch, action: 'dome' },
    ],
    contactShadow,
    setPaintColor,
    setShowHands,
    setDriverHeadVisible,
    setMirrorTexture,
    setReverseCameraTexture,
    setCockpitExtras,
    setRoofLightsEnabled,
    updateFromState,
    setEnvMap,
    serializeMudState: () => ({
      mask: mudMask.serialize(),
      windshieldSplats: windscreenRain.serialize(),
      windshieldSmear: windscreenRain.getSmearStrength(),
    }),
    hydrateMudState: (data, windshieldSplats, windshieldSmear) => {
      mudMask.hydrate(data);
      if (windshieldSplats) windscreenRain.hydrate(windshieldSplats, windshieldSmear ?? 0);
    },
    getMudTelemetry: () => {
      const c = mudMask.getCounts();
      return {
        windshieldMud: windscreenRain.getMudCount(),
        smear: Math.round(windscreenRain.getSmearStrength() * 100) / 100,
        sideMud: c.sides,
        hoodMud: c.hood,
        glassMud: c.glass,
      };
    },
    dispose: () => {
      dashScreen.dispose();
      midScreen.dispose();
      digitalCluster.dispose();
      reverseOverlay.dispose();
      windscreenRain.dispose();
      mudMask.dispose();
      driverChar.dispose();
      disposables.forEach((d) => d.dispose());
    },
  };
}

function createBronze8HoleWheel(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  tyreMat: THREE.Material,
  bronzeMat: THREE.Material,
  faceMat: THREE.Material,
  darkMat: THREE.Material,
  radius: number,
  width: number
): THREE.Group {
  const g = new THREE.Group();

  // LatheGeometry contoured round treaded all-terrain tyre (bulging sidewalls + flat-crown tread!)
  const tyre = new THREE.Mesh(
    trackGeo(createContouredTyreGeo(radius, width)),
    tyreMat
  );
  tyre.castShadow = true;
  tyre.receiveShadow = true;
  g.add(tyre);

  // Subtle bronze outer beadlock rim ring
  const rimOuter = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(radius * 0.6, radius * 0.6, width + 0.014, 24)),
    bronzeMat
  );
  rimOuter.rotation.z = Math.PI / 2;
  g.add(rimOuter);

  // Crisp bronze 8-hole wheel face discs on both outer & inner sides
  const faceGeo = trackGeo(new THREE.CircleGeometry(radius * 0.59, 28));
  const faceL = new THREE.Mesh(faceGeo, faceMat);
  faceL.rotation.y = Math.PI / 2;
  faceL.position.x = width * 0.5 + 0.008;
  const faceR = new THREE.Mesh(faceGeo, faceMat);
  faceR.rotation.y = -Math.PI / 2;
  faceR.position.x = -width * 0.5 - 0.008;
  g.add(faceL, faceR);

  // Domed hub caps (Lathe/sphere contour)
  const capGeo = trackGeo(new THREE.SphereGeometry(radius * 0.14, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55));
  const capL = new THREE.Mesh(capGeo, darkMat);
  capL.rotation.z = -Math.PI / 2;
  capL.position.x = width * 0.5 + 0.01;
  const capR = new THREE.Mesh(capGeo, darkMat);
  capR.rotation.z = Math.PI / 2;
  capR.position.x = -width * 0.5 - 0.01;
  g.add(capL, capR);

  // Dark recessed wheel barrel
  const barrel = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(radius * 0.45, radius * 0.45, width - 0.02, 16)),
    darkMat
  );
  barrel.rotation.z = Math.PI / 2;
  g.add(barrel);

  return g;
}
