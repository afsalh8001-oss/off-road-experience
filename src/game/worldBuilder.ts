import * as THREE from 'three';
import {
  CHUNK_SIZE,
  getBiomeAt,
  getMudPools,
  getRoadInfo,
  getRoadNodes,
  getStreamCrossings,
  getSummitLayout,
  getTrailBoulders,
  getTrailDetailAt,
  groundHeightAt,
  MUD_FULL_S,
  noise2D,
  sampleRoadByS,
  TAR_END_S,
  WORLD_RADIUS,
} from './worldMath';
import type { ProceduralTextureLibrary } from './textures';
import type { GraphicsPreset } from './settings';
import type { LightingPalette } from './dayNightWeather';
import { createWorldExtras, type ElephantCrossingInfo } from './worldExtras';
import { createSummitScene, type SummitInteractionTarget } from './summitScene';
import { createRealisticSky } from './atmosphere/realisticSky';

export interface RippleEvent {
  x: number;
  z: number;
  time: number;
  strength: number;
}

export interface MunnarWorld {
  group: THREE.Group;
  skyMesh: THREE.Mesh;
  godRaysGroup: THREE.Group;
  sunDirection: THREE.Vector3;
  update: (
    vehicleX: number,
    vehicleZ: number,
    elapsed: number,
    opts: {
      parallaxMud: boolean;
      leafTranslucency: boolean;
      waterRipples: boolean;
      godRays: boolean;
      dt?: number;
      palette?: LightingPalette;
      rainIntensity?: number;
      wetness?: number;
      puddleFill?: number;
      waterfallBoost?: number;
      rainbowIntensity?: number;
      lightningFlash?: number;
    }
  ) => ElephantCrossingInfo;
  addWaterRipple: (x: number, z: number, elapsed: number, strength?: number) => void;
  stampTyreTrack: (x: number, y: number, z: number, heading: number, wetness: number) => void;
  getSummitInteractionTarget: (x: number, z: number) => SummitInteractionTarget;
  radioWorldPos: THREE.Vector3;
  setEnvMap: (envMap: THREE.Texture | null) => void;
  setPreset: (preset: GraphicsPreset) => void;
  applyFrustumCulling: (camera: THREE.PerspectiveCamera) => void;
  restoreAllChunksVisible: () => void;
  dispose: () => void;
}

interface ChunkEntry {
  key: string;
  cx: number;
  cz: number;
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
  instancedMeshes: THREE.InstancedMesh[];
  microMeshes: THREE.InstancedMesh[];
  midMeshes: THREE.InstancedMesh[];
  boundingSphere: THREE.Sphere;
}

const MAX_RIPPLES = 8;

