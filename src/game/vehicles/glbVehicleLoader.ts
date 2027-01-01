import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  TRACK_WIDTH,
  WHEELBASE,
  WHEEL_RADIUS,
  type VehicleState,
} from '../physics';
import { PAINT_COLORS, type PaintColorId } from '../settings';
import type { ProceduralTextureLibrary } from '../textures';
import { createCompact4x4, type VehicleRig } from './compact4x4';

export type NodeMaterialRole =
  | 'remove_brand'
  | 'plate'
  | 'chrome'
  | 'glass'
  | 'mirror'
  | 'headlight'
  | 'taillight'
  | 'tyre'
  | 'rim'
  | 'seat'
  | 'hardtop'
  | 'plastic'
  | 'paint';

export type WheelSlot = 'fl' | 'fr' | 'rl' | 'rr' | 'spare';

// Matches brand logos/badges including "LOGO UAZ" and "UAZ-2924 50 year" anniversary badges
// while intentionally NOT matching structural body nodes like "UAZ_2924_Body" or "uaz_chassis".
const BRAND_PATTERN =
  /\b(logo|badge|emblem|brand|wordmark|lettering|monogram|insignia|decal|plate[_ -]?text|mahindra|thar|jeep|suzuki|jimny|wrangler|anniversary)\b|(logo|badge|emblem|brand|mahindra|thar|jeep|plate_text|50[\s_-]?year|logo[\s_-]?uaz|uaz[\s_-]?logo|uaz[\s_-]?2924.*(badge|logo|emblem|decal|text|50|year))/i;

const LICENSE_PLATE_PATTERN =
  /(number[\s_-]?plate|number[\s_-]?10|license[\s_-]?plate|reg[\s_-]?plate|gosnomer|\bplate\b)/i;

const GAUGE_CLUSTER_TEX_PATTERN =
  /(screenshot|topdetal|dashboard[\s_-]?meter|gauge[\s_-]?face|speedo[\s_-]?tex|cluster[\s_-]?img)/i;

export function classifyVehicleNodeName(rawName: string): NodeMaterialRole {
  const n = rawName.toLowerCase();
  if (BRAND_PATTERN.test(n)) return 'remove_brand';
  if (LICENSE_PLATE_PATTERN.test(n) && !/plate[_ -]?text|skid[\s_-]?plate|number[\s_-]?bracket/i.test(n)) {
    return 'plate';
  }
  if (/mirror/.test(n) && /glass|lens|face/.test(n)) return 'mirror';
  if (/chrome|chromed|stainless|nickel|exhaust[\s_-]?tip/.test(n)) return 'chrome';
  if (/head[\s_-]?light|drl|fog[\s_-]?lamp|lamp[\s_-]?front|^light$/i.test(n)) return 'headlight';
  if (/tail[\s_-]?light|brake[\s_-]?light|rear[\s_-]?lamp|stop[\s_-]?lamp/.test(n)) return 'taillight';
  if (/glass|window|windshield|windscreen|glazing/.test(n)) return 'glass';
  if (/tyre|tire|rubber|tread|sidewall/.test(n)) return 'tyre';
  if (/rim|alloy|hub|brake[\s_-]?disc|caliper|lug|wheel[\s_-]?nut|spoke/.test(n)) return 'rim';
  if (/seat|fabric|cloth|upholster|leather|cushion|headrest|bolster|bench/.test(n)) return 'seat';
  if (/hard[\s_-]?top|roof[\s_-]?panel|canopy/.test(n)) return 'hardtop';
  if (
    /plastic|trim|bumper|fender|flare|grille|grill|snorkel|rack|step|running[\s_-]?board|mud[\s_-]?flap|dash|console|vent|door[\s_-]?card|pillar|wiper|handle|cladding|chassis|frame|undercarriage|arch|skirt|seal|gasket/.test(
      n
    )
  ) {
    return 'plastic';
  }
  return 'paint';
}

export function isLicensePlateName(rawName: string, materialName = ''): boolean {
  const combined = `${rawName} ${materialName}`.toLowerCase();
  if (/skid[\s_-]?plate|plate[_ -]?text/i.test(combined)) return false;
  return LICENSE_PLATE_PATTERN.test(combined);
}

export function isGaugeClusterTextureName(rawName: string): boolean {
  return GAUGE_CLUSTER_TEX_PATTERN.test(rawName.toLowerCase());
}

