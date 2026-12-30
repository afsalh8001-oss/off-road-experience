import * as THREE from 'three';
import {
  CHUNK_SIZE,
  getBiomeAt,
  getRoadInfo,
  getRoadNodes,
  getStreamCrossings,
  groundHeightAt,
  MUD_FULL_S,
  noise2D,
  sampleRoadByS,
  TAR_END_S,
  WORLD_RADIUS,
} from './worldMath';
import type { ProceduralTextureLibrary } from './textures';
import type { GraphicsPreset } from './settings';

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
    }
  ) => void;
  addWaterRipple: (x: number, z: number, elapsed: number, strength?: number) => void;
  setEnvMap: (envMap: THREE.Texture | null) => void;
  setPreset: (preset: GraphicsPreset) => void;
  dispose: () => void;
}

interface ChunkEntry {
  key: string;
  cx: number;
  cz: number;
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
  instancedMeshes: THREE.InstancedMesh[];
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

  // --- 1. CUSTOM ATMOSPHERIC SKY DOME ---
  const skyGeo = new THREE.SphereGeometry(950, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDirection.clone() },
      uZenithColor: { value: new THREE.Color('#4d7fa1') },
      uHorizonColor: { value: new THREE.Color('#c8d8dc') },
      uMistWarmColor: { value: new THREE.Color('#f0d8ab') },
      uTime: timeUniform,
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uZenithColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uMistWarmColor;
      uniform float uTime;
      varying vec3 vWorldDir;
      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = clamp(dir.y, 0.0, 1.0);
        vec3 sky = mix(uHorizonColor, uZenithColor, pow(h, 0.52));
        float sunAmt = max(0.0, dot(dir, normalize(uSunDir)));
        sky += uMistWarmColor * pow(sunAmt, 5.0) * 0.34;
        sky += vec3(1.0, 0.94, 0.8) * pow(sunAmt, 96.0) * 0.72;
        // Soft highland morning cloud bands
        float cloud = sin(dir.x * 7.0 + uTime * 0.015) * cos(dir.z * 5.0 - uTime * 0.01);
        float cloudMask = smoothstep(0.08, 0.42, h) * (1.0 - smoothstep(0.45, 0.85, h));
        sky = mix(sky, vec3(0.95, 0.96, 0.93), smoothstep(0.18, 0.78, cloud * 0.5 + 0.5) * cloudMask * 0.28);
        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  group.add(skyMesh);
  disposables.push(skyGeo, skyMat);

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
    // Keep outer ring cleanly skirted below inner chunked terrain so ridges never poke through
    const innerDrop = dist < 230 ? -12.0 : -5.0 * Math.max(0, 1 - (dist - 230) / 110);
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