export function createMunnarWorld(
  textures: ProceduralTextureLibrary,
  isSoftwareGl: boolean
): MunnarWorld {
  const group = new THREE.Group();
  const sunDirection = new THREE.Vector3(0.74, 0.58, -0.34).normalize();
  const disposables: Array<{ dispose: () => void }> = [];

  // Shared terrain material with Munnar vertex-colored biomes (matte soil & turf, roughness ~0.94, metalness 0)
  const terrainMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.grassAlbedo,
    normalMap: textures.grassNormal,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughnessMap: textures.grassRoughness,
    vertexColors: true,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });
  disposables.push(terrainMat);

  // Shared leaf translucency uniform (used across banana fronds & tea bushes!)
  const translucencyUniform = { value: 1.0 };
  const timeUniform = { value: 0.0 };
  const parallaxUniform = { value: 1.0 };
  const waterRippleUniform = { value: 1.0 };
  const rippleArray: THREE.Vector4[] = Array.from(
    { length: MAX_RIPPLES },
    () => new THREE.Vector4(0, -1000, -10, 0)
  );
  let rippleCursor = 0;

  // --- 1. VOLUMETRIC ATMOSPHERIC SKY DOME (Rayleigh/Mie, 3D FBM Clouds, Moon, Stars, Milky Way & Valley Mist) ---
  const realisticSky = createRealisticSky(isSoftwareGl);
  const skyMesh = realisticSky.skyMesh;
  const _moonDirVec = new THREE.Vector3(-0.7, 0.5, 0.25).normalize();
  const _ridgeHazeCol = new THREE.Color('#c8dce4');
  const _ridgeBaseCol = new THREE.Color();
  group.add(skyMesh);
  group.add(realisticSky.valleyMistGroup);
  disposables.push(realisticSky);

  // --- 2. DISTANT PANORAMIC MOUNTAIN RING (seamless horizon fade, zero void edges) ---
  const distantGeo = new THREE.PlaneGeometry(1400, 1400, 88, 88);
  distantGeo.rotateX(-Math.PI / 2);
  distantGeo.translate(0, 0, 220);
  const dPos = distantGeo.attributes.position;
  const dColors = new Float32Array(dPos.count * 3);
  const tmpCol = new THREE.Color();
  for (let i = 0; i < dPos.count; i++) {
    const x = dPos.getX(i);
    const z = dPos.getZ(i);
    const dist = Math.hypot(x, z - 220);
    // Keep outer skirt cleanly recessed below all inner chunked terrain (including the summit climb up to z=765)
    const innerDrop = dist < 585 ? -10.5 : -10.5 * Math.max(0, 1 - (dist - 585) / 80);
    const h = groundHeightAt(x, z) + innerDrop;
    dPos.setY(i, h);
    const t = Math.min(1, Math.max(0, (h - 4) / 70));
    tmpCol.setRGB(
      0.16 + t * 0.14,
      0.34 + t * 0.16,
      0.18 + t * 0.11
    );
    dColors[i * 3] = tmpCol.r;
    dColors[i * 3 + 1] = tmpCol.g;
    dColors[i * 3 + 2] = tmpCol.b;
  }
  distantGeo.setAttribute('color', new THREE.BufferAttribute(dColors, 3));
  distantGeo.computeVertexNormals();
  const distantMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  const distantMesh = new THREE.Mesh(distantGeo, distantMat);
  distantMesh.receiveShadow = false;
  distantMesh.matrixAutoUpdate = false;
  distantMesh.updateMatrix();
  group.add(distantMesh);
  disposables.push(distantGeo, distantMat);

  // --- 2b. LAYERED MISTY WESTERN GHATS DISTANT RIDGE SILHOUETTES ---
  const ridgeRingEntries: Array<{ mat: THREE.MeshBasicMaterial; day: THREE.Color; night: THREE.Color }> = [];
  const addRidgeRing = (
    radius: number,
    baseY: number,
    amp: number,
    freq: number,
    phase: number,
    colorHex: string,
    nightHex: string,
    opacity: number
  ) => {
    const segs = 72;
    const hVerts: number[] = [];
    const hIdx: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const rx = Math.cos(a) * radius;
      const rz = 220 + Math.sin(a) * radius;
      const ridgeH =
        baseY +
        (Math.sin(a * freq + phase) * 0.5 + 0.5) * amp +
        (Math.cos(a * (freq * 2.1) - phase * 1.4) * 0.5 + 0.5) * amp * 0.42;
      hVerts.push(rx, baseY - 45, rz, rx, ridgeH, rz);
      if (i < segs) {
        const k = i * 2;
        hIdx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
    }
    const rGeo = new THREE.BufferGeometry();
    rGeo.setAttribute('position', new THREE.Float32BufferAttribute(hVerts, 3));
    rGeo.setIndex(hIdx);
    const rMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      transparent: opacity < 1,
      opacity,
      fog: true,
      depthWrite: false,
    });
    const rMesh = new THREE.Mesh(rGeo, rMat);
    rMesh.matrixAutoUpdate = false;
    rMesh.updateMatrix();
    rMesh.renderOrder = -2;
    group.add(rMesh);
    ridgeRingEntries.push({
      mat: rMat,
      day: new THREE.Color(colorHex),
      night: new THREE.Color(nightHex),
    });
    disposables.push(rGeo, rMat);
  };
  addRidgeRing(605, 8, 62, 5, 0.4, '#466166', '#0c1522', 0.56);
  addRidgeRing(745, 16, 86, 4, 1.9, '#627c84', '#101a2a', 0.36);

  // --- 3. WINDING TAR ROAD -> PARALLAX OCCLUSION MUD TRAIL RIBBON ---
  const roadNodes = getRoadNodes();
  // Matte weathered tar road (roughness map centered at 0.85, metalness 0, non-glowing lines)
  const tarMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.tarAlbedo,
    normalMap: textures.tarNormal,
    normalScale: new THREE.Vector2(1.55, 1.55),
    roughnessMap: textures.tarRoughness,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -4,
  });
  disposables.push(tarMaterial);

  // Kerala red laterite soil & mud trail (dry patches matte terracotta ~0.92, wet ruts/pools damp sheen via aWetness!)
  const mudMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.mudAlbedo,
    normalMap: textures.mudNormal,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughnessMap: textures.mudRoughness,
    vertexColors: true,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.2,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
  });
  mudMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uHeightMap = { value: textures.mudHeight };
    shader.uniforms.uParallaxEnabled = parallaxUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         attribute float aWetness;
         varying float vWetness;
         varying vec3 vPomWorldPos;
         varying vec2 vPomUv;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vWetness = aWetness;
         vPomWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
         vPomUv = uv;`
      );
    if (!isSoftwareGl) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform sampler2D uHeightMap;
           uniform float uParallaxEnabled;
           varying float vWetness;
           varying vec3 vPomWorldPos;
           varying vec2 vPomUv;
           vec2 computePomUv(vec2 baseUv, vec3 viewDir) {
             if (uParallaxEnabled < 0.5) return baseUv;
             float numLayers = 6.0;
             float layerDepth = 1.0 / numLayers;
             float currentDepth = 0.0;
             vec2 p = viewDir.xz * 0.056;
             vec2 deltaUv = p / numLayers;
             vec2 uvC = baseUv;
             float h = 1.0 - texture2D(uHeightMap, uvC).r;
             for (int i = 0; i < 6; i++) {
               if (currentDepth < h) {
                 uvC -= deltaUv;
                 h = 1.0 - texture2D(uHeightMap, uvC).r;
                 currentDepth += layerDepth;
               }
             }
             return uvC;
           }`
        )
        .replace(
          '#include <map_fragment>',
          `vec3 pomView = normalize(cameraPosition - vPomWorldPos);
           vec2 pomUv = computePomUv(vPomUv, pomView);
           float pomAo = mix(1.0, 0.54 + 0.46 * texture2D(uHeightMap, pomUv).r, uParallaxEnabled);
           #ifdef USE_MAP
             vec4 sampledDiffuseColor = texture2D(map, pomUv);
             sampledDiffuseColor.rgb *= pomAo;
             diffuseColor *= sampledDiffuseColor;
           #endif
           diffuseColor.rgb *= mix(1.0, 0.56, clamp(vWetness, 0.0, 1.0));`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           roughnessFactor = mix(roughnessFactor, 0.48, clamp(vWetness, 0.0, 1.0));`
        );
    } else {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying float vWetness;`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           diffuseColor.rgb *= mix(1.0, 0.58, clamp(vWetness, 0.0, 1.0));`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           roughnessFactor = mix(roughnessFactor, 0.50, clamp(vWetness, 0.0, 1.0));`
        );
    }
  };
  disposables.push(mudMaterial);

  // Build continuous road ribbon segments (high-res cross section on mud trail for real 3D ruts, ridge, potholes & gullies)
  const buildRoadRibbon = (sMin: number, sMax: number, isMud: boolean): THREE.Mesh => {
    const step = isMud ? (isSoftwareGl ? 2.2 : 1.6) : 2.0;
    const samples: number[] = [];
    for (let s = sMin; s <= sMax; s += step) samples.push(s);
    const cols = isMud ? (isSoftwareGl ? 10 : 14) : 6;
    const positions: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const wetAttrs: number[] = [];
    const indices: number[] = [];

    for (let r = 0; r < samples.length; r++) {
      const s = samples[r];
      const n = sampleRoadByS(s);
      const rx = n.tz;
      const rz = -n.tx;
      const w = n.halfWidth + (isMud ? 0.62 : 0.25);
      for (let c = 0; c <= cols; c++) {
        const u = c / cols;
        const offset = (u - 0.5) * 2 * w;
        const wx = n.x + rx * offset;
        const wz = n.z + rz * offset;
        const edgeDip = Math.pow(Math.abs(u - 0.5) * 2, 6) * -0.04;
        const y = groundHeightAt(wx, wz) + (isMud ? 0.085 : 0.095) + edgeDip;
        positions.push(wx, y, wz);
        uvs.push(u, s / (isMud ? 6.5 : 14.0));
        if (isMud) {
          const td = getTrailDetailAt(wx, wz);
          const nVar = (noise2D(wx * 0.16, wz * 0.16) - 0.5) * 0.14;
          const dryRidge = Math.min(1, td.ridgeHeight * 5.0);
          const cr = Math.min(1.0, 0.98 + dryRidge * 0.08 + nVar);
          const cg = Math.min(1.0, 0.88 + dryRidge * 0.06 + nVar * 0.7);
          const cb = Math.min(1.0, 0.80 + nVar * 0.5);
          colors.push(cr, cg, cb);
          wetAttrs.push(td.wetness);
        } else {
          colors.push(1, 1, 1);
          wetAttrs.push(0);
        }
      }
    }
    const stride = cols + 1;
    for (let r = 0; r < samples.length - 1; r++) {
      for (let c = 0; c < cols; c++) {
        const a = r * stride + c;
        const b = a + 1;
        const d = a + stride;
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    if (isMud) {
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geo.setAttribute('aWetness', new THREE.Float32BufferAttribute(wetAttrs, 1));
    }
    geo.setIndex(indices);
    geo.computeVertexNormals();
    disposables.push(geo);

    const mesh = new THREE.Mesh(geo, isMud ? mudMaterial : tarMaterial);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    return mesh;
  };

  group.add(buildRoadRibbon(-80, TAR_END_S + 2, false));
  group.add(buildRoadRibbon(TAR_END_S, 760, true));

  // Glossy rain puddles on tar shoulders + turbid red-brown muddy water pools nestled in washed-out gullies/ruts!
  // Feathered radial puddle alpha so mud pools blend smoothly into damp red earth (no sticker edge!)
  const puddleAlphaCanvas = document.createElement('canvas');
  puddleAlphaCanvas.width = 128;
  puddleAlphaCanvas.height = 128;
  const paCtx = puddleAlphaCanvas.getContext('2d')!;
  const paGrad = paCtx.createRadialGradient(64, 64, 14, 64, 64, 62);
  paGrad.addColorStop(0.0, 'rgba(255,255,255,1.0)');
  paGrad.addColorStop(0.58, 'rgba(255,255,255,0.88)');
  paGrad.addColorStop(0.82, 'rgba(255,255,255,0.36)');
  paGrad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  paCtx.fillStyle = paGrad;
  paCtx.fillRect(0, 0, 128, 128);
  const puddleAlphaTex = new THREE.CanvasTexture(puddleAlphaCanvas);
  puddleAlphaTex.needsUpdate = true;
  disposables.push(puddleAlphaTex);

  const puddleGeo = new THREE.CircleGeometry(1.0, 16);
  puddleGeo.rotateX(-Math.PI / 2);
  const puddleMat = new THREE.MeshPhysicalMaterial({
    color: 0x4b2f1e,
    alphaMap: puddleAlphaTex,
    roughness: 0.22,
    metalness: 0.0,
    clearcoat: 0.35,
    clearcoatRoughness: 0.16,
    envMapIntensity: 0.38,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -8,
  });
  const tarPuddleMat = new THREE.MeshPhysicalMaterial({
    color: 0x202d30,
    alphaMap: puddleAlphaTex,
    roughness: 0.14,
    metalness: 0.0,
    clearcoat: 0.45,
    clearcoatRoughness: 0.12,
    envMapIntensity: 0.42,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -8,
  });
  const mudPoolMats: THREE.Matrix4[] = [];
  const tarPuddleMats: THREE.Matrix4[] = [];
  const _pm = new THREE.Matrix4();
  const _pq = new THREE.Quaternion();
  const _pv = new THREE.Vector3();
  const _ps = new THREE.Vector3();

  // Tar road shoulder puddles
  for (let s = 28; s <= TAR_END_S - 6; s += 30) {
    const seed = noise2D(s * 0.21, 3.3);
    if (seed < 0.56) continue;
    const rn = sampleRoadByS(s);
    const rx = rn.tz;
    const rz = -rn.tx;
    const lat = (seed - 0.5) * rn.halfWidth * 1.05;
    const px = rn.x + rx * lat;
    const pz = rn.z + rz * lat;
    const py = groundHeightAt(px, pz) + 0.125;
    _pq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(rn.tx, rn.tz));
    _pv.set(px, py, pz);
    _ps.set(0.85 + seed * 1.05, 1, 1.55 + seed * 1.65);
    _pm.compose(_pv, _pq, _ps);
    tarPuddleMats.push(_pm.clone());
  }
  // Exact physics-matched muddy water pools along red laterite track
  for (const pool of getMudPools()) {
    _pq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), pool.yaw);
    _pv.set(pool.x, pool.waterY + 0.015, pool.z);
    _ps.set(pool.radiusX, 1, pool.radiusZ);
    _pm.compose(_pv, _pq, _ps);
    mudPoolMats.push(_pm.clone());
  }
  let tarPuddleInst: THREE.InstancedMesh | null = null;
  let mudPoolInst: THREE.InstancedMesh | null = null;
  if (tarPuddleMats.length > 0) {
    tarPuddleInst = new THREE.InstancedMesh(puddleGeo, tarPuddleMat, tarPuddleMats.length);
    tarPuddleMats.forEach((m, i) => tarPuddleInst!.setMatrixAt(i, m));
    tarPuddleInst.instanceMatrix.needsUpdate = true;
    tarPuddleInst.renderOrder = 2;
    tarPuddleInst.matrixAutoUpdate = false;
    tarPuddleInst.updateMatrix();
    group.add(tarPuddleInst);
  }
  if (mudPoolMats.length > 0) {
    mudPoolInst = new THREE.InstancedMesh(puddleGeo, puddleMat, mudPoolMats.length);
    mudPoolMats.forEach((m, i) => mudPoolInst!.setMatrixAt(i, m));
    mudPoolInst.instanceMatrix.needsUpdate = true;
    mudPoolInst.renderOrder = 2;
    mudPoolInst.matrixAutoUpdate = false;
    mudPoolInst.updateMatrix();
    group.add(mudPoolInst);
  }
  disposables.push(puddleGeo, puddleMat, tarPuddleMat);

  // Road side stone guard posts & Kerala highway mile markers along tar section
  const postGeo = new THREE.BoxGeometry(0.24, 0.72, 0.24);
  const postMat = new THREE.MeshStandardMaterial({ color: 0xbcb6a8, roughness: 0.94, metalness: 0.0 });
  const postCapMat = new THREE.MeshStandardMaterial({ color: 0xa66b2c, roughness: 0.92, metalness: 0.0 });
  const postPositions: THREE.Matrix4[] = [];
  const capPositions: THREE.Matrix4[] = [];
  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _v = new THREE.Vector3();
  const _sc = new THREE.Vector3(1, 1, 1);
  const _yAxis = new THREE.Vector3(0, 1, 0);

  for (let s = -40; s <= TAR_END_S + 8; s += 16) {
    const n = sampleRoadByS(s);
    const rx = n.tz;
    const rz = -n.tx;
    for (const side of [-1, 1]) {
      const px = n.x + rx * side * (n.halfWidth + 0.9);
      const pz = n.z + rz * side * (n.halfWidth + 0.9);
      const py = groundHeightAt(px, pz);
      _q.setFromAxisAngle(_yAxis, Math.atan2(n.tx, n.tz));
      _v.set(px, py + 0.34, pz);
      _m.compose(_v, _q, _sc);
      postPositions.push(_m.clone());
      _v.set(px, py + 0.72, pz);
      _m.compose(_v, _q, new THREE.Vector3(1.06, 0.18, 1.06));
      capPositions.push(_m.clone());
    }
  }
  const postsInst = new THREE.InstancedMesh(postGeo, postMat, postPositions.length);
  const capsInst = new THREE.InstancedMesh(postGeo, postCapMat, capPositions.length);
  postPositions.forEach((m, i) => postsInst.setMatrixAt(i, m));
  capPositions.forEach((m, i) => capsInst.setMatrixAt(i, m));
  postsInst.instanceMatrix.needsUpdate = true;
  capsInst.instanceMatrix.needsUpdate = true;
  postsInst.castShadow = true;
  postsInst.receiveShadow = true;
  postsInst.matrixAutoUpdate = false;
  postsInst.updateMatrix();
  capsInst.matrixAutoUpdate = false;
  capsInst.updateMatrix();
  group.add(postsInst, capsInst);
  disposables.push(postGeo, postMat, postCapMat);

  // Trail transition wooden signboard at the tar -> mud banana plantation entry
  const signNode = sampleRoadByS(TAR_END_S + 6);
  const signGroup = new THREE.Group();
  const srx = signNode.tz;
  const srz = -signNode.tx;
  const sx = signNode.x - srx * (signNode.halfWidth + 2.2);
  const sz = signNode.z - srz * (signNode.halfWidth + 2.2);
  signGroup.position.set(sx, groundHeightAt(sx, sz), sz);
  signGroup.rotation.y = Math.atan2(signNode.tx, signNode.tz) + Math.PI;
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x523925, roughness: 0.95, metalness: 0.0 });
  const signLegGeo = new THREE.BoxGeometry(0.14, 2.2, 0.14);
  for (const lx of [-0.72, 0.72]) {
    const leg = new THREE.Mesh(signLegGeo, woodMat);
    leg.position.set(lx, 1.1, 0);
    leg.castShadow = true;
    signGroup.add(leg);
  }
  const signBoardTex = createTrailSignTexture();
  const signBoardMat = new THREE.MeshStandardMaterial({ map: signBoardTex, roughness: 0.75 });
  const signBoardGeo = new THREE.BoxGeometry(1.75, 0.72, 0.08);
  const signBoard = new THREE.Mesh(signBoardGeo, signBoardMat);
  signBoard.position.set(0, 1.92, 0);
  signBoard.castShadow = true;
  signGroup.add(signBoard);
  group.add(signGroup);
  disposables.push(woodMat, signLegGeo, signBoardGeo, signBoardTex, signBoardMat);

  // --- 4. STREAM WATER WITH DYNAMIC RIPPLES & LIVE SKY REFLECTION SHADER ---
  const waterMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: timeUniform,
      uSunDir: { value: sunDirection.clone() },
      uMoonDir: { value: _moonDirVec.clone() },
      uSkyZenith: { value: new THREE.Color('#3b72a6') },
      uSkyHorizon: { value: new THREE.Color('#c8dce4') },
      uSunColor: { value: new THREE.Color('#fff0cf') },
      uMoonOpacity: { value: 0.0 },
      uCloudCover: { value: 0.16 },
      uNightFactor: { value: 0.0 },
      uRippleEnabled: waterRippleUniform,
      uRipples: { value: rippleArray },
      uDeepColor: { value: new THREE.Color('#244647') },
      uShallowColor: { value: new THREE.Color('#526e64') },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uMoonDir;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uSunColor;
      uniform float uMoonOpacity;
      uniform float uCloudCover;
      uniform float uNightFactor;
      uniform float uRippleEnabled;
      uniform vec4 uRipples[${MAX_RIPPLES}];
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      varying vec3 vWorldPos;
      varying vec2 vUv;

      void main() {
        vec2 wp = vWorldPos.xz;
        // Gentle mountain stream ripples
        float w1 = sin(wp.x * 1.4 + wp.y * 0.8 + uTime * 2.6) * 0.45 + sin(wp.x * 2.9 - wp.y * 2.1 + uTime * 1.9) * 0.2;
        float w2 = cos(wp.x * 1.9 - wp.y * 1.3 + uTime * 2.1) * 0.45 + cos(wp.x * 0.9 + wp.y * 2.7 - uTime * 1.5) * 0.2;
        float rippleRing = 0.0;
        if (uRippleEnabled > 0.5) {
          for (int i = 0; i < ${MAX_RIPPLES}; i++) {
            vec4 rp = uRipples[i];
            float age = uTime - rp.z;
            if (age > 0.0 && age < 2.8) {
              float d = length(wp - rp.xy);
              float ring = sin((d - age * 2.9) * 9.0) * exp(-abs(d - age * 2.9) * 0.95);
              rippleRing += ring * (1.0 - age / 2.8) * rp.w;
            }
          }
        }
        vec3 n = normalize(vec3((w1 + rippleRing * 1.8) * 0.11, 1.0, (w2 + rippleRing * 1.8) * 0.11));
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndv = max(0.0, dot(viewDir, n));
        float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 4.0);

        // Live reflected sky gradient (captures blue sky, golden sunset, storm overcast & night)
        vec3 reflDir = reflect(-viewDir, n);
        float reflH = clamp(reflDir.y, 0.0, 1.0);
        vec3 reflSky = mix(uSkyHorizon, uSkyZenith, pow(reflH, 0.65));
        float cloudMod = sin(reflDir.x * 6.0 + uTime * 0.08) * cos(reflDir.z * 5.0 - uTime * 0.05) * 0.08 * (1.0 - uCloudCover * 0.4);
        reflSky *= 1.0 + cloudMod;

        // Crisp sun & moonlight water glints
        vec3 sunDir = normalize(uSunDir);
        vec3 halfSun = normalize(sunDir + viewDir);
        float sunVis = smoothstep(-0.08, 0.14, sunDir.y) * (1.0 - uCloudCover * 0.78);
        float sunSpec = pow(max(0.0, dot(n, halfSun)), 96.0) * sunVis;
        vec3 halfMoon = normalize(normalize(uMoonDir) + viewDir);
        float moonSpec = pow(max(0.0, dot(n, halfMoon)), 84.0) * uMoonOpacity;

        float edgeFade = smoothstep(0.0, 0.30, vUv.y) * smoothstep(1.0, 0.70, vUv.y);
        float darkWater = mix(1.0, 0.34, uNightFactor);
        vec3 col = mix(uShallowColor, uDeepColor, edgeFade * 0.78) * darkWater;
        col = mix(col, reflSky, clamp(fresnel * 0.78, 0.06, 0.82));
        col += uSunColor * sunSpec * 0.95;
        col += vec3(0.76, 0.86, 1.0) * moonSpec * 0.62;
        float foam = smoothstep(0.75, 1.0, abs(rippleRing) * 0.8 + (1.0 - edgeFade) * 0.42);
        col = mix(col, mix(vec3(0.84, 0.89, 0.87), vec3(0.28, 0.34, 0.42), uNightFactor), foam * 0.22);
        gl_FragColor = vec4(col, edgeFade * (0.58 + fresnel * 0.26));
      }
    `,
  });
  disposables.push(waterMat);

  for (const c of getStreamCrossings()) {
    const segs = 40;
    const len = 180;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const along = (t - 0.5) * len;
      const meander = Math.sin(along * 0.055) * 6.5 + Math.cos(along * 0.025) * 4.0;
      const cx = c.x + c.tx * along - c.tz * meander;
      const cz = c.z + c.tz * along + c.tx * meander;
      const hw = c.width * 0.56;
      const lx = cx - c.tz * hw;
      const lz = cz + c.tx * hw;
      const rx = cx + c.tz * hw;
      const rz = cz - c.tx * hw;
      positions.push(lx, c.waterY, lz, rx, c.waterY, rz);
      uvs.push(t * 10, 0, t * 10, 1);
    }
    for (let i = 0; i < segs; i++) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const wGeo = new THREE.BufferGeometry();
    wGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    wGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    wGeo.setIndex(indices);
    wGeo.computeVertexNormals();
    const wMesh = new THREE.Mesh(wGeo, waterMat);
    wMesh.renderOrder = 2;
    group.add(wMesh);
    disposables.push(wGeo);
  }

  // --- 5. VOLUMETRIC GOD RAYS (angled morning light shafts through misty valley) ---
  const godRaysGroup = new THREE.Group();
  const rayGeo = new THREE.PlaneGeometry(24, 105);
  const rayMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: timeUniform,
      uColor: { value: new THREE.Color('#ffe0a3') },
      uIntensity: { value: 1.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vUv;
      void main() {
        float xFade = pow(sin(vUv.x * 3.14159), 2.2);
        float yFade = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.15, vUv.y);
        float shimmer = 0.78 + 0.22 * sin(uTime * 0.4 + vUv.x * 8.0);
        float alpha = xFade * yFade * 0.032 * shimmer * uIntensity;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });
  for (let i = 0; i < 6; i++) {
    const ray = new THREE.Mesh(rayGeo, rayMat);
    const rs = 210 + i * 95;
    const rn = sampleRoadByS(rs);
    ray.position.set(rn.x + 56 + (i % 2) * 28, rn.y + 58, rn.z + 24);
    ray.rotation.z = 0.56;
    ray.rotation.y = 0.3 + i * 0.25;
    godRaysGroup.add(ray);
  }
  group.add(godRaysGroup);
  disposables.push(rayGeo, rayMat);

  // --- 6. SHARED INSTANCED FLORA MATERIALS (with LEAF TRANSLUCENCY via onBeforeCompile!) ---
  const addTranslucencyShader = (mat: THREE.MeshStandardMaterial, strength = 0.55) => {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSunDir = { value: sunDirection.clone() };
      shader.uniforms.uTranslucency = translucencyUniform;
      shader.uniforms.uTime = timeUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vLeafWorldPos;
           uniform float uTime;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           // Subtle mountain breeze sway (gentle so shadow maps stay tightly aligned)
           transformed.x += sin(uTime * 0.95 + position.z * 2.0 + instanceMatrix[3][0] * 0.15) * 0.022 * max(0.0, position.y);`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vec4 leafWp = vec4(transformed, 1.0);
           #ifdef USE_INSTANCING
             leafWp = instanceMatrix * leafWp;
           #endif
           vLeafWorldPos = (modelMatrix * leafWp).xyz;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform vec3 uSunDir;
           uniform float uTranslucency;
           varying vec3 vLeafWorldPos;`
        )
        .replace(
          '#include <opaque_fragment>',
          `vec3 leafView = normalize(cameraPosition - vLeafWorldPos);
           float backLight = pow(clamp(dot(-leafView, normalize(uSunDir)), 0.0, 1.0), 2.5);
           outgoingLight += diffuseColor.rgb * vec3(1.15, 1.25, 0.45) * backLight * ${strength.toFixed(2)} * uTranslucency;
           #include <opaque_fragment>`
        );
    };
  };

  // Tea Bush organic textured cushion row (subtle bumpy contour so silhouettes don't look like smooth pebbles)
  const teaGeo = new THREE.SphereGeometry(1.42, 12, 8);
  teaGeo.scale(1.52, 0.54, 1.15);
  const teaPos = teaGeo.attributes.position;
  for (let i = 0; i < teaPos.count; i++) {
    const px = teaPos.getX(i);
    const py = teaPos.getY(i);
    const pz = teaPos.getZ(i);
    const bump = 1 + (noise2D(px * 2.1 + 3.7, pz * 2.1 - 1.9) - 0.5) * 0.24;
    teaPos.setXYZ(i, px * bump, py > 0 ? py * bump : py, pz * bump);
  }
  teaGeo.computeVertexNormals();
  const teaMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.teaBushAlbedo,
    normalMap: textures.teaBushNormal,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughnessMap: textures.teaBushRoughness,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });
  addTranslucencyShader(teaMat, 0.22);
  // Crisp alpha-cut leaf-card crowns over each tea bush so silhouettes read leafy, never smooth blobs
  const teaLeafCardsGeo = buildLeafCardClusterGeo(10, 0.28, 1.56, 0.98, 1.5);

  // Banana Tree (rough fibrous stem + arching matte alpha-cut paddle fronds with normal & roughness 0.70)
  const bananaStemGeo = new THREE.CylinderGeometry(0.11, 0.17, 3.2, 7);
  bananaStemGeo.translate(0, 1.6, 0);
  const bananaStemMat = new THREE.MeshStandardMaterial({
    color: 0x586b3a,
    map: textures.barkAlbedo,
    normalMap: textures.barkNormal,
    roughnessMap: textures.barkRoughness,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });

  const bananaFrondGeo = buildBananaFrondClusterGeo();
  const bananaFrondMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.bananaLeafAlbedo,
    normalMap: textures.bananaLeafNormal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: textures.bananaLeafRoughness,
    alphaTest: 0.34,
    side: THREE.DoubleSide,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });
  addTranslucencyShader(bananaFrondMat, 0.3);

  // Shola Forest Tree (furrowed bark trunk + 38 alpha-cut leaf cards, zero blob spheres!)
  const sholaTrunkGeo = buildTaperedBarkTrunkGeo();
  const sholaTrunkMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.barkAlbedo,
    normalMap: textures.barkNormal,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: textures.barkRoughness,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });

  const sholaCanopyGeo = buildLeafCardClusterGeo(42, 4.35, 3.15, 2.75, 4.5);
  const sholaCanopyMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.leafClusterAlbedo,
    normalMap: textures.leafClusterNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: textures.leafClusterRoughness,
    alphaTest: 0.32,
    side: THREE.DoubleSide,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });
  addTranslucencyShader(sholaCanopyMat, 0.2);

  // Alternate foliage leaf-card material for varied crowns & mixed roadside shrubss
  const sholaCanopyAltMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.leafClusterAltAlbedo,
    normalMap: textures.leafClusterNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: textures.leafClusterRoughness,
    alphaTest: 0.32,
    side: THREE.DoubleSide,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });
  addTranslucencyShader(sholaCanopyAltMat, 0.22);

  // Roadside Grass Tufts (crossed alpha-cut tapered grass blades)
  const grassTuftGeo = buildGrassTuftClusterGeo();
  const grassTuftMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.grassTuftAlbedo,
    alphaTest: 0.28,
    side: THREE.DoubleSide,
    roughness: 0.82,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });

  // Roadside Leafy Bushes (compact lush cluster of angled alpha-cut leaf cards)
  const roadsideBushGeo = buildLeafCardClusterGeo(12, 0.56, 1.15, 1.25, 1.95);
  const roadsideBushMat = sholaCanopyMat;

  // Areca Nut Palm (slender ringed trunk + lush drooping feathery arched Kerala palm crown!)
  const arecaTrunkGeo = new THREE.CylinderGeometry(0.085, 0.14, 6.8, 6);
  arecaTrunkGeo.translate(0, 3.4, 0);
  const arecaTrunkMat = new THREE.MeshStandardMaterial({
    color: 0x8b8672,
    map: textures.barkAlbedo,
    normalMap: textures.barkNormal,
    roughnessMap: textures.barkRoughness,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });
  const arecaCrownGeo = buildArecaCrownGeo();
  const arecaCrownMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.fernAlbedo,
    alphaTest: 0.3,
    side: THREE.DoubleSide,
    roughness: 0.78,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });
  addTranslucencyShader(arecaCrownMat, 0.28);

  // Feathery Tropical Ferns (crossed alpha-cut fern rosettes along cuttings, rocks & streams)
  const fernGeo = buildFernRosetteGeo();
  const fernMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.fernAlbedo,
    alphaTest: 0.3,
    side: THREE.DoubleSide,
    roughness: 0.8,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });
  addTranslucencyShader(fernMat, 0.26);

  // Organic low rounded Red Laterite Soil Cutting Banks + Draped Roots + Gnarly Fallen Branches
  const cuttingBankGeo = new THREE.SphereGeometry(1.0, 12, 8);
  const cbPos = cuttingBankGeo.attributes.position;
  for (let i = 0; i < cbPos.count; i++) {
    let bx = cbPos.getX(i);
    let by = cbPos.getY(i);
    let bz = cbPos.getZ(i);
    const rough = (noise2D(bz * 1.6 + 2.3, bx * 1.9 - 1.1) - 0.5) * 0.24;
    // Wide, low earthen mound flattened underneath and gently sloped toward the road
    bx = bx * 1.45 + rough * 0.5;
    by = by > 0 ? by * 0.95 + rough * 0.22 : by * 0.35;
    bz = bz * 3.8 + rough * 0.4;
    cbPos.setXYZ(i, bx, by, bz);
  }
  cuttingBankGeo.computeVertexNormals();
  const cuttingBankMat = new THREE.MeshStandardMaterial({
    color: 0x8d583a,
    map: textures.mudAlbedo,
    normalMap: textures.mudNormal,
    normalScale: new THREE.Vector2(1.05, 1.05),
    roughnessMap: textures.mudRoughness,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });
  const rootGeo = buildExposedRootGeo();
  const branchCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.95, 0.02, -0.18),
    new THREE.Vector3(-0.25, 0.05, 0.06),
    new THREE.Vector3(0.4, 0.03, -0.05),
    new THREE.Vector3(1.05, 0.0, 0.22),
  ]);
  const branchGeo = new THREE.TubeGeometry(branchCurve, 6, 0.052, 5, false);

  // Three distinct sculpted Western Ghats granite boulder shapes (flat slab, angular block, rounded embedded boulder)
  const rockGeo = buildBoulderGeo(0);
  const rockGeoAngular = buildBoulderGeo(1);
  const rockGeoRounded = buildBoulderGeo(2);
  const pebbleGeo = new THREE.DodecahedronGeometry(1.0, 0);

  const rockMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.rockAlbedo,
    normalMap: textures.rockNormal,
    normalScale: new THREE.Vector2(1.45, 1.45),
    roughnessMap: textures.rockRoughness,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.08,
  });
  // Blend velvet monsoon moss onto upward-facing rock surfaces + subtle POM on GPU
  rockMat.onBeforeCompile = (shader) => {
    shader.uniforms.uRockHeight = { value: textures.rockHeight };
    shader.uniforms.uParallaxEnabled = parallaxUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vRockWorldNormal;
         varying vec3 vRockWorldPos;
         varying vec2 vRockUv;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vec3 localN = normalize(objectNormal);
         #ifdef USE_INSTANCING
           vRockWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * localN);
           vRockWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
         #else
           vRockWorldNormal = normalize(mat3(modelMatrix) * localN);
           vRockWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
         #endif
         vRockUv = uv;`
      );
    if (!isSoftwareGl) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform sampler2D uRockHeight;
           uniform float uParallaxEnabled;
           varying vec3 vRockWorldNormal;
           varying vec3 vRockWorldPos;
           varying vec2 vRockUv;`
        )
        .replace(
          '#include <map_fragment>',
          `vec3 rView = normalize(cameraPosition - vRockWorldPos);
           float rH = texture2D(uRockHeight, vRockUv).r;
           vec2 rUv = mix(vRockUv, vRockUv - rView.xz * (1.0 - rH) * 0.028, uParallaxEnabled);
           #ifdef USE_MAP
             vec4 sampledDiffuseColor = texture2D(map, rUv);
             sampledDiffuseColor.rgb *= mix(1.0, 0.72 + 0.28 * rH, uParallaxEnabled);
             diffuseColor *= sampledDiffuseColor;
           #endif
           float mossCap = smoothstep(0.46, 0.88, vRockWorldNormal.y + (rH - 0.5) * 0.28);
           diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.28, 0.09), mossCap * 0.55);`
        );
    } else {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vRockWorldNormal;`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           float mossCap = smoothstep(0.48, 0.88, vRockWorldNormal.y);
           diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.28, 0.09), mossCap * 0.52);`
        );
    }
  };

  // Soft ground ambient-occlusion / contact shadow discs under tree trunks & boulders
  const groundAoGeo = new THREE.PlaneGeometry(1.0, 1.0);
  groundAoGeo.rotateX(-Math.PI / 2);
  const groundAoMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });

  // --- 6b. DETERMINISTIC TRAIL BOULDERS (EXACT 1:1 WITH sampleBoulderLiftAt PHYSICS!) ---
  const bMats0: THREE.Matrix4[] = [];
  const bMats1: THREE.Matrix4[] = [];
  const bMats2: THREE.Matrix4[] = [];
  const bAoMats: THREE.Matrix4[] = [];
  const summitParkingForRocks = getSummitLayout().parking;
  for (const b of getTrailBoulders()) {
    // Keep summit parking pad & tea shop front clear of blocking boulders
    if (Math.hypot(b.x - summitParkingForRocks.x, b.z - summitParkingForRocks.z) < 13.5) continue;
    const gy = groundHeightAt(b.x, b.z);
    _q.setFromAxisAngle(_yAxis, b.yaw);
    // Embed bottom slightly beneath ground so zero floating cracks even on steep slopes
    _v.set(b.x, gy - b.height * 0.28, b.z);
    _sc.set(b.radiusX * 1.02, b.height * 1.32, b.radiusZ * 1.02);
    _m.compose(_v, _q, _sc);
    if (b.variant === 0) bMats0.push(_m.clone());
    else if (b.variant === 1) bMats1.push(_m.clone());
    else bMats2.push(_m.clone());

    _v.set(b.x, gy + 0.09, b.z);
    _sc.set(b.radiusX * 2.5, 1, b.radiusZ * 2.5);
    _m.compose(_v, _q, _sc);
    bAoMats.push(_m.clone());
  }
  const addStaticInst = (geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[], castShadow: boolean, renderOrder = 0) => {
    if (mats.length === 0) return;
    const im = new THREE.InstancedMesh(geo, mat, mats.length);
    for (let i = 0; i < mats.length; i++) im.setMatrixAt(i, mats[i]);
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = castShadow;
    im.receiveShadow = true;
    im.matrixAutoUpdate = false;
    im.updateMatrix();
    im.computeBoundingSphere();
    if (renderOrder !== 0) im.renderOrder = renderOrder;
    group.add(im);
  };
  addStaticInst(rockGeo, rockMat, bMats0, !isSoftwareGl);
  addStaticInst(rockGeoAngular, rockMat, bMats1, !isSoftwareGl);
  addStaticInst(rockGeoRounded, rockMat, bMats2, !isSoftwareGl);
  addStaticInst(groundAoGeo, groundAoMat, bAoMats, false, 1);

  // --- 6c. PERSISTENT TYRE TRACK RING BUFFER (stamps lasting chevron ruts behind vehicle) ---
  const MAX_TRACKS = isSoftwareGl ? 600 : 1600;
  const trackGeo = new THREE.PlaneGeometry(0.46, 0.72);
  trackGeo.rotateX(-Math.PI / 2);
  const trackMat = new THREE.MeshBasicMaterial({
    map: textures.tyreTrackAlbedo,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -6,
  });
  const trackMesh = new THREE.InstancedMesh(trackGeo, trackMat, MAX_TRACKS);
  trackMesh.count = 0;
  trackMesh.frustumCulled = false;
  trackMesh.renderOrder = 3;
  group.add(trackMesh);
  let trackCursor = 0;
  let trackCount = 0;
  const _tColor = new THREE.Color();

  const stampTyreTrack = (x: number, y: number, z: number, heading: number, wetness: number) => {
    _q.setFromAxisAngle(_yAxis, heading);
    const ty = groundHeightAt(x, z) + 0.108;
    _v.set(x, Math.max(ty, y + 0.025), z);
    _sc.set(1, 1, 1.0 + wetness * 0.25);
    _m.compose(_v, _q, _sc);
    trackMesh.setMatrixAt(trackCursor, _m);
    const shade = 0.78 - wetness * 0.34;
    _tColor.setRGB(shade * 1.15, shade * 0.85, shade * 0.72);
    trackMesh.setColorAt(trackCursor, _tColor);
    trackMesh.instanceMatrix.needsUpdate = true;
    if (trackMesh.instanceColor) trackMesh.instanceColor.needsUpdate = true;
    trackCursor = (trackCursor + 1) % MAX_TRACKS;
    if (trackCount < MAX_TRACKS) {
      trackCount++;
      trackMesh.count = trackCount;
    }
  };

  disposables.push(
    teaGeo, teaLeafCardsGeo, teaMat, bananaStemGeo, bananaStemMat, bananaFrondGeo, bananaFrondMat,
    arecaTrunkGeo, arecaTrunkMat, arecaCrownGeo, arecaCrownMat, fernGeo, fernMat,
    cuttingBankGeo, cuttingBankMat, rootGeo, branchGeo,
    sholaTrunkGeo, sholaTrunkMat, sholaCanopyGeo, sholaCanopyMat, sholaCanopyAltMat,
    grassTuftGeo, grassTuftMat, roadsideBushGeo,
    rockGeo, rockGeoAngular, rockGeoRounded, pebbleGeo, rockMat,
    groundAoGeo, groundAoMat, trackGeo, trackMat
  );

  // --- 7. CHUNK STREAMING MANAGER (64m x 64m chunks around vehicle, preset-scaled density) ---
  const chunks = new Map<string, ChunkEntry>();
  let currentPreset: GraphicsPreset = isSoftwareGl ? 'low' : 'high';
  let activeRadius = isSoftwareGl ? 2 : 3;

  const buildChunk = (cx: number, cz: number): ChunkEntry => {
    const key = `${cx},${cz}`;
    const cGroup = new THREE.Group();
    const geos: THREE.BufferGeometry[] = [];
    const instancedMeshes: THREE.InstancedMesh[] = [];
    const microMeshes: THREE.InstancedMesh[] = [];
    const midMeshes: THREE.InstancedMesh[] = [];
    const x0 = cx * CHUNK_SIZE;
    const z0 = cz * CHUNK_SIZE;

    // Terrain mesh for this chunk
    const segs = isSoftwareGl ? 14 : 20;
    const tGeo = new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, segs, segs);
    tGeo.rotateX(-Math.PI / 2);
    tGeo.translate(x0 + CHUNK_SIZE * 0.5, 0, z0 + CHUNK_SIZE * 0.5);
    const pos = tGeo.attributes.position;
    const colors = new Float32Array(pos.count * 3);

    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i);
      const wz = pos.getZ(i);
      const road = getRoadInfo(wx, wz);
      // Depress visual terrain vertices right under the roadbed centerline so asphalt/mud never get occluded
      const roadBedDrop =
        road.distance < road.halfWidth * 1.0
          ? -0.28
          : road.distance < road.halfWidth + 2.6
          ? -0.28 * (1 - (road.distance - road.halfWidth * 1.0) / 2.6)
          : 0;
      const wy = groundHeightAt(wx, wz) + roadBedDrop;
      pos.setY(i, wy);
      const biome = getBiomeAt(wx, wz);
      const nVar = (noise2D(wx * 0.08, wz * 0.08) - 0.5) * 0.14;

      if (road.surface === 'stream') {
        tmpCol.setRGB(0.45 + nVar * 0.3, 0.40 + nVar * 0.25, 0.34);
      } else if (road.distance < road.halfWidth + 2.8 && road.mudFactor > 0.2) {
        tmpCol.setRGB(0.86 + nVar * 0.4, 0.65 + nVar * 0.3, 0.46);
      } else if (biome === 'tea') {
        // Natural muted olive-green Munnar tea hillside base tint (multiplies grassAlbedo)
        const terraceStripe = 0.92 + 0.14 * Math.sin(wy * 1.9);
        tmpCol.setRGB((0.80 + nVar * 0.35) * terraceStripe, (0.94 + nVar * 0.3) * terraceStripe, 0.72);
      } else if (biome === 'banana') {
        tmpCol.setRGB(0.84 + nVar * 0.3, 0.90 + nVar * 0.3, 0.68);
      } else if (biome === 'shola') {
        tmpCol.setRGB(0.60 + nVar * 0.25, 0.72 + nVar * 0.25, 0.56);
      } else {
        tmpCol.setRGB(0.82 + nVar * 0.25, 0.84 + nVar * 0.25, 0.72);
      }
      colors[i * 3] = tmpCol.r;
      colors[i * 3 + 1] = tmpCol.g;
      colors[i * 3 + 2] = tmpCol.b;
    }
    tGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    tGeo.computeVertexNormals();
    tGeo.computeBoundingSphere();
    geos.push(tGeo);

    const chunkSphere = tGeo.boundingSphere
      ? tGeo.boundingSphere.clone()
      : new THREE.Sphere(new THREE.Vector3(x0 + CHUNK_SIZE * 0.5, 0, z0 + CHUNK_SIZE * 0.5), CHUNK_SIZE * 0.8);
    // Pad generously upward/outward for tall shola canopies & areca crowns so zero edge popping ever happens
    chunkSphere.radius += 22;

    const tMesh = new THREE.Mesh(tGeo, terrainMat);
    tMesh.receiveShadow = true;
    tMesh.matrixAutoUpdate = false;
    tMesh.updateMatrix();
    cGroup.add(tMesh);

    // Populate instanced flora, roadside stones & soft ground AO decals deterministically
    const teaMatrices: THREE.Matrix4[] = [];
    const teaColors: THREE.Color[] = [];
    const bananaMatrices: THREE.Matrix4[] = [];
    const bananaColors: THREE.Color[] = [];
    const arecaMatrices: THREE.Matrix4[] = [];
    const arecaColors: THREE.Color[] = [];
    const sholaTrunkMats: THREE.Matrix4[] = [];
    const sholaMatricesA: THREE.Matrix4[] = [];
    const sholaColorsA: THREE.Color[] = [];
    const sholaMatricesB: THREE.Matrix4[] = [];
    const sholaColorsB: THREE.Color[] = [];
    const rockMatrices: THREE.Matrix4[] = [];
    const stoneMatrices: THREE.Matrix4[] = [];
    const gravelMatrices: THREE.Matrix4[] = [];
    const cuttingMatrices: THREE.Matrix4[] = [];
    const rootMatrices: THREE.Matrix4[] = [];
    const branchMatrices: THREE.Matrix4[] = [];
    const fernMatrices: THREE.Matrix4[] = [];
    const fernColors: THREE.Color[] = [];
    const grassTuftMatrices: THREE.Matrix4[] = [];
    const grassTuftColors: THREE.Color[] = [];
    const bushMatricesA: THREE.Matrix4[] = [];
    const bushColorsA: THREE.Color[] = [];
    const bushMatricesB: THREE.Matrix4[] = [];
    const bushColorsB: THREE.Color[] = [];
    const aoMatrices: THREE.Matrix4[] = [];

    const gridStep = isSoftwareGl ? 6.8 : currentPreset === 'low' ? 6.2 : currentPreset === 'medium' ? 5.2 : 4.65;
    for (let gx = x0 + 2; gx < x0 + CHUNK_SIZE - 1; gx += gridStep) {
      for (let gz = z0 + 2; gz < z0 + CHUNK_SIZE - 1; gz += gridStep) {
        const jx = gx + (noise2D(gx * 0.71, gz * 0.31) - 0.5) * 3.4;
        const jz = gz + (noise2D(gx * 0.29, gz * 0.83) - 0.5) * 3.4;
        if (Math.hypot(jx, jz - 220) > WORLD_RADIUS - 20) continue;

        const road = getRoadInfo(jx, jz);
        if (road.surface === 'stream') continue;
        // Keep road & narrow trail bed clear of tree trunks
        if (road.distance < road.halfWidth + 2.0) continue;

        const wy = groundHeightAt(jx, jz);
        const biome = getBiomeAt(jx, jz);
        const pick = noise2D(jx * 0.43 + 9, jz * 0.43 - 4);
        const scale = 0.85 + pick * 0.35;
        const yaw = pick * Math.PI * 2;
        _q.setFromAxisAngle(_yAxis, yaw);

        const pushShola = (posY: number, sx: number, sy: number, sz: number, col: THREE.Color, aoRad: number) => {
          _v.set(jx, posY, jz);
          _sc.set(sx, sy, sz);
          _m.compose(_v, _q, _sc);
          const mClone = _m.clone();
          sholaTrunkMats.push(mClone);
          if (pick > 0.52) {
            sholaMatricesA.push(mClone);
            sholaColorsA.push(col);
          } else {
            sholaMatricesB.push(mClone);
            sholaColorsB.push(col);
          }
          _v.set(jx, wy + 0.05, jz);
          _sc.set(aoRad, 1, aoRad);
          _m.compose(_v, _q, _sc);
          aoMatrices.push(_m.clone());
        };

        if (biome === 'tea' && road.distance > road.halfWidth + 2.5) {
          const rowWave = Math.sin(wy * 1.45 + jx * 0.08);
          if (rowWave > -0.62) {
            _v.set(jx, wy + 0.06, jz);
            _sc.set(scale * 1.42, scale * (0.85 + 0.22 * pick), scale * 1.12);
            _m.compose(_v, _q, _sc);
            teaMatrices.push(_m.clone());
            teaColors.push(new THREE.Color().setHSL(0.24 + (pick - 0.5) * 0.05, 0.32, 0.72 + pick * 0.22));
          } else if (pick > 0.78) {
            pushShola(
              wy - 0.15,
              scale * (0.82 + pick * 0.35),
              scale * (0.82 + pick * 0.28),
              scale * (0.82 + pick * 0.35),
              new THREE.Color().setHSL(0.25 + (pick - 0.5) * 0.09, 0.28 + pick * 0.12, 0.68 + pick * 0.24),
              4.8 * scale
            );
          }
        } else if (biome === 'banana') {
          if (road.distance < road.halfWidth + 24 && pick > 0.58) {
            // Iconic slender Kerala areca nut palms rising cleanly above banana estates & red soil cuts
            _v.set(jx, wy - 0.14, jz);
            _sc.set(scale * 0.95, scale * (0.86 + pick * 0.45), scale * 0.95);
            _m.compose(_v, _q, _sc);
            arecaMatrices.push(_m.clone());
            arecaColors.push(new THREE.Color().setHSL(0.26 + (pick - 0.5) * 0.04, 0.36, 0.72 + pick * 0.22));
            _v.set(jx, wy + 0.05, jz);
            _sc.set(2.4 * scale, 1, 2.4 * scale);
            _m.compose(_v, _q, _sc);
            aoMatrices.push(_m.clone());
          } else if (road.distance < road.halfWidth + 20 && pick > 0.16) {
            _v.set(jx, wy - 0.08, jz);
            _sc.set(scale * 1.12, scale * (0.92 + pick * 0.35), scale * 1.12);
            _m.compose(_v, _q, _sc);
            bananaMatrices.push(_m.clone());
            bananaColors.push(new THREE.Color().setHSL(0.24 + (pick - 0.5) * 0.04, 0.34, 0.76 + pick * 0.22));
          } else if (road.distance > road.halfWidth + 16 && pick < 0.16 && Math.sin(wy * 1.3) > 0.0) {
            // Distant hillside tea slope terraces visible above the banana valley track
            _v.set(jx, wy + 0.05, jz);
            _sc.set(scale * 1.5, scale * 0.88, scale * 1.2);
            _m.compose(_v, _q, _sc);
            teaMatrices.push(_m.clone());
            teaColors.push(new THREE.Color().setHSL(0.25, 0.32, 0.74));
          } else if (pick > 0.52) {
            pushShola(
              wy - 0.2,
              scale * 1.08,
              scale * 1.12,
              scale * 1.08,
              new THREE.Color().setHSL(0.24 + (pick - 0.5) * 0.08, 0.28, 0.66 + pick * 0.22),
              5.4 * scale
            );
          }
        } else if (biome === 'shola' && pick > 0.30) {
          pushShola(
            wy - 0.25,
            scale * 1.25,
            scale * (1.0 + pick * 0.42),
            scale * 1.25,
            new THREE.Color().setHSL(0.26 + (pick - 0.5) * 0.09, 0.26, 0.64 + pick * 0.22),
            6.0 * scale
          );
        }

        // Occasional mossy granite rock outcrops along hillside slopes + soft ground AO
        if (pick > 0.86 && road.distance > road.halfWidth + 1.8) {
          const rsx = 0.65 + pick * 0.85;
          const rsz = 0.58 + pick * 0.74;
          _v.set(jx, wy + 0.06, jz);
          _sc.set(rsx, 0.45 + pick * 0.58, rsz);
          _m.compose(_v, _q, _sc);
          rockMatrices.push(_m.clone());

          _v.set(jx, wy + 0.04, jz);
          _sc.set(rsx * 2.8, 1, rsz * 2.8);
          _m.compose(_v, _q, _sc);
          aoMatrices.push(_m.clone());
        }
      }
    }

    // Dense roadside detail: red soil cuttings, exposed roots, mossy rock faces, ferns, tall grass, fallen branches & gravel
    const zMin = z0;
    const zMax = z0 + CHUNK_SIZE;
    const sStep = isSoftwareGl ? 2.4 : currentPreset === 'low' ? 2.2 : currentPreset === 'medium' ? 1.65 : 1.25;
    for (let s = -40; s <= 740; s += sStep) {
      const rn = sampleRoadByS(s);
      if (rn.x < x0 - 9 || rn.x > x0 + CHUNK_SIZE + 9 || rn.z < zMin - 9 || rn.z > zMax + 9) {
        continue;
      }
      const rx = rn.tz;
      const rz = -rn.tx;
      const rYaw = Math.atan2(rn.tx, rn.tz);

      // Loose gravel & pebbles scattered on mud track (centre ridge, shoulders, dry patches & stream beds)
      if (rn.mudFactor > 0.28) {
        const gCount = isSoftwareGl ? 2 : currentPreset === 'high' ? 5 : 3;
        for (let gi = 0; gi < gCount; gi++) {
          const gSeed = noise2D(s * 1.13 + gi * 17.3, gi * 7.7);
          const latChoice = gi % 3 === 0 ? (gSeed - 0.5) * 0.8 : (gSeed > 0.5 ? 1 : -1) * (rn.halfWidth * (0.6 + gSeed * 0.45));
          const px = rn.x + rx * latChoice;
          const pz = rn.z + rz * latChoice;
          if (px < x0 || px >= x0 + CHUNK_SIZE || pz < z0 || pz >= z0 + CHUNK_SIZE) continue;
          const py = groundHeightAt(px, pz) + 0.088;
          const gs = 0.045 + gSeed * 0.085;
          _q.setFromAxisAngle(_yAxis, gSeed * Math.PI * 2);
          _v.set(px, py + gs * 0.2, pz);
          _sc.set(gs * (1 + gSeed * 0.6), gs * 0.55, gs * (0.8 + (1 - gSeed) * 0.6));
          _m.compose(_v, _q, _sc);
          gravelMatrices.push(_m.clone());
        }
      }

      for (const side of [-1, 1]) {
        const seedVal = noise2D(s * 0.37 + side * 13, side * 5.7);
        const edgeDist = rn.halfWidth + 0.24 + seedVal * 1.95;
        const px = rn.x + rx * side * edgeDist;
        const pz = rn.z + rz * side * edgeDist;
        if (px < x0 || px >= x0 + CHUNK_SIZE || pz < z0 || pz >= z0 + CHUNK_SIZE) continue;
        const roadCheck = getRoadInfo(px, pz);
        if (roadCheck.surface === 'stream') continue;
        const py = groundHeightAt(px, pz);
        _q.setFromAxisAngle(_yAxis, seedVal * Math.PI * 2);

        // Tall grassy clump along shoulder
        const gScale = 0.85 + seedVal * 0.82;
        _v.set(px, py - 0.06, pz);
        _sc.set(gScale * 1.3, gScale * (0.9 + seedVal * 0.55), gScale * 1.3);
        _m.compose(_v, _q, _sc);
        grassTuftMatrices.push(_m.clone());
        grassTuftColors.push(new THREE.Color().setHSL(0.22 + (seedVal - 0.5) * 0.06, 0.24 + seedVal * 0.14, 0.78 + seedVal * 0.18));

        // Feathery tropical ferns framing the Kerala mud track cuttings & damp stream edges
        if (rn.mudFactor > 0.2 && seedVal > 0.3) {
          const fDist = rn.halfWidth + 0.52 + seedVal * 1.5;
          const fx = rn.x + rx * side * fDist;
          const fz = rn.z + rz * side * fDist;
          if (fx >= x0 && fx < x0 + CHUNK_SIZE && fz >= z0 && fz < z0 + CHUNK_SIZE) {
            const fy = groundHeightAt(fx, fz);
            const fs = 0.72 + seedVal * 0.72;
            _q.setFromAxisAngle(_yAxis, seedVal * Math.PI * 2 + 0.6);
            _v.set(fx, fy - 0.05, fz);
            _sc.set(fs * 1.15, fs * 1.0, fs * 1.15);
            _m.compose(_v, _q, _sc);
            fernMatrices.push(_m.clone());
            fernColors.push(new THREE.Color().setHSL(0.25 + (seedVal - 0.5) * 0.04, 0.34, 0.74 + seedVal * 0.2));
          }
        }

        // Organic red laterite soil embankments + draped roots ONLY on genuine uphill hill cuts
        if (rn.mudFactor > 0.5 && Math.abs((s % 8) - 0) < sStep) {
          const cDist = rn.halfWidth + 2.35;
          const cxPos = rn.x + rx * side * cDist;
          const czPos = rn.z + rz * side * cDist;
          const hillDiff = groundHeightAt(cxPos + rx * side * 3.0, czPos + rz * side * 3.0) - rn.y;
          if (
            cxPos >= x0 && cxPos < x0 + CHUNK_SIZE && czPos >= z0 && czPos < z0 + CHUNK_SIZE &&
            hillDiff > 0.55
          ) {
            const cy = groundHeightAt(cxPos, czPos);
            _q.setFromAxisAngle(_yAxis, rYaw + (side > 0 ? Math.PI : 0));
            _v.set(cxPos, cy + 0.16, czPos);
            _sc.set(0.88 + seedVal * 0.36, 0.72 + Math.min(0.85, hillDiff * 0.35), 0.9 + seedVal * 0.32);
            _m.compose(_v, _q, _sc);
            cuttingMatrices.push(_m.clone());

            // Draped tree roots hugging the earthen slope
            if (seedVal > 0.42) {
              _v.set(cxPos - rx * side * 0.72, cy + 0.32, czPos - rz * side * 0.72);
              _sc.set(0.85 + seedVal * 0.25, 0.75 + seedVal * 0.25, 0.95);
              _m.compose(_v, _q, _sc);
              rootMatrices.push(_m.clone());
            }
          }
        }

        // Fallen gnarly branches pressed flush along mud trail shoulders
        const brSeed = noise2D(s * 0.53 - side * 19, side * 9.1);
        if (rn.mudFactor > 0.38 && brSeed > 0.80) {
          const bDist = rn.halfWidth + 0.08 + (brSeed - 0.80) * 4.5;
          const bx = rn.x + rx * side * bDist;
          const bz = rn.z + rz * side * bDist;
          if (bx >= x0 && bx < x0 + CHUNK_SIZE && bz >= z0 && bz < z0 + CHUNK_SIZE) {
            const by = groundHeightAt(bx, bz) + 0.025;
            _q.setFromAxisAngle(_yAxis, brSeed * Math.PI * 2);
            _v.set(bx, by, bz);
            _sc.set(0.7 + (brSeed - 0.78) * 2.2, 0.85, 0.85);
            _m.compose(_v, _q, _sc);
            branchMatrices.push(_m.clone());
          }
        }

        // Scattered roadside stones & cobbles along verges and mud banks
        const rSeed = noise2D(s * 0.83 + side * 21, side * 3.1);
        if (rSeed > 0.50) {
          const rDist = rn.halfWidth + 0.32 + (rSeed - 0.5) * 2.0;
          const stx = rn.x + rx * side * rDist;
          const stz = rn.z + rz * side * rDist;
          if (stx >= x0 && stx < x0 + CHUNK_SIZE && stz >= z0 && stz < z0 + CHUNK_SIZE) {
            const sty = groundHeightAt(stx, stz);
            const sx = 0.18 + rSeed * 0.34;
            const sy = 0.10 + rSeed * 0.18;
            const sz = 0.16 + (1 - rSeed * 0.4) * 0.32;
            _q.setFromAxisAngle(_yAxis, rSeed * Math.PI * 2);
            _v.set(stx, sty + sy * 0.25, stz);
            _sc.set(sx, sy, sz);
            _m.compose(_v, _q, _sc);
            stoneMatrices.push(_m.clone());
          }
        }

        // Intermittent leafy roadside shrub / bush further back on verge
        const bSeed = noise2D(s * 0.61 - side * 7, side * 11.3);
        if (bSeed > 0.38) {
          const bDist = rn.halfWidth + 1.45 + bSeed * 1.8;
          const bx = rn.x + rx * side * bDist;
          const bz = rn.z + rz * side * bDist;
          if (bx >= x0 && bx < x0 + CHUNK_SIZE && bz >= z0 && bz < z0 + CHUNK_SIZE) {
            const by = groundHeightAt(bx, bz);
            const bs = 0.82 + bSeed * 0.72;
            _q.setFromAxisAngle(_yAxis, bSeed * Math.PI * 2);
            _v.set(bx, by - 0.12, bz);
            _sc.set(bs * 1.15, bs * 0.9, bs * 1.15);
            _m.compose(_v, _q, _sc);
            const col = new THREE.Color().setHSL(0.24 + (bSeed - 0.5) * 0.08, 0.24, 0.74 + bSeed * 0.2);
            if (bSeed > 0.68) {
              bushMatricesB.push(_m.clone());
              bushColorsB.push(col);
            } else {
              bushMatricesA.push(_m.clone());
              bushColorsA.push(col);
            }
          }
        }
      }
    }

    const addInst = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      mats: THREE.Matrix4[],
      cols?: THREE.Color[],
      castShadow = false,
      receiveShadow = true,
      tier: 'hero' | 'mid' | 'micro' = 'hero'
    ) => {
      if (mats.length === 0) return;
      const im = new THREE.InstancedMesh(geo, mat, mats.length);
      for (let i = 0; i < mats.length; i++) {
        im.setMatrixAt(i, mats[i]);
        if (cols) im.setColorAt(i, cols[i]);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.castShadow = castShadow;
      im.receiveShadow = receiveShadow;
      im.userData.baseCastShadow = castShadow;
      im.matrixAutoUpdate = false;
      im.updateMatrix();
      im.computeBoundingSphere();
      instancedMeshes.push(im);
      if (tier === 'micro') microMeshes.push(im);
      else if (tier === 'mid') midMeshes.push(im);
      cGroup.add(im);
    };

    const castFloraShadow = currentPreset !== 'low';
    addInst(teaGeo, teaMat, teaMatrices, teaColors, false, true, 'hero');
    addInst(teaLeafCardsGeo, sholaCanopyMat, teaMatrices, teaColors, false, true, 'mid');
    addInst(bananaStemGeo, bananaStemMat, bananaMatrices, undefined, castFloraShadow, true, 'hero');
    addInst(bananaFrondGeo, bananaFrondMat, bananaMatrices, bananaColors, castFloraShadow, true, 'hero');
    addInst(arecaTrunkGeo, arecaTrunkMat, arecaMatrices, undefined, castFloraShadow, true, 'hero');
    addInst(arecaCrownGeo, arecaCrownMat, arecaMatrices, arecaColors, castFloraShadow, true, 'hero');
    addInst(sholaTrunkGeo, sholaTrunkMat, sholaTrunkMats, undefined, true, true, 'hero');
    addInst(sholaCanopyGeo, sholaCanopyMat, sholaMatricesA, sholaColorsA, castFloraShadow, true, 'hero');
    addInst(sholaCanopyGeo, sholaCanopyAltMat, sholaMatricesB, sholaColorsB, castFloraShadow, true, 'hero');
    addInst(fernGeo, fernMat, fernMatrices, fernColors, false, true, 'micro');
    addInst(grassTuftGeo, grassTuftMat, grassTuftMatrices, grassTuftColors, false, true, 'micro');
    addInst(roadsideBushGeo, roadsideBushMat, bushMatricesA, bushColorsA, false, true, 'mid');
    addInst(roadsideBushGeo, sholaCanopyAltMat, bushMatricesB, bushColorsB, false, true, 'mid');
    addInst(cuttingBankGeo, cuttingBankMat, cuttingMatrices, undefined, castFloraShadow, true, 'hero');
    addInst(rootGeo, sholaTrunkMat, rootMatrices, undefined, false, true, 'micro');
    addInst(branchGeo, sholaTrunkMat, branchMatrices, undefined, false, true, 'micro');
    addInst(rockGeoAngular, rockMat, rockMatrices, undefined, true, true, 'hero');
    addStaticOrChunkRocks(addInst, rockGeo, rockMat, stoneMatrices, pebbleGeo, gravelMatrices);
    const prevAoCount = cGroup.children.length;
    addInst(groundAoGeo, groundAoMat, aoMatrices, undefined, false, false, 'micro');
    if (cGroup.children.length > prevAoCount) {
      cGroup.children[cGroup.children.length - 1].renderOrder = 1;
    }

    group.add(cGroup);
    return {
      key,
      cx,
      cz,
      group: cGroup,
      geometries: geos,
      instancedMeshes,
      microMeshes,
      midMeshes,
      boundingSphere: chunkSphere,
    };
  };

  let lastChunkX = Number.NaN;
  let lastChunkZ = Number.NaN;

  const disposeChunk = (entry: ChunkEntry) => {
    group.remove(entry.group);
    entry.instancedMeshes.forEach((im) => im.dispose());
    entry.geometries.forEach((g) => g.dispose());
  };

  const ensureChunks = (vx: number, vz: number) => {
    const ccx = Math.floor(vx / CHUNK_SIZE);
    const ccz = Math.floor(vz / CHUNK_SIZE);
    if (ccx === lastChunkX && ccz === lastChunkZ) return;
    lastChunkX = ccx;
    lastChunkZ = ccz;

    // Load within activeRadius; keep alive through a 1-chunk hysteresis band to prevent border thrashing/popping
    const unloadRadius = activeRadius + 1;
    for (let dx = -activeRadius; dx <= activeRadius; dx++) {
      for (let dz = -activeRadius; dz <= activeRadius; dz++) {
        const cx = ccx + dx;
        const cz = ccz + dz;
        const key = `${cx},${cz}`;
        if (!chunks.has(key)) {
          chunks.set(key, buildChunk(cx, cz));
        }
      }
    }
    for (const [key, entry] of chunks.entries()) {
      if (Math.abs(entry.cx - ccx) > unloadRadius || Math.abs(entry.cz - ccz) > unloadRadius) {
        disposeChunk(entry);
        chunks.delete(key);
      }
    }
  };

  // Pre-build initial spawn chunks so frame 1 is complete
  const startNode = sampleRoadByS(14);
  ensureChunks(startNode.x, startNode.z);

  const addWaterRipple = (x: number, z: number, elapsed: number, strength = 1.0) => {
    rippleArray[rippleCursor].set(x, z, elapsed, strength);
    rippleCursor = (rippleCursor + 1) % MAX_RIPPLES;
  };

  // Living Munnar extras: lit village cottages, rain-boosted waterfalls, post-rain rainbow, dusk crossing elephant
  const worldExtras = createWorldExtras();
  group.add(worldExtras.group);
  // Hilltop destination: summit parking, railing, mist sea, Western Ghats, Kerala tea shop & night campfire
  const summitScene = createSummitScene();
  group.add(summitScene.group);
  let lastTarWet = -1;
  let lastPuddleFill = -1;
  const _tarColorDry = new THREE.Color(0xffffff);
  const _tarColorWet = new THREE.Color(0x889399);
  const _mudColorDry = new THREE.Color(0xffffff);
  const _mudColorWet = new THREE.Color(0xa68978);
  const _frustum = new THREE.Frustum();
  const _projScreenMatrix = new THREE.Matrix4();
  let lastLodX = Number.NaN;
  let lastLodZ = Number.NaN;
  let lastLodChunkCount = -1;

  const update: MunnarWorld['update'] = (vx, vz, elapsed, opts) => {
    timeUniform.value = elapsed;
    parallaxUniform.value = opts.parallaxMud ? 1.0 : 0.0;
    translucencyUniform.value = opts.leafTranslucency ? 1.0 : 0.0;
    waterRippleUniform.value = opts.waterRipples ? 1.0 : 0.0;
    skyMesh.position.set(vx, 0, vz);
    ensureChunks(vx, vz);

    const pal = opts.palette;
    const rainAmt = opts.rainIntensity ?? 0;
    const wetAmt = opts.wetness ?? 0;
    const puddleFill = opts.puddleFill ?? 0;

    if (pal) {
      sunDirection.set(pal.sunDir[0], pal.sunDir[1], pal.sunDir[2]).normalize();
      _moonDirVec.set(pal.moonDir[0], pal.moonDir[1], pal.moonDir[2]).normalize();

      const atmo = realisticSky.update({
        vx,
        vz,
        elapsed,
        palette: pal,
        sunDir: sunDirection,
        moonDir: _moonDirVec,
        rainIntensity: rainAmt,
        lightningFlash: opts.lightningFlash ?? 0,
        cloudCover: pal.cloudCover,
        morningMistFactor: pal.morningMistFactor,
      });

      // Keep mountain stream shaders synced with the live sky dome & moon/sun specular
      waterMat.uniforms.uSunDir.value.copy(sunDirection);
      waterMat.uniforms.uMoonDir.value.copy(_moonDirVec);
      waterMat.uniforms.uSkyZenith.value.set(pal.zenithColor);
      waterMat.uniforms.uSkyHorizon.value.set(pal.horizonColor);
      waterMat.uniforms.uSunColor.value.set(pal.sunColor);
      waterMat.uniforms.uMoonOpacity.value = pal.moonOpacity;
      waterMat.uniforms.uCloudCover.value = atmo.cloudDensity;
      waterMat.uniforms.uNightFactor.value = pal.nightFactor;

      godRaysGroup.visible = opts.godRays && atmo.crepuscularStrength > 0.06;
      rayMat.uniforms.uColor.value.set(pal.mistWarmColor);
      rayMat.uniforms.uIntensity.value = atmo.crepuscularStrength;

      // Blend distant Western Ghats silhouettes into live aerial perspective haze color
      _ridgeHazeCol.set(pal.horizonColor);
      for (let i = 0; i < ridgeRingEntries.length; i++) {
        const rr = ridgeRingEntries[i];
        _ridgeBaseCol.copy(rr.day).lerp(rr.night, Math.min(1, pal.nightFactor * 0.92 + pal.duskFactor * 0.25));
        const hazeAmt = (i === 0 ? 0.22 : 0.44) + atmo.mistDensity * 0.28 + rainAmt * 0.16;
        rr.mat.color.copy(_ridgeBaseCol).lerp(_ridgeHazeCol, Math.min(0.82, hazeAmt));
      }
    } else {
      godRaysGroup.visible = opts.godRays;
    }

    // Wet darker road & glossy rainwater runoff during and after rain (scale envMap down at night so puddles never glow grey)
    const nightEnvScale = 1.0 - (pal?.nightFactor ?? 0) * 0.85;
    if (Math.abs(wetAmt - lastTarWet) > 0.02) {
      lastTarWet = wetAmt;
      tarMaterial.color.copy(_tarColorDry).lerp(_tarColorWet, wetAmt);
      tarMaterial.roughness = 1.0 - wetAmt * 0.62;
      mudMaterial.color.copy(_mudColorDry).lerp(_mudColorWet, wetAmt);
    }
    tarMaterial.envMapIntensity = wetAmt * 0.65 * nightEnvScale;
    mudMaterial.envMapIntensity = (0.18 + wetAmt * 0.34) * nightEnvScale;
    tarPuddleMat.envMapIntensity = 0.72 * nightEnvScale;
    puddleMat.envMapIntensity = 0.56 * nightEnvScale;

    // Fill tar puddles & muddy trail pools as monsoon rain builds
    if (Math.abs(puddleFill - lastPuddleFill) > 0.04) {
      lastPuddleFill = puddleFill;
      tarPuddleMat.opacity = 0.34 + puddleFill * 0.46;
      puddleMat.opacity = 0.68 + puddleFill * 0.24;
      if (tarPuddleInst) tarPuddleInst.visible = true;
      if (mudPoolInst) mudPoolInst.visible = true;
    }

    // Lossless shadow & distant micro-detail LOD (dirty-checked: only re-evaluates when moved > 2.5m or chunks changed)
    if (
      chunks.size !== lastLodChunkCount ||
      Number.isNaN(lastLodX) ||
      Math.hypot(vx - lastLodX, vz - lastLodZ) > 2.5
    ) {
      lastLodX = vx;
      lastLodZ = vz;
      lastLodChunkCount = chunks.size;
      const shadowDist = currentPreset === 'high' ? 108 : 72;
      const microDist = isSoftwareGl ? 96 : 118;
      const midDist = isSoftwareGl ? 150 : 185;
      for (const entry of chunks.values()) {
        const centerX = (entry.cx + 0.5) * CHUNK_SIZE;
        const centerZ = (entry.cz + 0.5) * CHUNK_SIZE;
        const dist = Math.hypot(centerX - vx, centerZ - vz);
        const inShadow = dist <= shadowDist;
        const showMicro = dist <= microDist;
        const showMid = dist <= midDist;
        for (let i = 0; i < entry.instancedMeshes.length; i++) {
          const im = entry.instancedMeshes[i];
          if (im.userData.baseCastShadow) im.castShadow = inShadow;
        }
        for (let i = 0; i < entry.microMeshes.length; i++) {
          entry.microMeshes[i].visible = showMicro;
        }
        for (let i = 0; i < entry.midMeshes.length; i++) {
          entry.midMeshes[i].visible = showMid;
        }
      }
    }

    // Update summit tea shop, mist sea, cattle, monkeys, tea pickers, waterfall & campfire
    summitScene.update({
      elapsed,
      dt: opts.dt ?? 0.016,
      nightFactor: pal?.nightFactor ?? 0,
      duskFactor: pal?.duskFactor ?? 0,
      rainIntensity: rainAmt,
      waterfallBoost: opts.waterfallBoost ?? 0,
      playerX: vx,
      playerZ: vz,
    });

    // Update lit village cottages, waterfalls, rainbow & dusk crossing elephant
    return worldExtras.update({
      elapsed,
      dt: opts.dt ?? 0.016,
      vx,
      vz,
      nightFactor: pal?.nightFactor ?? 0,
      duskFactor: pal?.duskFactor ?? 0,
      dawnFactor: pal?.dawnFactor ?? 0,
      rainIntensity: rainAmt,
      waterfallBoost: opts.waterfallBoost ?? 0,
      rainbowIntensity: opts.rainbowIntensity ?? 0,
      sunDir: sunDirection,
      skyHour: pal?.skyHour ?? 8.5,
    });
  };

  const setEnvMap = (envMap: THREE.Texture | null) => {
    const toggledNull = (puddleMat.envMap === null) !== (envMap === null);
    puddleMat.envMap = envMap;
    tarPuddleMat.envMap = envMap;
    tarMaterial.envMap = envMap;
    rockMat.envMap = envMap;
    mudMaterial.envMap = envMap;
    if (toggledNull) {
      puddleMat.needsUpdate = true;
      tarPuddleMat.needsUpdate = true;
      tarMaterial.needsUpdate = true;
    }
  };

  const setPreset = (preset: GraphicsPreset) => {
    if (isSoftwareGl || preset === currentPreset) return;
    currentPreset = preset;
    activeRadius = preset === 'low' ? 2 : 3;
    const prevX = Number.isNaN(lastChunkX) ? startNode.x : (lastChunkX + 0.5) * CHUNK_SIZE;
    const prevZ = Number.isNaN(lastChunkZ) ? startNode.z : (lastChunkZ + 0.5) * CHUNK_SIZE;
    for (const entry of chunks.values()) {
      disposeChunk(entry);
    }
    chunks.clear();
    lastChunkX = Number.NaN;
    lastChunkZ = Number.NaN;
    ensureChunks(prevX, prevZ);
  };

  const applyFrustumCulling = (camera: THREE.PerspectiveCamera) => {
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMatrix);
    for (const entry of chunks.values()) {
      entry.group.visible = _frustum.intersectsSphere(entry.boundingSphere);
    }
  };

  const restoreAllChunksVisible = () => {
    for (const entry of chunks.values()) {
      entry.group.visible = true;
    }
  };

  return {
    group,
    skyMesh,
    godRaysGroup,
    sunDirection,
    update,
    addWaterRipple,
    stampTyreTrack,
    getSummitInteractionTarget: summitScene.getInteractionTarget,
    radioWorldPos: summitScene.radioWorldPos,
    setEnvMap,
    setPreset,
    applyFrustumCulling,
    restoreAllChunksVisible,
    dispose: () => {
      for (const entry of chunks.values()) {
        disposeChunk(entry);
      }
      chunks.clear();
      trackMesh.dispose();
      worldExtras.dispose();
      summitScene.dispose();
      disposables.forEach((d) => d.dispose());
    },
  };
}

