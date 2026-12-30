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
  solveTwoBoneIK,
  type HandActionState,
  type IgnitionPhase,
  type Vec3,
} from '../drivingRealism';
import {
  createBrushedMetalTextureSet,
  createDigitalClusterController,
  createReverseOverlayController,
  type DigitalClusterController,
  type ReverseOverlayController,
} from './digitalCluster';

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
  interactables: Array<{ mesh: THREE.Object3D; action: 'touchscreen' | 'diff' | 'lights' | 'wipers' | 'door' | 'horn' | 'ignition' }>;
  contactShadow: THREE.Mesh;
  setPaintColor: (id: PaintColorId) => void;
  setShowHands: (visible: boolean) => void;
  setMirrorTexture: (slot: 'rear' | 'left' | 'right', texture: THREE.Texture | null) => void;
  setReverseCameraTexture: (texture: THREE.Texture | null, active: boolean, steerAngleRad: number, distanceM: number) => void;
  setCockpitExtras: (extras: {
    handAction: HandActionState;
    indicatorDir: -1 | 0 | 1;
    indicatorBlinkOn: boolean;
    hornHeld: boolean;
    fuelPct: number;
    tempPct: number;
  }) => void;
  updateFromState: (state: VehicleState, clearcoatFlake: boolean, isNightOrFog?: boolean) => void;
  setEnvMap: (envMap: THREE.Texture | null) => void;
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

// Create slim hexagonal LED headlight geometry
function createHexBezelGeometry(w: number, h: number, depth: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  const hw = w * 0.5;
  const hh = h * 0.5;
  const chamfer = w * 0.16;
  s.moveTo(-hw + chamfer, hh);
  s.lineTo(hw - chamfer, hh);
  s.lineTo(hw, 0);
  s.lineTo(hw - chamfer, -hh);
  s.lineTo(-hw + chamfer, -hh);
  s.lineTo(-hw, 0);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.01,
    bevelSegments: 2,
  });
  geo.center();
  return geo;
}