export function detectWheelSlotFromName(rawName: string): WheelSlot | 'generic' | null {
  const n = rawName.toLowerCase();
  if (!/(wheel|tyre|tire|rim|alloy)/.test(n)) return null;
  if (/spare|rear[_ -]?mount|tail/.test(n)) return 'spare';
  const front = /(front|\bfl\b|\bfr\b|[_-]fl[_-]?|[_-]fr[_-]?)/.test(n);
  const rear = /(rear|back|\brl\b|\brr\b|[_-]rl[_-]?|[_-]rr[_-]?)/.test(n);
  const left = /(left|\bfl\b|\brl\b|[_-]l[_-]?|[_-]fl|[_-]rl)/.test(n);
  const right = /(right|\bfr\b|\brr\b|[_-]r[_-]?|[_-]fr|[_-]rr)/.test(n);
  if (front && left) return 'fl';
  if (front && right) return 'fr';
  if (rear && left) return 'rl';
  if (rear && right) return 'rr';
  return 'generic';
}

export function detectDoorSideFromName(rawName: string): 'left' | 'right' | null {
  const n = rawName.toLowerCase();
  if (!/door/.test(n)) return null;
  if (/(card|panel|handle|hinge|glass|window|mirror|seal|lock|knob|rear|back|tailgate|cargo|trunk)/.test(n)) {
    return null;
  }
  if (/(left|\bfl\b|[_-]l[_-]?|driver[_-]?l|pass.*l)/.test(n)) return 'left';
  if (/(right|\bfr\b|[_-]r[_-]?|driver[_-]?r)/.test(n)) return 'right';
  return null;
}

export function isWiperName(rawName: string): boolean {
  const n = rawName.toLowerCase();
  return /wiper/.test(n) && !/(motor|washer|fluid|switch|stalk)/.test(n);
}

export function isSteeringWheelName(rawName: string): boolean {
  const n = rawName.toLowerCase();
  return /steer(ing)?[\s_-]?(wheel|rim|hub)?/.test(n) && !/column|shaft|box|rack/.test(n);
}

export function isGearLeverName(rawName: string): boolean {
  const n = rawName.toLowerCase();
  return /(gear|shift(er)?)[\s_-]?(lever|stick|knob|boot)?/.test(n) && !/box|ratio|case/.test(n);
}

export function computeFitTransform(size: { x: number; y: number; z: number }): {
  rotateY: number;
  scale: number;
} {
  // Orient the longest horizontal axis forward along +Z
  const rotateY = size.x > size.z * 1.08 ? Math.PI / 2 : 0;
  const rawLength = rotateY === 0 ? size.z : size.x;
  const targetLength = WHEELBASE * 1.58; // ~3.98m compact 2-door 4x4 wheelbase target
  const scale = rawLength > 0.001 ? targetLength / rawLength : 1;
  return { rotateY, scale };
}

/**
 * Generates a crisp embossed license plate texture displaying "OFF ROAD".
 * `flipX = true` compensates for mirrored UVs like the UAZ Number_10 plate texture.
 */