// Build a graceful arching crown of 6 banana paddle fronds merged into one BufferGeometry
function buildBananaFrondClusterGeo(): THREE.BufferGeometry {
  const frondCount = 6;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vertOffset = 0;

  for (let f = 0; f < frondCount; f++) {
    const yaw = (f / frondCount) * Math.PI * 2 + (f % 2) * 0.2;
    const tilt = 0.55 + (f % 3) * 0.2;
    const len = 3.1 + (f % 2) * 0.45;
    const wid = 0.92;
    const segs = 4;

    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const dist = t * len;
      const archY = 3.05 + Math.sin(t * Math.PI * 0.72) * 1.15 - t * t * (0.9 + tilt * 0.7);
      const localW = wid * 0.5 * (0.35 + Math.sin(t * Math.PI) * 0.75);

      const lx = dist * cy - localW * sy;
      const lz = dist * sy + localW * cy;
      const rx = dist * cy + localW * sy;
      const rz = dist * sy - localW * cy;

      positions.push(lx, archY, lz, rx, archY, rz);
      normals.push(0, 1, 0, 0, 1, 0);
      uvs.push(0, t, 1, t);
    }
    for (let i = 0; i < segs; i++) {
      const a = vertOffset + i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    vertOffset += (segs + 1) * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Build a slimmer tapered tree trunk that sits naturally beneath the lush leaf-card crown
function buildTaperedBarkTrunkGeo(): THREE.BufferGeometry {
  const trunk = new THREE.CylinderGeometry(0.13, 0.3, 5.2, 8);
  trunk.translate(0, 2.6, 0);
  return trunk;
}

// Build a cluster of varied, angled alpha-cut leaf cards (replaces blob sphere tree canopies & creates bushes!)
function buildLeafCardClusterGeo(
  cardCount: number,
  centerY: number,
  radiusXZ: number,
  minSize: number,
  maxSize: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let offset = 0;
  const _m4 = new THREE.Matrix4();
  const _euler = new THREE.Euler();
  const _quat = new THREE.Quaternion();
  const _pos = new THREE.Vector3();
  const _scale = new THREE.Vector3();
  const _p = new THREE.Vector3();

  for (let i = 0; i < cardCount; i++) {
    // Golden-angle Fibonacci distribution for lush natural irregular crowns
    const t = (i + 0.5) / cardCount;
    const angle = i * 2.3999632;
    const r = Math.sqrt(t) * radiusXZ * (0.65 + ((i * 37) % 10) * 0.05);
    const yOff = (1 - Math.abs(t - 0.5) * 2) * radiusXZ * 0.58 - radiusXZ * 0.14;
    const cardSize = minSize + (((i * 53) % 100) / 100) * (maxSize - minSize);

    // Subtle arched card plane (4x2 curved quad so cards catch directional sunlight organically!)
    const segs = 2;
    const localPts: Array<[number, number, number, number, number]> = [];
    for (let rIdx = 0; rIdx <= segs; rIdx++) {
      const v = rIdx / segs;
      for (let cIdx = 0; cIdx <= 1; cIdx++) {
        const u = cIdx;
        const lx = (u - 0.5) * cardSize;
        const ly = (v - 0.5) * cardSize;
        const lz = -Math.sin(v * Math.PI) * cardSize * 0.18;
        localPts.push([lx, ly, lz, u, v]);
      }
    }

    _euler.set(
      (((i * 19) % 100) / 100 - 0.5) * 1.15,
      angle + (i % 2) * 0.85,
      (((i * 29) % 100) / 100 - 0.5) * 0.75
    );
    _quat.setFromEuler(_euler);
    _pos.set(Math.cos(angle) * r, centerY + yOff, Math.sin(angle) * r);
    _scale.set(1, 1, 1);
    _m4.compose(_pos, _quat, _scale);

    for (const [lx, ly, lz, u, v] of localPts) {
      _p.set(lx, ly, lz).applyMatrix4(_m4);
      positions.push(_p.x, _p.y, _p.z);
      uvs.push(u, v);
    }
    for (let rIdx = 0; rIdx < segs; rIdx++) {
      const a = offset + rIdx * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    offset += localPts.length;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Build a crossed clump of 3 curved alpha-cut roadside grass tuft cards
function buildGrassTuftClusterGeo(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let offset = 0;

  for (let i = 0; i < 3; i++) {
    const yaw = (i / 3) * Math.PI + 0.25;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const w = 1.05;
    const h = 0.78;

    positions.push(
      -w * 0.5 * cy, 0, -w * 0.5 * sy,
       w * 0.5 * cy, 0,  w * 0.5 * sy,
      -w * 0.55 * cy, h, -w * 0.55 * sy,
       w * 0.55 * cy, h,  w * 0.55 * sy
    );
    uvs.push(0, 0, 1, 0, 0, 1, 1, 1);
    indices.push(offset, offset + 1, offset + 2, offset + 1, offset + 3, offset + 2);
    offset += 4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createTrailSignTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 210;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#2d4635';
  ctx.fillRect(0, 0, 512, 210);
  ctx.strokeStyle = '#d9b574';
  ctx.lineWidth = 10;
  ctx.strokeRect(12, 12, 488, 186);
  ctx.fillStyle = '#f2ede0';
  ctx.font = 'bold 42px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('BANANA TRAIL · 4x4', 256, 88);
  ctx.fillStyle = '#e5bd6f';
  ctx.font = '600 28px sans-serif';
  ctx.fillText(`MUD & STREAM AHEAD  ·  ${MUD_FULL_S - TAR_END_S}m`, 256, 148);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  return tex;
}

function addStaticOrChunkRocks(
  addInst: (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    mats: THREE.Matrix4[],
    cols?: THREE.Color[],
    castShadow?: boolean,
    receiveShadow?: boolean,
    tier?: 'hero' | 'mid' | 'micro'
  ) => void,
  stoneGeo: THREE.BufferGeometry,
  rockMat: THREE.Material,
  stoneMats: THREE.Matrix4[],
  pebbleGeo: THREE.BufferGeometry,
  gravelMats: THREE.Matrix4[]
): void {
  addInst(stoneGeo, rockMat, stoneMats, undefined, false, true, 'micro');
  addInst(pebbleGeo, rockMat, gravelMats, undefined, false, true, 'micro');
}

// Sculpt 3 distinct realistic boulder silhouettes matching physics dome heights
function buildBoulderGeo(variant: 0 | 1 | 2): THREE.BufferGeometry {
  const geo = new THREE.DodecahedronGeometry(1.0, variant === 2 ? 2 : 1);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const n = noise2D(x * 1.9 + variant * 7.3, z * 1.9 - y * 1.1) - 0.5;
    if (variant === 0) {
      // Flat climbable granite slab
      y *= y > 0 ? 0.62 : 0.72;
      x *= 1.0 + n * 0.24;
      z *= 1.0 + n * 0.22;
    } else if (variant === 1) {
      // Angular fractured Western Ghats rock block
      const ridge = 1 + n * 0.36;
      x *= ridge;
      z *= ridge;
      y = y > 0.35 ? y * 0.85 : y * (0.95 + n * 0.16);
    } else {
      // Rounded weathered embedded boulder
      const bump = 1 + n * 0.22;
      x *= bump;
      z *= bump;
      y *= bump * 0.92;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

// Lush Kerala areca nut palm crown (12 wide arching & drooping feathery fronds in 2 tiers)
function buildArecaCrownGeo(): THREE.BufferGeometry {
  const fronds = 12;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let offset = 0;
  for (let f = 0; f < fronds; f++) {
    const isUpper = f < 6;
    const tierIdx = f % 6;
    const yaw = (tierIdx / 6) * Math.PI * 2 + (isUpper ? 0 : Math.PI / 6) + (f % 3) * 0.08;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const len = isUpper ? 2.8 + (tierIdx % 2) * 0.35 : 3.4 + (tierIdx % 3) * 0.35;
    const segs = 4;
    const w = isUpper ? 1.18 : 1.32;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const dist = t * len;
      const lift = isUpper ? 1.35 : 0.78;
      const droop = isUpper ? 1.18 : 2.15;
      const y = 6.7 + Math.sin(t * Math.PI * 0.8) * lift - t * t * droop;
      const lx = dist * cy - w * 0.5 * sy;
      const lz = dist * sy + w * 0.5 * cy;
      const rx = dist * cy + w * 0.5 * sy;
      const rz = dist * sy - w * 0.5 * cy;
      positions.push(lx, y, lz, rx, y, rz);
      uvs.push(0, t, 1, t);
    }
    for (let i = 0; i < segs; i++) {
      const a = offset + i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    offset += (segs + 1) * 2;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Low feathery tropical fern rosette (5 arching alpha-cut fern fronds)
function buildFernRosetteGeo(): THREE.BufferGeometry {
  const fronds = 5;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let offset = 0;
  for (let f = 0; f < fronds; f++) {
    const yaw = (f / fronds) * Math.PI * 2 + 0.3;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const len = 0.95 + (f % 2) * 0.25;
    const w = 0.52;
    const segs = 3;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const d = t * len;
      const y = 0.08 + Math.sin(t * Math.PI * 0.8) * 0.55 - t * t * 0.22;
      positions.push(
        d * cy - w * 0.5 * sy, y, d * sy + w * 0.5 * cy,
        d * cy + w * 0.5 * sy, y, d * sy - w * 0.5 * cy
      );
      uvs.push(0, t, 1, t);
    }
    for (let i = 0; i < segs; i++) {
      const a = offset + i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    offset += (segs + 1) * 2;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Draped gnarled root cluster hugging the earthen cutting slope
function buildExposedRootGeo(): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.42, 0.42, -0.35),
    new THREE.Vector3(0.05, 0.22, -0.06),
    new THREE.Vector3(-0.22, -0.04, 0.22),
    new THREE.Vector3(-0.42, -0.32, 0.48),
  ]);
  const geo = new THREE.TubeGeometry(curve, 8, 0.045, 5, false);
  return geo;
}
