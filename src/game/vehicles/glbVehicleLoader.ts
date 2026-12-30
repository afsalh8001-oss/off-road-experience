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

const BRAND_PATTERN =
  /\b(logo|badge|emblem|brand|wordmark|lettering|monogram|insignia|decal|plate[_ -]?text|mahindra|thar|jeep|suzuki|jimny|wrangler)\b|(logo|badge|emblem|brand|mahindra|thar|jeep|plate_text)/i;

export function classifyVehicleNodeName(rawName: string): NodeMaterialRole {
  const n = rawName.toLowerCase();
  if (BRAND_PATTERN.test(n)) return 'remove_brand';
  if (/mirror/.test(n) && /glass|lens|face/.test(n)) return 'mirror';
  if (/head[\s_-]?light|drl|fog[\s_-]?lamp|lamp[\s_-]?front/.test(n)) return 'headlight';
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
  const targetLength = WHEELBASE * 1.58; // ~3.98m compact 2-door 4x4
  const scale = rawLength > 0.001 ? targetLength / rawLength : 1;
  return { rotateY, scale };
}

function smoothGeometry(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  try {
    const pos = raw.getAttribute('position');
    if (!pos || pos.count < 3) return raw;
    // Clone without normals so mergeVertices welds coincident hard-edge vertices smoothly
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

// Wrap an object inside a clean pivot group located at its own bounding-box center
function repivotToCenter(obj: THREE.Object3D): THREE.Group {
  obj.updateWorldMatrix(true, false);
  const box = new THREE.Box3().setFromObject(obj);
  const centerWorld = new THREE.Vector3();
  box.getCenter(centerWorld);

  const parent = obj.parent;
  if (!parent) {
    const pivot = new THREE.Group();
    pivot.add(obj);
    return pivot;
  }
  const centerLocal = parent.worldToLocal(centerWorld.clone());
  const pivot = new THREE.Group();
  pivot.name = `${obj.name || 'part'}_pivot`;
  pivot.position.copy(centerLocal);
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

    // Detect rear-tailgate spare wheel by height + rearward Z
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
    out[slot] = repivotToCenter(subMesh);
  }
  mesh.visible = false;
  return out;
}

export interface GlbLoadResult {
  rig: VehicleRig;
  summary: {
    meshes: number;
    removedBrandNodes: number;
    detectedWheels: number;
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

  // Start from the procedural vehicle rig so gauges, pedals, wipers, headlights, contact shadow,
  // cameras, exhaust anchor, and missing interior controls always remain fully functional
  const baseRig = createCompact4x4(textures, isSoftwareGl, initialPaint);
  const paintSpec = PAINT_COLORS.find((p) => p.id === initialPaint) ?? PAINT_COLORS[0];

  const disposables: Array<{ dispose: () => void }> = [];
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  // Distinct PBR material library mapped cleanly by node name
  const bodyPaint = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: paintSpec.bodyHex,
      metalness: 0.72,
      roughness: 0.24,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      clearcoatNormalMap: textures.flakeNormal,
      clearcoatNormalScale: new THREE.Vector2(0.18, 0.18),
      envMapIntensity: 1.45,
    })
  );
  const hardTopPaint = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: paintSpec.roofHex,
      metalness: 0.08,
      roughness: 0.56,
      clearcoat: 0.15,
      envMapIntensity: 0.7,
    })
  );
  const blackPlastic = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1a1d1f,
      metalness: 0.05,
      roughness: 0.78,
    })
  );
  const rubberTyre = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x19191a,
      map: textures.tyreAlbedo,
      bumpMap: textures.tyreBump,
      bumpScale: 0.03,
      metalness: 0.02,
      roughness: 0.9,
    })
  );
  const metalRim = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x8f6b3c, // bronze satin metal rim
      metalness: 0.88,
      roughness: 0.28,
      envMapIntensity: 1.35,
    })
  );
  const tintedGlass = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x1d2b2e,
      metalness: 0.05,
      roughness: 0.06,
      transmission: isSoftwareGl ? 0 : 0.42,
      transparent: true,
      opacity: isSoftwareGl ? 0.34 : 0.62,
      envMapIntensity: 1.5,
    })
  );
  const fabricSeat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1d1e20,
      metalness: 0.02,
      roughness: 0.92,
    })
  );
  const mirrorMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xdce6ec,
      metalness: 0.98,
      roughness: 0.04,
      envMapIntensity: 1.7,
    })
  );
  const headlightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfff7e2,
      emissive: 0xffe4ad,
      emissiveIntensity: 3.0,
      roughness: 0.14,
      metalness: 0.1,
    })
  );
  const taillightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x9b1818,
      emissive: 0xd6241d,
      emissiveIntensity: 1.8,
      roughness: 0.22,
    })
  );

  const modelRoot = gltf.scene;
  modelRoot.updateWorldMatrix(true, true);

  // 1. Scale & orient the raw GLB to fit existing vehicle physics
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

  // Seat bottom of fitted GLB tyres at the exact physics ground height (-0.615 local Y)
  const fittedBox = new THREE.Box3().setFromObject(fittedGroup);
  fittedGroup.position.y -= fittedBox.min.y + 0.615;
  fittedGroup.updateWorldMatrix(true, true);
  fittedBox.setFromObject(fittedGroup);

  // 2. Traverse meshes: strip brand text/logos, smooth blocky normals, assign PBR materials by node name
  let meshCount = 0;
  let removedBrandNodes = 0;
  const toRemove: THREE.Object3D[] = [];
  const wheelMeshes: Record<WheelSlot, THREE.Group[]> = {
    fl: [],
    fr: [],
    rl: [],
    rr: [],
    spare: [],
  };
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
    obj.castShadow = true;
    obj.receiveShadow = true;
    if (obj.geometry instanceof THREE.BufferGeometry) {
      obj.geometry = smoothGeometry(obj.geometry);
    }

    switch (role) {
      case 'glass':
        obj.material = tintedGlass;
        break;
      case 'mirror':
        obj.material = mirrorMat;
        break;
      case 'headlight':
        obj.material = headlightMat;
        break;
      case 'taillight':
        obj.material = taillightMat;
        break;
      case 'tyre':
        obj.material = rubberTyre;
        break;
      case 'rim':
        obj.material = metalRim;
        break;
      case 'seat':
        obj.material = fabricSeat;
        break;
      case 'hardtop':
        obj.material = hardTopPaint;
        break;
      case 'plastic':
        obj.material = blackPlastic;
        break;
      default:
        obj.material = bodyPaint;
        break;
    }

    const slot = detectWheelSlotFromName(label);
    if (slot === 'generic') {
      const mBox = new THREE.Box3().setFromObject(obj);
      const mSize = new THREE.Vector3();
      mBox.getSize(mSize);
      if (mSize.x > TRACK_WIDTH * 0.65 || mSize.z > WHEELBASE * 0.65) {
        genericWheelMesh = obj;
      }
    } else if (slot) {
      const pivot = repivotToCenter(obj);
      wheelMeshes[slot].push(pivot);
    }

    if (!glbSteeringPivot && isSteeringWheelName(label)) {
      glbSteeringPivot = repivotToCenter(obj);
    } else if (!glbGearLeverPivot && isGearLeverName(label)) {
      glbGearLeverPivot = repivotToCenter(obj);
    }
  });

  for (const node of toRemove) {
    node.visible = false;
    node.parent?.remove(node);
    removedBrandNodes++;
  }

  // If all wheels were merged into one mesh, split them by quadrant into FL/FR/RL/RR/spare pivots
  const foundNamedWheels =
    wheelMeshes.fl.length + wheelMeshes.fr.length + wheelMeshes.rl.length + wheelMeshes.rr.length;
  if (foundNamedWheels === 0 && genericWheelMesh) {
    const split = splitMergedWheelMesh(genericWheelMesh, fittedBox);
    for (const k of ['fl', 'fr', 'rl', 'rr', 'spare'] as WheelSlot[]) {
      if (split[k]) wheelMeshes[k].push(split[k]!);
    }
  }

  // Replace only the procedural exterior shell; keep existing gauges, pedals, wipers, camera anchors,
  // headlights & controls cleanly mounted inside the GLB cabin where missing
  const preservedRoots = new Set<THREE.Object3D>([
    baseRig.speedoNeedle,
    baseRig.tachoNeedle,
    baseRig.pedalClutch,
    baseRig.pedalBrake,
    baseRig.pedalThrottle,
    baseRig.wiperLeft,
    baseRig.wiperRight,
    baseRig.headlightBeams,
    baseRig.cockpitCameraAnchor,
    baseRig.exhaustTip,
    baseRig.transferLever,
    baseRig.handbrakeLever,
  ]);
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
  baseRig.body.add(fittedGroup);

  const detectedWheelCount =
    wheelMeshes.fl.length + wheelMeshes.fr.length + wheelMeshes.rl.length + wheelMeshes.rr.length;

  const setPaintColor = (id: PaintColorId) => {
    const spec = PAINT_COLORS.find((p) => p.id === id) ?? PAINT_COLORS[0];
    bodyPaint.color.setHex(spec.bodyHex);
    hardTopPaint.color.setHex(spec.roofHex);
    baseRig.setPaintColor(id);
  };

  const setEnvMap = (envMap: THREE.Texture | null) => {
    bodyPaint.envMap = envMap;
    hardTopPaint.envMap = envMap;
    metalRim.envMap = envMap;
    tintedGlass.envMap = envMap;
    mirrorMat.envMap = envMap;
    baseRig.setEnvMap(envMap);
  };

  const wheelSlots: WheelSlot[] = ['fl', 'fr', 'rl', 'rr'];
  const stateIdxMap = [1, 0, 3, 2];

  const updateFromState = (state: VehicleState, clearcoatFlake: boolean, isNightOrFog = false) => {
    baseRig.updateFromState(state, clearcoatFlake, isNightOrFog);
    bodyPaint.clearcoatNormalScale.set(clearcoatFlake ? 0.18 : 0, clearcoatFlake ? 0.18 : 0);
    headlightMat.emissiveIntensity = state.headlights ? (isNightOrFog ? 4.4 : 2.9) : 0.08;
    taillightMat.emissiveIntensity = state.brakeSmoothed > 0.2 ? 3.8 : state.headlights ? 1.4 : 0.15;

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
      paintMaterials: [bodyPaint, hardTopPaint],
      mirrorMaterials: [mirrorMat],
      glassMaterial: tintedGlass,
      headlightBulbs: headlightMat,
      taillightMat,
      setPaintColor,
      setEnvMap,
      updateFromState,
      dispose: () => {
        disposables.forEach((d) => d.dispose());
        baseRig.dispose();
      },
    },
    summary: {
      meshes: meshCount,
      removedBrandNodes,
      detectedWheels: detectedWheelCount,
      hasSteeringWheel: Boolean(glbSteeringPivot),
      hasGearLever: Boolean(glbGearLeverPivot),
    },
  };
}

export { WHEEL_RADIUS };