export function createOffRoadPlateTexture(flipX = true): THREE.CanvasTexture {
  const W = 512;
  const H = 128;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;

  if (flipX) {
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }

  // Brushed off-white aluminum backing
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#f4f5f1');
  bg.addColorStop(1, '#dfe3dc');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Outer black pressed bezel border
  ctx.strokeStyle = '#181b1a';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.roundRect(7, 7, W - 14, H - 14, 14);
  ctx.stroke();

  // Inner embossed highlight line
  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(16, 16, W - 32, H - 32, 10);
  ctx.stroke();

  // Mounting rivets
  for (const rx of [32, W - 32]) {
    ctx.fillStyle = '#9ea4a0';
    ctx.beginPath();
    ctx.arc(rx, H * 0.5, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#4e5451';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Left amber expedition stripe
  ctx.fillStyle = '#d17b28';
  ctx.fillRect(46, 20, 12, H - 40);

  // Bold embossed "OFF ROAD" text
  ctx.font = '900 68px "Arial Black", Impact, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillText('OFF ROAD', W * 0.52 + 2, H * 0.52 + 3);
  ctx.fillStyle = '#141817';
  ctx.fillText('OFF ROAD', W * 0.52, H * 0.52);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Downscales oversized embedded GLB textures in-place on an offscreen canvas so VRAM
 * and shader bandwidth stay crisp without unnecessary 2K–4K texture stalls.
 */
function compressTextureInPlace(
  tex: THREE.Texture | null | undefined,
  maxSize: number,
  anisotropy: number
): boolean {
  if (!tex || typeof document === 'undefined') return false;
  const img = tex.image as
    | HTMLImageElement
    | HTMLCanvasElement
    | ImageBitmap
    | { width?: number; height?: number }
    | null;
  if (!img || typeof img.width !== 'number' || typeof img.height !== 'number') return false;
  if (img.width <= maxSize && img.height <= maxSize) {
    tex.anisotropy = Math.min(tex.anisotropy || anisotropy, anisotropy);
    return false;
  }

  const ratio = Math.min(maxSize / img.width, maxSize / img.height);
  const nw = Math.max(64, Math.round(img.width * ratio));
  const nh = Math.max(64, Math.round(img.height * ratio));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = nw;
    canvas.height = nh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img as CanvasImageSource, 0, 0, nw, nh);
    tex.image = canvas;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = Math.min(4, anisotropy);
    tex.needsUpdate = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * Fast O(N) spatial-grid vertex-clustering decimator for building low-detail proxy meshes
 * used during shadow map and live mirror rendering (keeps full geometry untouched for main view).
 */
export function simplifyGeometryGrid(
  raw: THREE.BufferGeometry,
  gridSteps = 22
): THREE.BufferGeometry {
  const src = raw.index ? raw.toNonIndexed() : raw;
  const pos = src.getAttribute('position');
  if (!pos || pos.count < 12) {
    if (src !== raw) src.dispose();
    return raw.clone();
  }

  raw.computeBoundingBox();
  const box = raw.boundingBox;
  if (!box) {
    if (src !== raw) src.dispose();
    return raw.clone();
  }

  const sizeX = Math.max(1e-4, box.max.x - box.min.x);
  const sizeY = Math.max(1e-4, box.max.y - box.min.y);
  const sizeZ = Math.max(1e-4, box.max.z - box.min.z);
  const steps = Math.max(6, Math.round(gridSteps));

  const cellKey = (x: number, y: number, z: number) => {
    const ix = Math.min(steps, Math.max(0, Math.floor(((x - box.min.x) / sizeX) * steps)));
    const iy = Math.min(steps, Math.max(0, Math.floor(((y - box.min.y) / sizeY) * steps)));
    const iz = Math.min(steps, Math.max(0, Math.floor(((z - box.min.z) / sizeZ) * steps)));
    return (ix << 20) | (iy << 10) | iz;
  };

  // Pass 1: average positions per occupied spatial cell
  const sums = new Map<number, [number, number, number, number]>();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const k = cellKey(x, y, z);
    const acc = sums.get(k);
    if (acc) {
      acc[0] += x;
      acc[1] += y;
      acc[2] += z;
      acc[3] += 1;
    } else {
      sums.set(k, [x, y, z, 1]);
    }
  }

  const outPos: number[] = [];
  for (let i = 0; i < pos.count; i += 3) {
    const k0 = cellKey(pos.getX(i), pos.getY(i), pos.getZ(i));
    const k1 = cellKey(pos.getX(i + 1), pos.getY(i + 1), pos.getZ(i + 1));
    const k2 = cellKey(pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
    // Drop degenerate triangles collapsed by clustering
    if (k0 === k1 || k1 === k2 || k0 === k2) continue;

    const a = sums.get(k0)!;
    const b = sums.get(k1)!;
    const c = sums.get(k2)!;
    outPos.push(
      a[0] / a[3], a[1] / a[3], a[2] / a[3],
      b[0] / b[3], b[1] / b[3], b[2] / b[3],
      c[0] / c[3], c[1] / c[3], c[2] / c[3]
    );
  }

  if (src !== raw) src.dispose();

  if (outPos.length < 9) {
    return raw.clone();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  out.computeVertexNormals();
  return out;
}

function smoothGeometryIfLowPoly(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = raw.getAttribute('position');
  // Skip expensive weld pass on very high-poly models (>25k vertices) to keep load instant
  if (!pos || pos.count < 3 || pos.count > 25000) return raw;
  try {
    const temp = raw.clone();
    temp.deleteAttribute('normal');
    const welded = mergeVertices(temp, 1e-4);
    temp.dispose();
    welded.computeVertexNormals();
    raw.dispose();
    return welded;
  } catch {
    raw.computeVertexNormals();
    return raw;
  }
}

// Wrap an object inside a clean pivot group located at a chosen local point (default: bounding box center)
function repivotToAnchor(
  obj: THREE.Object3D,
  mode: 'center' | 'hinge_front_left' | 'hinge_front_right' | 'bottom_center' = 'center'
): THREE.Group {
  obj.updateWorldMatrix(true, false);
  const box = new THREE.Box3().setFromObject(obj);
  const anchorWorld = new THREE.Vector3();
  box.getCenter(anchorWorld);

  if (mode === 'hinge_front_left') {
    anchorWorld.set(box.max.x, anchorWorld.y, box.max.z);
  } else if (mode === 'hinge_front_right') {
    anchorWorld.set(box.min.x, anchorWorld.y, box.max.z);
  } else if (mode === 'bottom_center') {
    anchorWorld.y = box.min.y;
  }

  const parent = obj.parent;
  if (!parent) {
    const pivot = new THREE.Group();
    pivot.add(obj);
    return pivot;
  }
  const anchorLocal = parent.worldToLocal(anchorWorld.clone());
  const pivot = new THREE.Group();
  pivot.name = `${obj.name || 'part'}_pivot`;
  pivot.position.copy(anchorLocal);
  parent.add(pivot);
  pivot.attach(obj);
  return pivot;
}

// If all 4 wheels are merged into a single geometry, split triangles by local quadrant around the vehicle center
function splitMergedWheelMesh(
  mesh: THREE.Mesh,
  vehicleBox: THREE.Box3
): Partial<Record<WheelSlot, THREE.Group>> {
  const src = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
  const pos = src.getAttribute('position');
  if (!pos || pos.count < 12) {
    src.dispose();
    return {};
  }
  const norm = src.getAttribute('normal');
  const uv = src.getAttribute('uv');
  const vCenter = new THREE.Vector3();
  vehicleBox.getCenter(vCenter);
  const vSize = new THREE.Vector3();
  vehicleBox.getSize(vSize);

  const buckets: Record<WheelSlot, { p: number[]; n: number[]; u: number[] }> = {
    fl: { p: [], n: [], u: [] },
    fr: { p: [], n: [], u: [] },
    rl: { p: [], n: [], u: [] },
    rr: { p: [], n: [], u: [] },
    spare: { p: [], n: [], u: [] },
  };

  mesh.updateWorldMatrix(true, false);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const triCenter = new THREE.Vector3();

  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(pos, i + 1).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(pos, i + 2).applyMatrix4(mesh.matrixWorld);
    triCenter.copy(a).add(b).add(c).multiplyScalar(1 / 3);

    let slot: WheelSlot;
    if (triCenter.z < vCenter.z - vSize.z * 0.36 && triCenter.y > vCenter.y) {
      slot = 'spare';
    } else {
      const front = triCenter.z >= vCenter.z;
      const left = triCenter.x >= vCenter.x; // +X is left in our +Z forward rig
      slot = front ? (left ? 'fl' : 'fr') : left ? 'rl' : 'rr';
    }

    const bucket = buckets[slot];
    for (let k = 0; k < 3; k++) {
      const idx = i + k;
      bucket.p.push(pos.getX(idx), pos.getY(idx), pos.getZ(idx));
      if (norm) bucket.n.push(norm.getX(idx), norm.getY(idx), norm.getZ(idx));
      if (uv) bucket.u.push(uv.getX(idx), uv.getY(idx));
    }
  }
  src.dispose();

  const out: Partial<Record<WheelSlot, THREE.Group>> = {};
  const parent = mesh.parent;
  if (!parent) return out;

  for (const slot of ['fl', 'fr', 'rl', 'rr', 'spare'] as WheelSlot[]) {
    const bData = buckets[slot];
    if (bData.p.length < 9) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(bData.p, 3));
    if (bData.n.length === bData.p.length) {
      g.setAttribute('normal', new THREE.Float32BufferAttribute(bData.n, 3));
    } else {
      g.computeVertexNormals();
    }
    if (bData.u.length === (bData.p.length / 3) * 2) {
      g.setAttribute('uv', new THREE.Float32BufferAttribute(bData.u, 2));
    }
    const subMesh = new THREE.Mesh(g, mesh.material);
    subMesh.name = `wheel_${slot}`;
    subMesh.castShadow = true;
    subMesh.receiveShadow = true;
    subMesh.matrix.copy(mesh.matrix);
    subMesh.matrix.decompose(subMesh.position, subMesh.quaternion, subMesh.scale);
    parent.add(subMesh);
    out[slot] = repivotToAnchor(subMesh, 'center');
  }
  mesh.visible = false;
  return out;
}

export interface GlbLoadResult {
  rig: VehicleRig;
  summary: {
    meshes: number;
    fullTriangles: number;
    proxyTriangles: number;
    compressedTextures: number;
    removedBrandNodes: number;
    replacedPlates: number;
    detectedWheels: number;
    detectedDoors: number;
    detectedWipers: number;
    hasSteeringWheel: boolean;
    hasGearLever: boolean;
  };
}

export async function loadGlbVehicleRig(
  source: string | File,
  textures: ProceduralTextureLibrary,
  isSoftwareGl: boolean,
  initialPaint: PaintColorId = 'forest'
): Promise<GlbLoadResult> {
  const loader = new GLTFLoader();
  let gltf: GLTF;
  let objectUrl: string | null = null;
  try {
    if (typeof source === 'string') {
      gltf = await loader.loadAsync(source);
    } else {
      objectUrl = URL.createObjectURL(source);
      gltf = await loader.loadAsync(objectUrl);
    }
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }

  // Keep our procedural vehicle's working digital OLED cluster, reverse cam touchscreen,
  // animated RHD steering wheel, levers, stalks, pedals, IK arms/hands, headlights & mirrors
  const baseRig = createCompact4x4(textures, isSoftwareGl, initialPaint);
  const paintSpec = PAINT_COLORS.find((p) => p.id === initialPaint) ?? PAINT_COLORS[0];

  const disposables: Array<{ dispose: () => void }> = [];
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };

  // Crisp procedural "OFF ROAD" license plate texture (flipX compensates for mirrored Number_10 UVs)
  const offRoadPlateTex = createOffRoadPlateTexture(true);
  disposables.push(offRoadPlateTex);
  const offRoadPlateMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: offRoadPlateTex,
      roughness: 0.48,
      metalness: 0.25,
      envMapIntensity: 0.45,
    })
  );

  // Materials tracked for paint / glass / chrome environment map updates
  const paintMats: THREE.MeshPhysicalMaterial[] = [];
  const glassMats: THREE.MeshPhysicalMaterial[] = [];
  const chromeMats: THREE.MeshPhysicalMaterial[] = [];

  const bodyPaintFallback = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: paintSpec.bodyHex,
      metalness: 0.65,
      roughness: 0.26,
      clearcoat: 1.0,
      clearcoatRoughness: 0.09,
      clearcoatNormalMap: textures.flakeNormal,
      clearcoatNormalScale: new THREE.Vector2(0.18, 0.18),
      envMapIntensity: 1.35,
    })
  );
  paintMats.push(bodyPaintFallback);

  const proxyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b4440,
      roughness: 0.72,
      metalness: 0.2,
      colorWrite: false,
      depthWrite: false,
    })
  );

  const modelRoot = gltf.scene;
  modelRoot.updateWorldMatrix(true, true);

  // 1. Scale & orient the raw GLB to fit existing physics wheelbase & ground contact
  const rawBox = new THREE.Box3().setFromObject(modelRoot);
  const rawSize = new THREE.Vector3();
  const rawCenter = new THREE.Vector3();
  rawBox.getSize(rawSize);
  rawBox.getCenter(rawCenter);
  const { rotateY, scale } = computeFitTransform(rawSize);

  const fittedGroup = new THREE.Group();
  fittedGroup.name = 'glb_vehicle_fitted';
  fittedGroup.rotation.y = rotateY;
  fittedGroup.scale.setScalar(scale);
  modelRoot.position.sub(new THREE.Vector3(rawCenter.x, rawBox.min.y, rawCenter.z));
  fittedGroup.add(modelRoot);
  fittedGroup.updateWorldMatrix(true, true);

  const fittedBox = new THREE.Box3().setFromObject(fittedGroup);
  fittedGroup.position.y -= fittedBox.min.y + 0.615;
  fittedGroup.updateWorldMatrix(true, true);
  fittedBox.setFromObject(fittedGroup);

  const fittedSize = new THREE.Vector3();
  fittedBox.getSize(fittedSize);

  // Low-detail proxy hierarchy casts sun shadows (invisible to main camera via colorWrite=false)
  // and swaps in visibly for live mirror / reverse camera renders
  const proxyGroup = new THREE.Group();
  proxyGroup.name = 'glb_vehicle_lowpoly_proxy';
  proxyGroup.visible = true;

  // Compress textures & tune cloned GLB PBR materials so original maps stay intact while
  // paint, glass, and chrome reflect the environment realistically
  const seenTextures = new Set<THREE.Texture>();
  let compressedTextures = 0;
  const maxTexColor = isSoftwareGl ? 512 : 2048;
  const maxTexData = isSoftwareGl ? 256 : 1024;
  const aniso = isSoftwareGl ? 1 : 16;

  const enhanceGlbMaterial = (
    rawMat: THREE.Material,
    role: NodeMaterialRole,
    meshName: string
  ): THREE.Material => {
    const matName = rawMat.name || '';
    if (isLicensePlateName(meshName, matName)) {
      return offRoadPlateMat;
    }

    const src = rawMat as THREE.MeshStandardMaterial;
    const isStd = src instanceof THREE.MeshStandardMaterial;
    if (isStd) {
      for (const tex of [src.map, src.normalMap, src.emissiveMap]) {
        if (tex && !seenTextures.has(tex)) {
          seenTextures.add(tex);
          if (compressTextureInPlace(tex, maxTexColor, aniso)) compressedTextures++;
        }
      }
      for (const tex of [src.roughnessMap, src.metalnessMap, src.aoMap]) {
        if (tex && !seenTextures.has(tex)) {
          seenTextures.add(tex);
          if (compressTextureInPlace(tex, maxTexData, aniso)) compressedTextures++;
        }
      }
    }

    const mLower = matName.toLowerCase();
    const isPaintMat = role === 'paint' || role === 'hardtop' || /paint_body|paint_mod/i.test(mLower);
    const isGlassMat = role === 'glass' || /windows_glass|glass/i.test(mLower);
    const isChromeMat = role === 'chrome' || role === 'mirror' || role === 'rim' || /rim|chrome/i.test(mLower);
    const isTireMat = role === 'tyre' || /tire|tyre/i.test(mLower);

    if (isGlassMat) {
      const glass = trackMat(
        new THREE.MeshPhysicalMaterial({
          color: isStd && src.color ? src.color.clone() : new THREE.Color(0x28383c),
          map: isStd ? src.map : null,
          roughnessMap: isStd ? src.roughnessMap : null,
          roughness: 0.05,
          metalness: 0.1,
          ior: 1.5,
          clearcoat: 1.0,
          clearcoatRoughness: 0.04,
          transparent: true,
          opacity: isSoftwareGl ? 0.28 : 0.34,
          depthWrite: false,
          envMapIntensity: 1.5,
        })
      );
      glassMats.push(glass);
      return glass;
    }

    if (isPaintMat && isStd && src.map) {
      const painted = trackMat(
        new THREE.MeshPhysicalMaterial({
          color: src.color.clone(),
          map: src.map,
          normalMap: src.normalMap,
          normalScale: src.normalScale ? src.normalScale.clone() : new THREE.Vector2(0.8, 0.8),
          roughnessMap: src.roughnessMap,
          metalnessMap: src.metalnessMap,
          aoMap: src.aoMap,
          roughness: src.roughnessMap ? 1.0 : 0.28,
          metalness: src.metalnessMap ? 0.85 : 0.55,
          clearcoat: 1.0,
          clearcoatRoughness: 0.09,
          clearcoatNormalMap: textures.flakeNormal,
          clearcoatNormalScale: new THREE.Vector2(0.14, 0.14),
          envMapIntensity: 1.35,
        })
      );
      paintMats.push(painted);
      return painted;
    }

    if (isChromeMat && isStd) {
      const chrome = trackMat(
        new THREE.MeshPhysicalMaterial({
          color: src.color.clone(),
          map: src.map,
          normalMap: src.normalMap,
          roughnessMap: src.roughnessMap,
          metalnessMap: src.metalnessMap,
          metalness: Math.max(src.metalness, role === 'mirror' ? 0.96 : 0.9),
          roughness: Math.min(src.roughness, role === 'mirror' ? 0.05 : 0.18),
          clearcoat: role === 'mirror' ? 0.9 : 0.45,
          clearcoatRoughness: 0.05,
          envMapIntensity: 1.5,
        })
      );
      chromeMats.push(chrome);
      return chrome;
    }

    if (isTireMat && isStd) {
      const tyre = trackMat(src.clone());
      tyre.metalness = 0.0;
      tyre.roughness = tyre.roughnessMap ? 1.0 : 0.9;
      tyre.envMapIntensity = 0.0;
      return tyre;
    }

    if (isStd && src.map) {
      return rawMat;
    }

    return role === 'paint' ? bodyPaintFallback : rawMat;
  };

  // 2. Traverse meshes: strip badges, replace license plate, hide static gauge photo, build pivots & proxy
  let meshCount = 0;
  let fullTriangles = 0;
  let proxyTriangles = 0;
  let removedBrandNodes = 0;
  let replacedPlates = 0;

  const toRemove: THREE.Object3D[] = [];
  const wheelMeshes: Record<WheelSlot, THREE.Group[]> = {
    fl: [],
    fr: [],
    rl: [],
    rr: [],
    spare: [],
  };
  const doorPivots: Array<{ pivot: THREE.Group; side: 'left' | 'right' }> = [];
  const wiperPivots: THREE.Group[] = [];
  let genericWheelMesh: THREE.Mesh | null = null;
  let glbSteeringPivot: THREE.Group | null = null;
  let glbGearLeverPivot: THREE.Group | null = null;

  modelRoot.traverse((obj) => {
    const label = `${obj.name || ''} ${obj.parent?.name || ''}`;
    const role = classifyVehicleNodeName(label);
    if (role === 'remove_brand') {
      toRemove.push(obj);
      return;
    }
    if (!(obj instanceof THREE.Mesh)) return;
    meshCount++;

    const matName = Array.isArray(obj.material)
      ? obj.material.map((m) => m.name).join(' ')
      : obj.material?.name || '';

    // Hide static Russian gauge cluster photo (replaced by our live digital OLED cluster)
    if (isGaugeClusterTextureName(label) || isGaugeClusterTextureName(matName)) {
      obj.visible = false;
      removedBrandNodes++;
      return;
    }

    if (obj.geometry instanceof THREE.BufferGeometry) {
      obj.geometry = smoothGeometryIfLowPoly(obj.geometry);
      const pos = obj.geometry.getAttribute('position');
      const idx = obj.geometry.index;
      const triCount = idx ? idx.count / 3 : pos ? pos.count / 3 : 0;
      fullTriangles += triCount;

      // Build decimated low-poly proxy mesh for large exterior shadow/mirror geometry only
      const mBox = new THREE.Box3().setFromObject(obj);
      const mSize = new THREE.Vector3();
      mBox.getSize(mSize);
      const diag = mSize.length();
      if (triCount > 0 && diag > 0.35 && role !== 'glass' && role !== 'plate') {
        const gridSteps = triCount > 15000 ? 18 : triCount > 4000 ? 22 : 28;
        const simpleGeo = trackGeo(simplifyGeometryGrid(obj.geometry, gridSteps));
        const pPos = simpleGeo.getAttribute('position');
        proxyTriangles += pPos ? pPos.count / 3 : 0;

        const pMesh = new THREE.Mesh(simpleGeo, proxyMat);
        pMesh.castShadow = true;
        pMesh.receiveShadow = false;
        obj.updateWorldMatrix(true, false);
        pMesh.matrix.copy(obj.matrixWorld);
        pMesh.matrixAutoUpdate = false;
        proxyGroup.add(pMesh);
      }
    }

    // Full-detail mesh does NOT cast expensive 309k-tri shadows directly (proxy handles shadows!)
    obj.castShadow = false;
    obj.receiveShadow = true;

    if (isLicensePlateName(label, matName) || role === 'plate') {
      obj.material = offRoadPlateMat;
      replacedPlates++;
    } else if (Array.isArray(obj.material)) {
      obj.material = obj.material.map((m) => enhanceGlbMaterial(m, role, label));
    } else if (obj.material) {
      obj.material = enhanceGlbMaterial(obj.material, role, label);
    }

    const wSlot = detectWheelSlotFromName(label);
    if (wSlot === 'generic') {
      const mBox = new THREE.Box3().setFromObject(obj);
      const mSize = new THREE.Vector3();
      mBox.getSize(mSize);
      if (mSize.x > TRACK_WIDTH * 0.65 || mSize.z > WHEELBASE * 0.65) {
        genericWheelMesh = obj;
      }
    } else if (wSlot) {
      wheelMeshes[wSlot].push(repivotToAnchor(obj, 'center'));
    }

    const doorSide = detectDoorSideFromName(label);
    if (doorSide) {
      doorPivots.push({
        pivot: repivotToAnchor(obj, doorSide === 'left' ? 'hinge_front_left' : 'hinge_front_right'),
        side: doorSide,
      });
    } else if (isWiperName(label)) {
      wiperPivots.push(repivotToAnchor(obj, 'bottom_center'));
    }

    if (!glbSteeringPivot && isSteeringWheelName(label)) {
      glbSteeringPivot = repivotToAnchor(obj, 'center');
    } else if (!glbGearLeverPivot && isGearLeverName(label)) {
      glbGearLeverPivot = repivotToAnchor(obj, 'bottom_center');
    }
  });

  for (const node of toRemove) {
    node.visible = false;
    node.parent?.remove(node);
    removedBrandNodes++;
  }

  // Split merged wheel mesh by quadrant if needed
  const foundNamedWheels =
    wheelMeshes.fl.length + wheelMeshes.fr.length + wheelMeshes.rl.length + wheelMeshes.rr.length;
  if (foundNamedWheels === 0 && genericWheelMesh) {
    const split = splitMergedWheelMesh(genericWheelMesh, fittedBox);
    for (const k of ['fl', 'fr', 'rl', 'rr', 'spare'] as WheelSlot[]) {
      if (split[k]) wheelMeshes[k].push(split[k]!);
    }
  }

  // Position our procedural RHD cockpit controls cleanly inside the fitted GLB cabin (clear view above steering rim)
  const cabinShiftZ = THREE.MathUtils.clamp(fittedSize.z * 0.04, -0.25, 0.25);
  baseRig.cockpitCameraAnchor.position.set(-0.40, Math.max(1.385, fittedBox.max.y - 0.39), -0.19 + cabinShiftZ);

  const preservedRoots = new Set<THREE.Object3D>([
    baseRig.speedoNeedle,
    baseRig.tachoNeedle,
    baseRig.pedalClutch,
    baseRig.pedalBrake,
    baseRig.pedalThrottle,
    baseRig.headlightBeams,
    baseRig.cockpitCameraAnchor,
    baseRig.exhaustTip,
    baseRig.transferLever,
    baseRig.handbrakeLever,
    baseRig.driverHands,
  ]);
  if (wiperPivots.length === 0) {
    preservedRoots.add(baseRig.wiperLeft);
    preservedRoots.add(baseRig.wiperRight);
  }
  if (!glbSteeringPivot) preservedRoots.add(baseRig.steeringWheel);
  if (!glbGearLeverPivot) preservedRoots.add(baseRig.gearLever);

  const isInsidePreserved = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur && cur !== baseRig.body) {
      if (preservedRoots.has(cur)) return true;
      cur = cur.parent;
    }
    return false;
  };

  baseRig.body.traverse((child) => {
    if (child === baseRig.body || !(child instanceof THREE.Mesh)) return;
    const mat = child.material;
    const isInstrumentCanvas =
      mat instanceof THREE.MeshBasicMaterial && Boolean(mat.map);
    if (!isInsidePreserved(child) && !isInstrumentCanvas) {
      child.visible = false;
    }
  });
  for (const w of baseRig.wheels) {
    w.pivot.visible = false;
  }

  // Mount full-detail GLB and low-detail shadow/mirror proxy on vehicle body
  baseRig.body.add(fittedGroup);
  if (proxyGroup.children.length > 0) {
    // Convert world-space baked matrices back to body-local
    baseRig.body.updateMatrixWorld(true);
    const invBody = baseRig.body.matrixWorld.clone().invert();
    for (const child of proxyGroup.children) {
      child.matrix.premultiply(invBody);
    }
    baseRig.body.add(proxyGroup);
  }

  const detectedWheelCount =
    wheelMeshes.fl.length + wheelMeshes.fr.length + wheelMeshes.rl.length + wheelMeshes.rr.length;

  const setPaintColor = (id: PaintColorId) => {
    const spec = PAINT_COLORS.find((p) => p.id === id) ?? PAINT_COLORS[0];
    for (const m of paintMats) {
      m.color.setHex(spec.bodyHex);
    }
    baseRig.setPaintColor(id);
  };

  const setEnvMap = (envMap: THREE.Texture | null) => {
    for (const m of paintMats) m.envMap = envMap;
    for (const m of glassMats) m.envMap = envMap;
    for (const m of chromeMats) m.envMap = envMap;
    baseRig.setEnvMap(envMap);
  };

  const setShadowMirrorProxyMode = (useProxy: boolean) => {
    if (proxyGroup.children.length === 0) return;
    fittedGroup.visible = !useProxy;
    proxyMat.colorWrite = useProxy;
    proxyMat.depthWrite = useProxy;
  };

  const wheelSlots: WheelSlot[] = ['fl', 'fr', 'rl', 'rr'];
  const stateIdxMap = [1, 0, 3, 2];

  const updateFromState = (state: VehicleState, clearcoatFlake: boolean, isNightOrFog = false) => {
    baseRig.updateFromState(state, clearcoatFlake, isNightOrFog);
    for (const m of paintMats) {
      m.clearcoatNormalScale.set(clearcoatFlake ? 0.14 : 0, clearcoatFlake ? 0.14 : 0);
    }

    if (detectedWheelCount > 0) {
      for (let i = 0; i < 4; i++) {
        const ws = state.wheels[stateIdxMap[i]];
        const slotGroups = wheelMeshes[wheelSlots[i]];
        for (const grp of slotGroups) {
          grp.rotation.order = 'YXZ';
          grp.rotation.y = i < 2 ? state.steerAngle : 0;
          grp.rotation.x = ws.spinAngle;
        }
      }
    }

    for (const d of doorPivots) {
      d.pivot.rotation.y = d.side === 'left' ? -state.doorAngle : state.doorAngle;
    }

    if (wiperPivots.length > 0) {
      const wSweep = state.wipers ? Math.abs(Math.sin(state.wiperPhase)) * 1.1 : 0;
      for (const wp of wiperPivots) {
        wp.rotation.z = -wSweep;
      }
    }

    if (glbSteeringPivot) {
      glbSteeringPivot.rotation.z = -state.steeringWheelAngle;
    }
    if (glbGearLeverPivot) {
      glbGearLeverPivot.rotation.set(state.gearLeverPitch, 0, state.gearLeverRoll);
    }
  };

  return {
    rig: {
      ...baseRig,
      paintMaterials: paintMats.length > 0 ? paintMats : baseRig.paintMaterials,
      mirrorMaterials: chromeMats.length > 0 ? chromeMats : baseRig.mirrorMaterials,
      glassMaterial: glassMats[0] ?? baseRig.glassMaterial,
      setPaintColor,
      setEnvMap,
      setShadowMirrorProxyMode,
      updateFromState,
      dispose: () => {
        disposables.forEach((d) => d.dispose());
        baseRig.dispose();
      },
    },
    summary: {
      meshes: meshCount,
      fullTriangles: Math.round(fullTriangles),
      proxyTriangles: Math.round(proxyTriangles),
      compressedTextures,
      removedBrandNodes,
      replacedPlates,
      detectedWheels: detectedWheelCount,
      detectedDoors: doorPivots.length,
      detectedWipers: wiperPivots.length,
      hasSteeringWheel: Boolean(glbSteeringPivot),
      hasGearLever: Boolean(glbGearLeverPivot),
    },
  };
}

export { WHEEL_RADIUS };