// Create angular trapezoidal fender flare geometry
function createAngularFenderGeo(length: number, height: number, depth: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  const hl = length * 0.5;
  s.moveTo(-hl, 0);
  s.lineTo(-hl + 0.18, height);
  s.lineTo(hl - 0.18, height);
  s.lineTo(hl, 0);
  s.lineTo(hl - 0.12, 0);
  s.lineTo(hl - 0.24, height - 0.12);
  s.lineTo(-hl + 0.24, height - 0.12);
  s.lineTo(-hl + 0.12, 0);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.018,
    bevelSize: 0.014,
    bevelSegments: 2,
  });
  geo.rotateY(Math.PI / 2);
  geo.center();
  return geo;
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
  const skinMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xb9825c, roughness: 0.78, metalness: 0.0, envMapIntensity: 0.0 })
  );
  const sleeveMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x2c3c48, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.0 })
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
  const sideGlassDirtMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.glassDirtAlbedo,
      alphaMap: textures.glassDirtAlpha,
      transparent: true,
      opacity: 0.34,
      roughness: 0.86,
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
      color: 0xa01914,
      emissive: 0xff2b1c,
      emissiveIntensity: 2.3,
      roughness: 0.18,
    })
  );
  const amberMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc27020,
      emissive: 0xd9741a,
      emissiveIntensity: 0.30, // stays well below bloom threshold (1.85) so turn indicators never glow
      roughness: 0.45,
      metalness: 0.0,
      envMapIntensity: 0.0,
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

  // --- EXTERIOR: COMPACT 2-DOOR CHASSIS & BODY ---
  // Heavy boxed ladder frame & floorpan
  const chassisFrame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.5, 0.2, 3.82)), matteCladding);
  chassisFrame.position.set(0, 0.12, -0.02);
  chassisFrame.castShadow = true;
  body.add(chassisFrame);

  const floorPan = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.82, 0.1, 3.54)), matteCladding);
  floorPan.position.set(0, 0.24, -0.08);
  body.add(floorPan);

  // Rocker sills & wide stepped side steps (both sides)
  for (const side of [-1, 1]) {
    const rocker = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.12, 0.18, 1.48)), matteCladding);
    rocker.position.set(side * 0.9, 0.28, 0.12);
    body.add(rocker);

    const stepDeck = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.24, 0.055, 1.42)), matteCladding);
    stepDeck.position.set(side * 1.02, 0.14, 0.12);
    stepDeck.castShadow = true;
    body.add(stepDeck);

    // Step brackets + subtle brushed edge rail
    const stepEdge = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.03, 0.04, 1.4)), brushedTrim);
    stepEdge.position.set(side * 1.13, 0.14, 0.12);
    body.add(stepEdge);

    // Rear fixed quarter body panel (behind the 2 doors!)
    const rearQuarter = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.12, 0.72, 1.24)), bodyPaint);
    rearQuarter.position.set(side * 0.89, 0.66, -1.16);
    rearQuarter.castShadow = true;
    rearQuarter.receiveShadow = true;
    body.add(rearQuarter);

    // Front cowling side strip (ahead of door hinge!)
    const frontCowl = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.12, 0.72, 0.34)), bodyPaint);
    frontCowl.position.set(side * 0.89, 0.66, 0.76);
    frontCowl.castShadow = true;
    body.add(frontCowl);

    // Vertical flat upright A, B, C pillars (sand-coloured hardtop rear greenhouse!)
    const aPillar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.09, 0.76, 0.09)), bodyPaint);
    aPillar.position.set(side * 0.86, 1.32, 0.74);
    aPillar.rotation.x = -0.14;
    aPillar.castShadow = true;
    body.add(aPillar);

    const bPillar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.095, 0.72, 0.11)), hardTopPaint);
    bPillar.position.set(side * 0.87, 1.36, -0.44);
    bPillar.castShadow = true;
    body.add(bPillar);

    const cPillar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.11, 0.72, 0.22)), hardTopPaint);
    cPillar.position.set(side * 0.87, 1.36, -1.68);
    cPillar.castShadow = true;
    body.add(cPillar);

    // Sand-coloured hardtop side window surround bars + rear quarter glass
    const topRail = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.09, 0.1, 1.38)), hardTopPaint);
    topRail.position.set(side * 0.87, 1.67, -1.06);
    body.add(topRail);

    const rearQuarterGlass = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.06, 0.56)), glassMaterial);
    rearQuarterGlass.position.set(side * 0.88, 1.36, -1.06);
    rearQuarterGlass.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    rearQuarterGlass.renderOrder = 2;
    body.add(rearQuarterGlass);

    // Angular Trapezoidal Fender Flares (front & rear wheels)
    const flareGeo = trackGeo(createAngularFenderGeo(1.08, 0.44, 0.25));
    for (const wz of [WHEELBASE * 0.5, -WHEELBASE * 0.5]) {
      const flare = new THREE.Mesh(flareGeo, matteCladding);
      flare.position.set(side * 0.99, 0.38, wz);
      flare.castShadow = true;
      flare.receiveShadow = true;
      body.add(flare);
    }

    // Mud flaps behind rear wheels
    const flap = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.32, 0.34, 0.03)), matteCladding);
    flap.position.set(side * 0.86, 0.04, -WHEELBASE * 0.5 - 0.52);
    body.add(flap);

    // Exposed hood latches (classic expedition cue)
    const latch = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.04, 0.11, 0.05)), matteCladding);
    latch.position.set(side * 0.86, 0.88, 1.72);
    body.add(latch);
  }

  // --- SHORT BONNET (HOOD) & WIDE FLAT FRONT ---
  const hoodBase = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.74, 0.56, 1.06)), bodyPaint);
  hoodBase.position.set(0, 0.66, 1.34);
  hoodBase.castShadow = true;
  hoodBase.receiveShadow = true;
  body.add(hoodBase);

  // Subtle beveled power dome + cooling vents
  const powerDome = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.84, 0.075, 0.82)), bodyPaint);
  powerDome.position.set(0, 0.97, 1.32);
  powerDome.castShadow = true;
  body.add(powerDome);
  const hoodVent = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.68, 0.04, 0.09)), matteCladding);
  hoodVent.position.set(0, 1.002, 1.66);
  body.add(hoodVent);

  // Wide flat front fascia (original design!)
  const fascia = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.86, 0.58, 0.14)), bodyPaint);
  fascia.position.set(0, 0.66, 1.88);
  fascia.castShadow = true;
  body.add(fascia);

  // Horizontal Mesh Grille (NO vertical bars, NO logos or badges!)
  const grilleRecess = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.06, 0.34, 0.05)), grilleMeshMat);
  grilleRecess.position.set(0, 0.67, 1.94);
  body.add(grilleRecess);

  const grilleFrame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.12, 0.032, 0.07)), matteCladding);
  const gfTop = grilleFrame.clone();
  gfTop.position.set(0, 0.845, 1.95);
  const gfBot = grilleFrame.clone();
  gfBot.position.set(0, 0.495, 1.95);
  body.add(gfTop, gfBot);

  // 4 sleek horizontal slats across the dark mesh grille
  for (let i = 0; i < 4; i++) {
    const slat = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.02, 0.022, 0.035)), darkMetal);
    slat.position.set(0, 0.56 + i * 0.074, 1.965);
    body.add(slat);
  }

  // Slim Hexagonal LED Headlights (distinct original signature!)
  const hexBezelGeo = trackGeo(createHexBezelGeometry(0.32, 0.155, 0.05));
  const hexInnerGeo = trackGeo(createHexBezelGeometry(0.255, 0.105, 0.04));
  for (const side of [-1, 1]) {
    const bezel = new THREE.Mesh(hexBezelGeo, darkMetal);
    bezel.position.set(side * 0.72, 0.7, 1.96);
    body.add(bezel);

    const ledStrip = new THREE.Mesh(hexInnerGeo, headlightBulbs);
    ledStrip.position.set(side * 0.72, 0.7, 1.978);
    body.add(ledStrip);

    // Amber turn marker tucked cleanly below hex light
    const turn = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.22, 0.045, 0.04)), amberMat);
    turn.position.set(side * 0.72, 0.555, 1.965);
    body.add(turn);

    // Rear crisp vertical LED taillight cluster
    const tailHousing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.145, 0.34, 0.07)), matteCladding);
    tailHousing.position.set(side * 0.78, 0.72, -1.8);
    body.add(tailHousing);
    const tailLed = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.09, 0.27, 0.03)), taillightMat);
    tailLed.position.set(side * 0.78, 0.72, -1.838);
    body.add(tailLed);
  }

  // High-clearance Rugged Front Bumper + Skid Plate + Winch Fairlead + Shackles
  const frontBumper = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.94, 0.24, 0.28)), matteCladding);
  frontBumper.position.set(0, 0.3, 2.01);
  frontBumper.castShadow = true;
  body.add(frontBumper);
  const skidPlate = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.86, 0.06, 0.42)), brushedTrim);
  skidPlate.position.set(0, 0.14, 1.92);
  skidPlate.rotation.x = -0.35;
  body.add(skidPlate);
  const winchFairlead = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.32, 0.09, 0.05)), brushedTrim);
  winchFairlead.position.set(0, 0.3, 2.15);
  body.add(winchFairlead);
  for (const side of [-1, 1]) {
    const shackle = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.065, 0.1, 0.09)), orangeStitchMat);
    shackle.position.set(side * 0.56, 0.26, 2.16);
    body.add(shackle);
  }

  // Rear Tailgate + Rear Bumper + Vertical Tail-Mounted Spare Wheel (Bronze 8-hole!)
  const tailgate = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.78, 0.72, 0.1)), bodyPaint);
  tailgate.position.set(0, 0.66, -1.78);
  tailgate.castShadow = true;
  body.add(tailgate);

  const rearBumper = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.94, 0.24, 0.24)), matteCladding);
  rearBumper.position.set(0, 0.28, -1.89);
  rearBumper.castShadow = true;
  body.add(rearBumper);

  const rearGlass = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.56, 0.56)), glassMaterial);
  rearGlass.position.set(0, 1.36, -1.78);
  rearGlass.rotation.y = Math.PI;
  rearGlass.renderOrder = 2;
  body.add(rearGlass);

  const spareMount = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.28, 0.24, 0.16)), matteCladding);
  spareMount.position.set(0, 0.86, -1.86);
  body.add(spareMount);

  const spareWheel = createBronze8HoleWheel(trackGeo, tyreMat, bronzeWheelMat, wheelFaceMat, matteCladding, 0.42, 0.26);
  spareWheel.rotation.set(0, Math.PI / 2, 0);
  spareWheel.position.set(0, 0.9, -2.01);
  body.add(spareWheel);

  // Safari Snorkel (left A-pillar +X side)
  const snorkelRiser = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.05, 0.056, 0.86, 12)), matteCladding);
  snorkelRiser.position.set(0.95, 1.31, 0.74);
  snorkelRiser.rotation.x = -0.14;
  body.add(snorkelRiser);
  const snorkelRun = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.085, 0.09, 0.58)), matteCladding);
  snorkelRun.position.set(0.94, 0.95, 1.04);
  body.add(snorkelRun);
  const snorkelHead = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.115, 0.13, 0.15)), matteCladding);
  snorkelHead.position.set(0.95, 1.74, 0.69);
  body.add(snorkelHead);

  // Sand-Coloured Hard Top Roof + Roof Rack + Expedition Cargo
  const roof = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.84, 0.1, 2.54)), hardTopPaint);
  roof.position.set(0, 1.72, -0.52);
  roof.castShadow = true;
  roof.receiveShadow = true;
  body.add(roof);

  // Compact roof drip lip
  const roofHeader = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.84, 0.08, 0.1)), bodyPaint);
  roofHeader.position.set(0, 1.7, 0.7);
  body.add(roofHeader);

  // Expedition Roof Rack
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.05, 0.07, 2.18)), matteCladding);
    rail.position.set(side * 0.75, 1.83, -0.58);
    body.add(rail);
  }
  for (let i = 0; i < 4; i++) {
    const bar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.54, 0.04, 0.06)), matteCladding);
    bar.position.set(0, 1.82, -1.48 + i * 0.62);
    body.add(bar);
  }
  const cargoBox = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.76, 0.2, 0.56)), darkMetal);
  cargoBox.position.set(-0.26, 1.93, -1.06);
  cargoBox.castShadow = true;
  body.add(cargoBox);
  const orangeBoards = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.32, 0.06, 0.98)), orangeStitchMat);
  orangeBoards.position.set(0.46, 1.87, -0.82);
  body.add(orangeBoards);

  // Rear Exhaust Tip
  const exhaustPipe = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.042, 0.042, 0.42, 10)), brushedTrim);
  exhaustPipe.rotation.x = Math.PI / 2;
  exhaustPipe.position.set(-0.54, 0.15, -1.88);
  body.add(exhaustPipe);
  const exhaustTip = new THREE.Object3D();
  exhaustTip.position.set(-0.54, 0.15, -2.1);
  body.add(exhaustTip);

  // Flat Upright Windshield + Animated Horizontal Wipers
  const windshield = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.62, 0.68)), glassMaterial);
  windshield.position.set(0, 1.32, 0.76);
  windshield.rotation.x = -0.14;
  windshield.renderOrder = 3;
  body.add(windshield);

  const wiperLeft = new THREE.Group();
  wiperLeft.position.set(0.46, 1.0, 0.84);
  wiperLeft.rotation.x = -0.14;
  const armL = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.32, 0.02, 0.02)), matteCladding);
  armL.position.set(-0.16, 0.014, 0.02);
  const bladeL = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.44, 0.024, 0.026)), matteCladding);
  bladeL.position.set(-0.3, 0.026, 0.025);
  wiperLeft.add(armL, bladeL);
  body.add(wiperLeft);

  const wiperRight = new THREE.Group();
  wiperRight.position.set(-0.18, 1.0, 0.84);
  wiperRight.rotation.x = -0.14;
  wiperRight.add(armL.clone(), bladeL.clone());
  body.add(wiperRight);

  // --- TWO ANIMATED HINGING DOORS (with detailed interior door panels, handles, speakers, orange stitching, wing mirrors!) ---
  const createDoor = (side: number): { pivot: THREE.Group; mirrorGlass: THREE.Mesh; intHandle: THREE.Mesh } => {
    // Hinge sits at the front A-pillar edge (z = +0.58)
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.89, 0.66, 0.58);

    // Outer painted door skin (extends backward -1.04 along -Z from hinge)
    const outerSkin = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.06, 0.72, 1.04)), bodyPaint);
    outerSkin.position.set(side * 0.01, 0, -0.52);
    outerSkin.castShadow = true;
    outerSkin.receiveShadow = true;
    pivot.add(outerSkin);

    // Exterior door handle
    const extHandle = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.045, 0.048, 0.16)), matteCladding);
    extHandle.position.set(side * 0.052, 0.2, -0.84);
    pivot.add(extHandle);

    // Door upper window frame + glass
    const winPostRear = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.06, 0.7, 0.075)), matteCladding);
    winPostRear.position.set(side * -0.01, 0.69, -0.99);
    const winTop = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.06, 0.07, 1.0)), matteCladding);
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
    const card = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.055, 0.66, 0.98)), doorCardMat);
    card.position.set(-side * 0.032, 0, -0.52);
    pivot.add(card);

    // Molded armrest pad + orange contrast stitch stripe
    const armrest = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.09, 0.075, 0.62)), seatLeather);
    armrest.position.set(-side * 0.075, 0.08, -0.56);
    pivot.add(armrest);
    const armStitch = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.02, 0.012, 0.58)), orangeStitchMat);
    armStitch.position.set(-side * 0.118, 0.12, -0.56);
    pivot.add(armStitch);

    // Interior brushed door pull handle
    const intHandle = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.03, 0.045, 0.14)), brushedTrim);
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

    // Wing Mirror mounted on door (swings cleanly with door, live reflection plane!)
    const mArm = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.22, 0.04, 0.05)), matteCladding);
    mArm.position.set(side * 0.14, 0.39, -0.16);
    const mShell = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.15, 0.21, 0.08)), matteCladding);
    mShell.position.set(side * 0.26, 0.41, -0.16);
    mShell.castShadow = true;
    const mGlassGeo = trackGeo(flipPlaneGeometryU(new THREE.PlaneGeometry(0.128, 0.184)));
    const mGlass = new THREE.Mesh(mGlassGeo, side > 0 ? liveMirrorLeftMat : liveMirrorRightMat);
    mGlass.position.set(side * 0.26, 0.41, -0.205);
    mGlass.rotation.y = Math.PI;
    pivot.add(mArm, mShell, mGlass);

    // Merge static door panel meshes by material while keeping glass/mirror intact
    mergeStaticChildMeshes(pivot, new Set([doorGlass, doorGlassDirt, mGlass, intHandle]), trackGeo);

    return { pivot, mirrorGlass: mGlass, intHandle };
  };
  const doorLeft = createDoor(1);
  const doorRight = createDoor(-1);
  const doorLeftPivot = doorLeft.pivot;
  const doorRightPivot = doorRight.pivot;
  body.add(doorLeftPivot, doorRightPivot);

  // --- RIGHT-HAND-DRIVE DETAILED COCKPIT INTERIOR (driver at x = -0.44) ---
  // Flat upright stitched-leather dashboard + brushed metal lower trim + subtle amber ambient strip
  const dashboard = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.66, 0.36, 0.42)), dashMat);
  dashboard.position.set(0, 0.85, 0.56);
  body.add(dashboard);

  const dashStitchLine = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.62, 0.007, 0.012)), stitchBandMat);
  dashStitchLine.position.set(0, 1.031, 0.351);
  body.add(dashStitchLine);

  const dashMetalTrim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.62, 0.022, 0.014)), brushedTrim);
  dashMetalTrim.position.set(0, 0.865, 0.348);
  body.add(dashMetalTrim);

  const dashAmbientStrip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.56, 0.008, 0.01)), ambientLightStripMat);
  dashAmbientStrip.position.set(0, 0.848, 0.347);
  body.add(dashAmbientStrip);

  // Subtle warm interior cockpit ambient point light (soft footwell/console illumination, never washes windshield)
  const cabinAmbientLight = new THREE.PointLight(0xffb45c, 0.38, 2.2, 2.0);
  cabinAmbientLight.position.set(-0.08, 0.92, 0.16);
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
  const dashScreen = createDashScreenController();
  const reverseOverlay = createReverseOverlayController();
  const screenMat = trackMat(new THREE.MeshBasicMaterial({ map: dashScreen.texture }));
  const screenBezel = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.326, 0.194, 0.032)), brushedTrim);
  screenBezel.position.set(0.03, 1.19, 0.452);
  body.add(screenBezel);
  const screenInnerFrame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.312, 0.18, 0.034)), matteCladding);
  screenInnerFrame.position.set(0.03, 1.19, 0.45);
  body.add(screenInnerFrame);
  const screenMesh = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(0.295, 0.165)),
    screenMat
  );
  screenMesh.position.set(0.03, 1.19, 0.431);
  screenMesh.rotation.y = Math.PI;
  body.add(screenMesh);

  const reverseOverlayMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: reverseOverlay.texture,
      transparent: true,
      depthWrite: false,
    })
  );
  const reverseOverlayMesh = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(0.295, 0.165)),
    reverseOverlayMat
  );
  reverseOverlayMesh.position.set(0.03, 1.19, 0.4295);
  reverseOverlayMesh.rotation.y = Math.PI;
  reverseOverlayMesh.visible = false;
  reverseOverlayMesh.renderOrder = 5;
  body.add(reverseOverlayMesh);

  // Sharp High-Resolution Widescreen Digital Instrument Cluster (1024x384 OLED)
  const clusterHood = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.58, 0.245, 0.165)), dashMat);
  clusterHood.position.set(-0.44, 1.19, 0.545);
  body.add(clusterHood);
  const clusterStitch = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.56, 0.006, 0.012)), stitchBandMat);
  clusterStitch.position.set(-0.44, 1.314, 0.464);
  body.add(clusterStitch);
  const clusterMetalSurround = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.548, 0.214, 0.016)), brushedTrim);
  clusterMetalSurround.position.set(-0.44, 1.19, 0.461);
  body.add(clusterMetalSurround);

  const digitalCluster = createDigitalClusterController(isSoftwareGl ? 1 : 4);
  const digitalClusterMat = trackMat(new THREE.MeshBasicMaterial({ map: digitalCluster.texture }));
  const digitalClusterMesh = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(0.528, 0.198)),
    digitalClusterMat
  );
  digitalClusterMesh.position.set(-0.44, 1.19, 0.451);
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
  const rvmBody = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.268, 0.088, 0.038)), matteCladding);
  rvmBody.position.set(0, 1.54, 0.55);
  const rvmGlassGeo = trackGeo(flipPlaneGeometryU(new THREE.PlaneGeometry(0.244, 0.068)));
  const rvmGlass = new THREE.Mesh(rvmGlassGeo, liveMirrorRearMat);
  rvmGlass.position.set(0, 1.54, 0.529);
  rvmGlass.rotation.y = Math.PI;
  body.add(rvmStem, rvmBody, rvmGlass);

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

  // Realistic Driver Arms with Analytical 2-Bone IK (parented to body so hands move independently!)
  // Visible while driving; hidden cleanly inside Showroom Sit Inside view.
  const driverHands = new THREE.Group();
  const ARM_UPPER_LEN = 0.34;
  const ARM_LOWER_LEN = 0.31;
  const leftShoulder: Vec3 = { x: -0.23, y: 1.02, z: -0.34 };  // driver's left (+X, near console/gear knob)
  const rightShoulder: Vec3 = { x: -0.65, y: 1.02, z: -0.34 }; // driver's right (-X, near door/ignition key)
  const leftPoleHint: Vec3 = { x: -0.02, y: 0.72, z: -0.10 };
  const rightPoleHint: Vec3 = { x: -0.86, y: 0.72, z: -0.10 };

  interface ArmMeshes {
    upper: THREE.Mesh;
    elbow: THREE.Mesh;
    lower: THREE.Mesh;
    hand: THREE.Group;
  }
  const createArmMeshes = (): ArmMeshes => {
    const upper = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.044, 0.049, ARM_UPPER_LEN, 12)), sleeveMat);
    const elbow = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.044, 12, 10)), sleeveMat);
    const lower = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.028, 0.039, ARM_LOWER_LEN, 12)), skinMat);
    const hand = new THREE.Group();
    const palm = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.056, 0.064, 0.046)), skinMat);
    const knuckles = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.032, 10, 8)), skinMat);
    knuckles.scale.set(0.95, 1.05, 0.8);
    knuckles.position.set(0, 0, 0.02);
    const wristJoin = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.026, 0.029, 0.036, 10)), skinMat);
    wristJoin.rotation.x = Math.PI / 2;
    wristJoin.position.set(0, 0, -0.028);
    hand.add(palm, knuckles, wristJoin);
    driverHands.add(upper, elbow, lower, hand);
    return { upper, elbow, lower, hand };
  };
  const leftArm = createArmMeshes();
  const rightArm = createArmMeshes();
  body.add(driverHands);

  const _ikUp = new THREE.Vector3(0, 1, 0);
  const _ikA = new THREE.Vector3();
  const _ikB = new THREE.Vector3();
  const _ikDir = new THREE.Vector3();
  const _ikMid = new THREE.Vector3();
  const _gearKnobPos = new THREE.Vector3();
  const _transferKnobPos = new THREE.Vector3();
  const _keyGripPos = new THREE.Vector3();
  const _doorHandlePos = new THREE.Vector3();
  const _lightStalkPos = new THREE.Vector3();
  const _wiperStalkPos = new THREE.Vector3();
  const _hornPadPos = new THREE.Vector3(-0.44, 0.96, 0.095);
  const _diffSwitchPos = new THREE.Vector3(0.03, 0.725, 0.305);
  const _touchscreenPos = new THREE.Vector3(0.03, 1.165, 0.39);

  const placeArmSegment = (mesh: THREE.Mesh, start: Vec3, end: Vec3) => {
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

  const applyArmIK = (arm: ArmMeshes, shoulder: Vec3, target: Vec3, poleHint: Vec3) => {
    const res = solveTwoBoneIK(shoulder, target, poleHint, ARM_UPPER_LEN, ARM_LOWER_LEN);
    placeArmSegment(arm.upper, shoulder, res.elbow);
    arm.elbow.position.set(res.elbow.x, res.elbow.y, res.elbow.z);
    placeArmSegment(arm.lower, res.elbow, res.hand);
    arm.hand.position.set(res.hand.x, res.hand.y, res.hand.z);
    _ikA.set(res.elbow.x, res.elbow.y, res.elbow.z);
    _ikB.set(res.hand.x, res.hand.y, res.hand.z);
    _ikDir.subVectors(_ikB, _ikA).normalize();
    arm.hand.lookAt(_ikB.x + _ikDir.x * 0.2, _ikB.y + _ikDir.y * 0.2, _ikB.z + _ikDir.z * 0.2);
  };

  // Headlight Volumetric Light Cones + Real SpotLights
  const headlightBeams = new THREE.Group();
  const coneGeo = trackGeo(new THREE.ConeGeometry(2.5, 14, 18, 1, true));
  const coneMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xffe9bf,
      transparent: true,
      opacity: 0.068,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  const headlightSpots: THREE.SpotLight[] = [];
  for (const side of [-1, 1]) {
    const beam = new THREE.Mesh(coneGeo, coneMat);
    beam.rotation.x = -Math.PI / 2 - 0.1;
    beam.position.set(side * 0.72, 0.52, 9.4);
    beam.visible = false;
    headlightBeams.add(beam);

    const spot = new THREE.SpotLight(0xffe7b8, 3.0, 42, Math.PI * 0.22, 0.55, 1.5);
    spot.position.set(side * 0.72, 0.72, 2.0);
    spot.target.position.set(side * 0.72, 0.0, 22);
    headlightBeams.add(spot, spot.target);
    headlightSpots.push(spot);
  }
  body.add(headlightBeams);

  // Camera anchors (positioned at driver eyes IN FRONT of headrest at z = -0.42 so zero clipping!)
  const cockpitCameraAnchor = new THREE.Object3D();
  cockpitCameraAnchor.position.set(-0.40, 1.375, -0.26);
  body.add(cockpitCameraAnchor);

  const chaseCameraAnchor = new THREE.Object3D();
  chaseCameraAnchor.position.set(0, 2.55, -6.2);
  root.add(chaseCameraAnchor);

  // --- 4 ARTICULATED SUSPENSION WHEELS (Chunky A/T Tyres + Bronze 8-Hole Wheels!) ---
  const wheelCoords = [
    { x: TRACK_WIDTH * 0.5, z: WHEELBASE * 0.5 },   // FL
    { x: -TRACK_WIDTH * 0.5, z: WHEELBASE * 0.5 },  // FR
    { x: TRACK_WIDTH * 0.5, z: -WHEELBASE * 0.5 },  // RL
    { x: -TRACK_WIDTH * 0.5, z: -WHEELBASE * 0.5 }, // RR
  ];
  const wheels: Array<{ pivot: THREE.Group; spin: THREE.Group }> = [];
  for (let i = 0; i < 4; i++) {
    const pivot = new THREE.Group();
    pivot.position.set(wheelCoords[i].x, 0, wheelCoords[i].z);
    const spin = createBronze8HoleWheel(trackGeo, tyreMat, bronzeWheelMat, wheelFaceMat, matteCladding, WHEEL_RADIUS, 0.31);
    pivot.add(spin);
    root.add(pivot);
    wheels.push({ pivot, spin });
  }

  // --- LOSSLESS STATIC MESH MERGING (collapses ~85 static chassis/interior meshes into ~10 draw calls!) ---
  const bodyMergeExclusions = new Set<THREE.Object3D>([
    screenMesh,
    reverseOverlayMesh,
    digitalClusterMesh,
    rvmGlass,
    diffSwitchCap,
    dashAmbientStrip,
  ]);
  mergeStaticChildMeshes(body, bodyMergeExclusions, trackGeo);

  let cockpitExtras = {
    handAction: null as HandActionState | null,
    indicatorDir: 0 as -1 | 0 | 1,
    indicatorBlinkOn: false,
    hornHeld: false,
    fuelPct: 0.78,
    tempPct: 0.25,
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
    cockpitExtras = extras;
  };

  const setPaintColor = (id: PaintColorId) => {
    const spec = PAINT_COLORS.find((p) => p.id === id) ?? PAINT_COLORS[0];
    bodyPaint.color.setHex(spec.bodyHex);
    hardTopPaint.color.setHex(spec.roofHex);
  };

  const setShowHands = (visible: boolean) => {
    driverHands.visible = visible;
  };

  const updateFromState = (state: VehicleState, clearcoatFlake: boolean, isNightOrFog = false) => {
    root.position.set(state.x, state.y, state.z);
    root.rotation.set(0, state.heading, 0);

    body.rotation.order = 'YXZ';
    body.rotation.set(state.pitch, 0, -state.roll);

    bodyPaint.clearcoatNormalScale.set(clearcoatFlake ? 0.18 : 0, clearcoatFlake ? 0.18 : 0);

    // 4-wheel suspension travel + steer + spin
    const mapIdx = [1, 0, 3, 2];
    for (let i = 0; i < 4; i++) {
      const ws = state.wheels[mapIdx[i]];
      const wp = wheels[i];
      const yOffset = -0.18 + (ws.compression - 0.35) * 0.24;
      wp.pivot.position.y = THREE.MathUtils.clamp(yOffset, -0.32, 0.04);
      wp.pivot.rotation.y = i < 2 ? state.steerAngle : 0;
      wp.spin.rotation.x = ws.spinAngle;
    }

    contactShadow.position.y = -0.605;

    // Animated steering wheel (±1.5 turns each side) & subtle horn pad press
    steeringWheel.rotation.z = -state.steeringWheelAngle;
    hornPad.position.z = cockpitExtras.hornHeld ? -0.017 : -0.024;
    hornRing.position.z = cockpitExtras.hornHeld ? -0.024 : -0.031;

    // Stalks & diff switch indicator LED
    lightStalk.rotation.x = state.headlights ? -0.22 : 0;
    wiperStalk.rotation.x = state.wipers ? 0.24 : 0;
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

    // Route LEFT hand (gear, wipers, transfer, diff, touchscreen) & RIGHT hand (ignition, horn, lights, door)
    let leftTarget: Vec3 = grips.left;
    let rightTarget: Vec3 = grips.right;

    const ha = cockpitExtras.handAction;
    if (state.shiftHandBlend > 0.005) {
      const b = THREE.MathUtils.clamp(state.shiftHandBlend, 0, 1);
      leftTarget = {
        x: THREE.MathUtils.lerp(grips.left.x, _gearKnobPos.x, b),
        y: THREE.MathUtils.lerp(grips.left.y, _gearKnobPos.y + 0.035, b),
        z: THREE.MathUtils.lerp(grips.left.z, _gearKnobPos.z - 0.025, b),
      };
    } else if (ha && ha.hand === 'left' && ha.blend > 0.005) {
      const b = THREE.MathUtils.clamp(ha.blend, 0, 1);
      const goal =
        ha.type === 'wipers'
          ? _wiperStalkPos
          : ha.type === 'transfer'
          ? _transferKnobPos
          : ha.type === 'diff'
          ? _diffSwitchPos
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
      const goal =
        ha.type === 'horn'
          ? _hornPadPos
          : ha.type === 'lights'
          ? _lightStalkPos
          : ha.type === 'door'
          ? _doorHandlePos
          : _keyGripPos;
      rightTarget = {
        x: THREE.MathUtils.lerp(grips.right.x, goal.x, b),
        y: THREE.MathUtils.lerp(grips.right.y, goal.y, b),
        z: THREE.MathUtils.lerp(grips.right.z, goal.z, b),
      };
    } else if (state.ignitionHandBlend > 0.005) {
      const b = THREE.MathUtils.clamp(state.ignitionHandBlend, 0, 1);
      rightTarget = {
        x: THREE.MathUtils.lerp(grips.right.x, _keyGripPos.x, b),
        y: THREE.MathUtils.lerp(grips.right.y, _keyGripPos.y, b),
        z: THREE.MathUtils.lerp(grips.right.z, _keyGripPos.z, b),
      };
    }

    applyArmIK(leftArm, leftShoulder, leftTarget, leftPoleHint);
    applyArmIK(rightArm, rightShoulder, rightTarget, rightPoleHint);

    // Doors swing outward smoothly around front hinges
    doorLeftPivot.rotation.y = -state.doorAngle;
    doorRightPivot.rotation.y = state.doorAngle;

    // Wipers sweep cleanly across windshield
    const wSweep = state.wipers ? Math.abs(Math.sin(state.wiperPhase)) * 1.15 : 0;
    wiperLeft.rotation.z = -wSweep;
    wiperRight.rotation.z = -wSweep;

    // Headlights, brake taillights & subtle interior ambient light
    headlightBeams.visible = state.headlights;
    headlightBulbs.emissiveIntensity = state.headlights ? (isNightOrFog ? 4.4 : 2.9) : 0.08;
    taillightMat.emissiveIntensity = state.brakeSmoothed > 0.2 ? 3.8 : state.headlights ? 1.4 : 0.15;

    const ignitionPowered = state.ignitionPhase !== 'off';
    ambientLightStripMat.emissiveIntensity = ignitionPowered ? (state.headlights ? 0.95 : 0.58) : 0.08;
    cabinAmbientLight.intensity = ignitionPowered ? (state.headlights ? 0.48 : 0.28) : 0.05;

    // Sharp 1024x384 digital OLED cluster
    digitalCluster.update({
      speedKmh: state.speedKmh,
      rpm: state.rpm,
      gear: state.gear,
      fuelPct: cockpitExtras.fuelPct,
      tempPct: cockpitExtras.tempPct,
      lowRange: state.lowRange,
      diffLock: diffOn,
      headlights: state.headlights,
      handbrake: state.handbrakeSmoothed > 0.2,
      doorsOpen: state.doorsOpen,
      indicatorDir: cockpitExtras.indicatorDir,
      indicatorBlinkOn: cockpitExtras.indicatorBlinkOn,
      warningLampsOn: state.warningLampsOn,
      needleSweep: state.needleSweep,
      ignitionPhase: state.ignitionPhase,
      altitudeM: getAltitudeMeters(state.y),
    });

    // Live central touchscreen (reverse camera feed in R, compass/inclinometer otherwise)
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
    ],
    contactShadow,
    setPaintColor,
    setShowHands,
    setMirrorTexture,
    setReverseCameraTexture,
    setCockpitExtras,
    updateFromState,
    setEnvMap,
    dispose: () => {
      dashScreen.dispose();
      midScreen.dispose();
      digitalCluster.dispose();
      reverseOverlay.dispose();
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

  // Chunky all-terrain tyre carcass
  const tyre = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(radius, radius, width, 28)),
    tyreMat
  );
  tyre.rotation.z = Math.PI / 2;
  tyre.castShadow = true;
  tyre.receiveShadow = true;
  g.add(tyre);

  // Subtle shoulder sidewall lug ring
  const rimOuter = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(radius * 0.6, radius * 0.6, width + 0.015, 22)),
    bronzeMat
  );
  rimOuter.rotation.z = Math.PI / 2;
  g.add(rimOuter);

  // Crisp bronze 8-hole wheel face discs on both outer & inner sides
  const faceGeo = trackGeo(new THREE.CircleGeometry(radius * 0.59, 28));
  const faceL = new THREE.Mesh(faceGeo, faceMat);
  faceL.rotation.y = Math.PI / 2;
  faceL.position.x = width * 0.5 + 0.009;
  const faceR = new THREE.Mesh(faceGeo, faceMat);
  faceR.rotation.y = -Math.PI / 2;
  faceR.position.x = -width * 0.5 - 0.009;
  g.add(faceL, faceR);

  // Dark recessed wheel barrel
  const barrel = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(radius * 0.45, radius * 0.45, width - 0.02, 16)),
    darkMat
  );
  barrel.rotation.z = Math.PI / 2;
  g.add(barrel);

  return g;
}