  // Matte Kerala soil / mud trail (roughness map centered at 0.90, metalness 0, zero waxy sheen — puddles are separate glossy overlays!)
  const mudMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.mudAlbedo,
    normalMap: textures.mudNormal,
    normalScale: new THREE.Vector2(1.75, 1.75),
    roughnessMap: textures.mudRoughness,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
  });
  if (!isSoftwareGl) {
    mudMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uHeightMap = { value: textures.mudHeight };
      shader.uniforms.uParallaxEnabled = parallaxUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vPomWorldPos;
           varying vec2 vPomUv;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vPomWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vPomUv = uv;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform sampler2D uHeightMap;
           uniform float uParallaxEnabled;
           varying vec3 vPomWorldPos;
           varying vec2 vPomUv;
           vec2 computePomUv(vec2 baseUv, vec3 viewDir) {
             if (uParallaxEnabled < 0.5) return baseUv;
             float numLayers = 6.0;
             float layerDepth = 1.0 / numLayers;
             float currentDepth = 0.0;
             vec2 p = viewDir.xz * 0.048;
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
           float pomAo = mix(1.0, 0.58 + 0.42 * texture2D(uHeightMap, pomUv).r, uParallaxEnabled);
           #ifdef USE_MAP
             vec4 sampledDiffuseColor = texture2D(map, pomUv);
             sampledDiffuseColor.rgb *= pomAo;
             diffuseColor *= sampledDiffuseColor;
           #endif`
        );
    };
  }
  disposables.push(mudMaterial);

  // Build continuous road ribbon segments (tar up to TAR_END_S + overlap, mud from TAR_END_S onward)
  const buildRoadRibbon = (sMin: number, sMax: number, isMud: boolean): THREE.Mesh => {
    const step = 2.0;
    const samples: number[] = [];
    for (let s = sMin; s <= sMax; s += step) samples.push(s);
    const cols = 6;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let r = 0; r < samples.length; r++) {
      const s = samples[r];
      const n = sampleRoadByS(s);
      const rx = n.tz;
      const rz = -n.tx;
      const w = n.halfWidth + (isMud ? 0.55 : 0.25);
      for (let c = 0; c <= cols; c++) {
        const u = c / cols;
        const offset = (u - 0.5) * 2 * w;
        const wx = n.x + rx * offset;
        const wz = n.z + rz * offset;
        // Keep smooth road crown cleanly above depressed bed with gentle outer lip
        const edgeDip = Math.pow(Math.abs(u - 0.5) * 2, 6) * -0.03;
        const y = groundHeightAt(wx, wz) + (isMud ? 0.085 : 0.095) + edgeDip;
        positions.push(wx, y, wz);
        uvs.push(u, s / (isMud ? 7.5 : 14.0));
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

  // Glossy shallow rain puddles (ONLY puddles & streams are glossy on the ground!)
  const puddleGeo = new THREE.CircleGeometry(1.0, 14);
  puddleGeo.rotateX(-Math.PI / 2);
  const puddleMat = new THREE.MeshPhysicalMaterial({
    color: 0x1e2c2e,
    roughness: 0.03,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    envMapIntensity: 1.4,
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -8,
  });
  const puddleMats: THREE.Matrix4[] = [];
  const _pm = new THREE.Matrix4();
  const _pq = new THREE.Quaternion();
  const _pv = new THREE.Vector3();
  const _ps = new THREE.Vector3();
  // Sparse roadside shoulder puddles on tar + frequent wheel-rut puddles along mud trail
  for (let s = 28; s <= 710; s += 26) {
    const isMudZone = s > TAR_END_S - 6;
    const seed = noise2D(s * 0.21, 3.3);
    if (!isMudZone && seed < 0.56) continue;
    if (isMudZone && seed < 0.28) continue;
    const rn = sampleRoadByS(s);
    const rx = rn.tz;
    const rz = -rn.tx;
    const lat = (seed - 0.5) * rn.halfWidth * (isMudZone ? 1.15 : 1.05);
    const px = rn.x + rx * lat;
    const pz = rn.z + rz * lat;
    const py = groundHeightAt(px, pz) + (isMudZone ? 0.115 : 0.125);
    _pq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(rn.tx, rn.tz));
    _pv.set(px, py, pz);
    _ps.set(0.85 + seed * 1.15, 1, 1.55 + seed * 1.85);
    _pm.compose(_pv, _pq, _ps);
    puddleMats.push(_pm.clone());
  }
  if (puddleMats.length > 0) {
    const puddleInst = new THREE.InstancedMesh(puddleGeo, puddleMat, puddleMats.length);
    puddleMats.forEach((m, i) => puddleInst.setMatrixAt(i, m));
    puddleInst.instanceMatrix.needsUpdate = true;
    puddleInst.renderOrder = 2;
    puddleInst.matrixAutoUpdate = false;
    puddleInst.updateMatrix();
    group.add(puddleInst);
  }
  disposables.push(puddleGeo, puddleMat);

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

  // --- 4. STREAM WATER WITH DYNAMIC RIPPLES SHADER ---
  const waterMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: timeUniform,
      uSunDir: { value: sunDirection.clone() },
      uRippleEnabled: waterRippleUniform,
      uRipples: { value: rippleArray },
      uDeepColor: { value: new THREE.Color('#27545a') },
      uShallowColor: { value: new THREE.Color('#5f8a82') },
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
      uniform float uRippleEnabled;
      uniform vec4 uRipples[${MAX_RIPPLES}];
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      varying vec3 vWorldPos;
      varying vec2 vUv;

      void main() {
        vec2 wp = vWorldPos.xz;
        // Flowing mountain stream ripples
        float w1 = sin(wp.x * 1.6 + wp.y * 0.9 + uTime * 3.1) * 0.5;
        float w2 = cos(wp.x * 2.4 - wp.y * 1.7 + uTime * 2.4) * 0.5;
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
        vec3 n = normalize(vec3((w1 + rippleRing * 1.8) * 0.14, 1.0, (w2 + rippleRing * 1.8) * 0.14));
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(0.0, dot(viewDir, n)), 3.2);
        vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
        float spec = pow(max(0.0, dot(n, halfVec)), 80.0);

        float edgeFade = smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.78, vUv.y);
        vec3 col = mix(uShallowColor, uDeepColor, edgeFade * 0.7);
        col = mix(col, vec3(0.76, 0.85, 0.84), fresnel * 0.58);
        col += vec3(1.0, 0.93, 0.76) * spec * 1.15;
        float foam = smoothstep(0.65, 1.0, abs(rippleRing) * 0.9 + (1.0 - edgeFade) * 0.85);
        col = mix(col, vec3(0.92, 0.95, 0.94), foam * 0.45);
        gl_FragColor = vec4(col, edgeFade * (0.58 + fresnel * 0.32));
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
      varying vec2 vUv;
      void main() {
        float xFade = pow(sin(vUv.x * 3.14159), 2.2);
        float yFade = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.15, vUv.y);
        float shimmer = 0.78 + 0.22 * sin(uTime * 0.4 + vUv.x * 8.0);
        float alpha = xFade * yFade * 0.026 * shimmer;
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

  // Weathered Kerala Granite Boulders & Roadside Cobbles (matte PBR stone ~0.94, metalness 0)
  const rockGeo = new THREE.DodecahedronGeometry(1.0, 1);
  const rockMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.rockAlbedo,
    normalMap: textures.rockNormal,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: textures.rockRoughness,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.0,
  });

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

  disposables.push(
    teaGeo, teaLeafCardsGeo, teaMat, bananaStemGeo, bananaStemMat, bananaFrondGeo, bananaFrondMat,
    sholaTrunkGeo, sholaTrunkMat, sholaCanopyGeo, sholaCanopyMat, sholaCanopyAltMat,
    grassTuftGeo, grassTuftMat, roadsideBushGeo, rockGeo, rockMat, groundAoGeo, groundAoMat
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
    geos.push(tGeo);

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
    const sholaTrunkMats: THREE.Matrix4[] = [];
    const sholaMatricesA: THREE.Matrix4[] = [];
    const sholaColorsA: THREE.Color[] = [];
    const sholaMatricesB: THREE.Matrix4[] = [];
    const sholaColorsB: THREE.Color[] = [];
    const rockMatrices: THREE.Matrix4[] = [];
    const stoneMatrices: THREE.Matrix4[] = [];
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
        // Keep road & shoulders completely clear of trees/bushes
        if (road.distance < road.halfWidth + 2.4) continue;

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

        if (biome === 'tea' && road.distance > road.halfWidth + 2.6) {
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
          if (road.distance < road.halfWidth + 22 && pick > 0.15) {
            _v.set(jx, wy - 0.08, jz);
            _sc.set(scale * 1.08, scale * (0.9 + pick * 0.32), scale * 1.08);
            _m.compose(_v, _q, _sc);
            bananaMatrices.push(_m.clone());
            bananaColors.push(new THREE.Color().setHSL(0.24 + (pick - 0.5) * 0.04, 0.34, 0.76 + pick * 0.22));
          } else if (pick > 0.58) {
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

        // Occasional mossy granite rocks along banks and stream edges + soft ground AO
        if (pick > 0.89 && road.distance > road.halfWidth + 1.8) {
          const rsx = 0.6 + pick * 0.72;
          const rsz = 0.55 + pick * 0.62;
          _v.set(jx, wy + 0.1, jz);
          _sc.set(rsx, 0.35 + pick * 0.42, rsz);
          _m.compose(_v, _q, _sc);
          rockMatrices.push(_m.clone());

          _v.set(jx, wy + 0.04, jz);
          _sc.set(rsx * 2.8, 1, rsz * 2.8);
          _m.compose(_v, _q, _sc);
          aoMatrices.push(_m.clone());
        }
      }
    }

    // Denser natural roadside grass tufts, leafy mixed bushes & scattered roadside stones/cobbles
    const zMin = z0;
    const zMax = z0 + CHUNK_SIZE;
    const sStep = isSoftwareGl ? 2.4 : currentPreset === 'low' ? 2.2 : currentPreset === 'medium' ? 1.65 : 1.25;
    for (let s = -40; s <= 740; s += sStep) {
      const rn = sampleRoadByS(s);
      if (rn.x < x0 - 8 || rn.x > x0 + CHUNK_SIZE + 8 || rn.z < zMin - 8 || rn.z > zMax + 8) {
        continue;
      }
      const rx = rn.tz;
      const rz = -rn.tx;
      for (const side of [-1, 1]) {
        const seedVal = noise2D(s * 0.37 + side * 13, side * 5.7);
        const edgeDist = rn.halfWidth + 0.24 + seedVal * 2.05;
        const px = rn.x + rx * side * edgeDist;
        const pz = rn.z + rz * side * edgeDist;
        if (px < x0 || px >= x0 + CHUNK_SIZE || pz < z0 || pz >= z0 + CHUNK_SIZE) continue;
        const roadCheck = getRoadInfo(px, pz);
        if (roadCheck.surface === 'stream') continue;
        const py = groundHeightAt(px, pz);
        _q.setFromAxisAngle(_yAxis, seedVal * Math.PI * 2);

        // Tall grassy clump along shoulder
        const gScale = 0.85 + seedVal * 0.78;
        _v.set(px, py - 0.06, pz);
        _sc.set(gScale * 1.28, gScale * (0.85 + seedVal * 0.52), gScale * 1.28);
        _m.compose(_v, _q, _sc);
        grassTuftMatrices.push(_m.clone());
        grassTuftColors.push(new THREE.Color().setHSL(0.22 + (seedVal - 0.5) * 0.06, 0.22 + seedVal * 0.14, 0.78 + seedVal * 0.18));

        // Scattered roadside stones & cobbles along verges and mud banks
        const rSeed = noise2D(s * 0.83 + side * 21, side * 3.1);
        if (rSeed > 0.56) {
          const rDist = rn.halfWidth + 0.32 + (rSeed - 0.5) * 2.1;
          const stx = rn.x + rx * side * rDist;
          const stz = rn.z + rz * side * rDist;
          if (stx >= x0 && stx < x0 + CHUNK_SIZE && stz >= z0 && stz < z0 + CHUNK_SIZE) {
            const sty = groundHeightAt(stx, stz);
            const sx = 0.16 + rSeed * 0.34;
            const sy = 0.09 + rSeed * 0.16;
            const sz = 0.14 + (1 - rSeed * 0.4) * 0.32;
            _q.setFromAxisAngle(_yAxis, rSeed * Math.PI * 2);
            _v.set(stx, sty + sy * 0.28, stz);
            _sc.set(sx, sy, sz);
            _m.compose(_v, _q, _sc);
            stoneMatrices.push(_m.clone());
          }
        }

        // Intermittent leafy roadside shrub / bush further back on verge (mixed leaf card textures!)
        const bSeed = noise2D(s * 0.61 - side * 7, side * 11.3);
        if (bSeed > 0.38) {
          const bDist = rn.halfWidth + 1.3 + bSeed * 1.7;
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
      receiveShadow = true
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
      cGroup.add(im);
    };

    const castFloraShadow = currentPreset !== 'low';
    addInst(teaGeo, teaMat, teaMatrices, teaColors, false);
    addInst(teaLeafCardsGeo, sholaCanopyMat, teaMatrices, teaColors, false);
    addInst(bananaStemGeo, bananaStemMat, bananaMatrices, undefined, castFloraShadow);
    addInst(bananaFrondGeo, bananaFrondMat, bananaMatrices, bananaColors, castFloraShadow);
    addInst(sholaTrunkGeo, sholaTrunkMat, sholaTrunkMats, undefined, true);
    addInst(sholaCanopyGeo, sholaCanopyMat, sholaMatricesA, sholaColorsA, castFloraShadow);
    addInst(sholaCanopyGeo, sholaCanopyAltMat, sholaMatricesB, sholaColorsB, castFloraShadow);
    addInst(grassTuftGeo, grassTuftMat, grassTuftMatrices, grassTuftColors, false);
    addInst(roadsideBushGeo, roadsideBushMat, bushMatricesA, bushColorsA, false);
    addInst(roadsideBushGeo, sholaCanopyAltMat, bushMatricesB, bushColorsB, false);
    addInst(rockGeo, rockMat, rockMatrices, undefined, true);
    addInst(rockGeo, rockMat, stoneMatrices, undefined, false);
    const prevAoCount = cGroup.children.length;
    addInst(groundAoGeo, groundAoMat, aoMatrices, undefined, false, false);
    if (cGroup.children.length > prevAoCount) {
      cGroup.children[cGroup.children.length - 1].renderOrder = 1;
    }

    group.add(cGroup);
    return { key, cx, cz, group: cGroup, geometries: geos, instancedMeshes };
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

  const update: MunnarWorld['update'] = (vx, vz, elapsed, opts) => {
    timeUniform.value = elapsed;
    parallaxUniform.value = opts.parallaxMud ? 1.0 : 0.0;
    translucencyUniform.value = opts.leafTranslucency ? 1.0 : 0.0;
    waterRippleUniform.value = opts.waterRipples ? 1.0 : 0.0;
    godRaysGroup.visible = opts.godRays;
    skyMesh.position.set(vx, 0, vz);
    ensureChunks(vx, vz);
    // Lossless shadow LOD: disable castShadow only on chunks far outside the active sun shadow frustum
    const shadowDist = currentPreset === 'high' ? 140 : 88;
    for (const entry of chunks.values()) {
      const centerX = (entry.cx + 0.5) * CHUNK_SIZE;
      const centerZ = (entry.cz + 0.5) * CHUNK_SIZE;
      const inShadow = Math.hypot(centerX - vx, centerZ - vz) <= shadowDist;
      for (const im of entry.instancedMeshes) {
        if (im.userData.baseCastShadow) {
          im.castShadow = inShadow;
        }
      }
    }
  };

  const setEnvMap = (envMap: THREE.Texture | null) => {
    const toggledNull = (puddleMat.envMap === null) !== (envMap === null);
    puddleMat.envMap = envMap;
    if (toggledNull) puddleMat.needsUpdate = true;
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

  return {
    group,
    skyMesh,
    godRaysGroup,
    sunDirection,
    update,
    addWaterRipple,
    setEnvMap,
    setPreset,
    dispose: () => {
      for (const entry of chunks.values()) {
        disposeChunk(entry);
      }
      chunks.clear();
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
