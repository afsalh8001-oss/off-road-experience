import * as THREE from 'three';
import type { ProceduralTextureLibrary } from './textures';
import type { SurfaceType } from './settings';
import { groundHeightAt, sampleRoadByS } from './worldMath';

interface ParticleSlot {
  active: boolean;
  life: number;
  maxLife: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  sizeStart: number;
  sizeEnd: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
}

export interface ParticleSystem {
  group: THREE.Group;
  spawnWheelKick: (x: number, y: number, z: number, surface: SurfaceType, speed: number) => void;
  spawnExhaust: (x: number, y: number, z: number, rpmNorm: number) => void;
  update: (dt: number, enabled: boolean, heatHazeEnabled: boolean, exhaustPos: THREE.Vector3) => void;
  dispose: () => void;
}

const POOL_SIZE = 220;

export function createParticleSystem(textures: ProceduralTextureLibrary): ParticleSystem {
  const group = new THREE.Group();

  // Dynamic pooled sprite particles rendered with a single Points buffer (zero GC!)
  const positions = new Float32Array(POOL_SIZE * 3);
  const colors = new Float32Array(POOL_SIZE * 3);
  const sizes = new Float32Array(POOL_SIZE);
  const alphas = new Float32Array(POOL_SIZE);

  const pool: ParticleSlot[] = Array.from({ length: POOL_SIZE }, () => ({
    active: false,
    life: 0,
    maxLife: 1,
    x: 0,
    y: -999,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    sizeStart: 1,
    sizeEnd: 3,
    r: 1,
    g: 1,
    b: 1,
    alpha: 0.5,
  }));
  let cursor = 0;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uMap: { value: textures.softParticle },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
    },
    vertexShader: `
      attribute float aSize;
      attribute float aAlpha;
      attribute vec3 color;
      varying vec3 vColor;
      varying float vAlpha;
      uniform float uPixelRatio;
      void main() {
        vColor = color;
        vAlpha = aAlpha;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(aSize * uPixelRatio * (320.0 / max(1.0, -mvPosition.z)), 0.0, 96.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        if (vAlpha <= 0.01) discard;
        vec4 tex = texture2D(uMap, gl_PointCoord);
        gl_FragColor = vec4(vColor, tex.a * vAlpha);
      }
    `,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  group.add(points);

  // Drifting misty Munnar valley banks
  const mistGroup = new THREE.Group();
  const mistGeo = new THREE.PlaneGeometry(78, 22);
  const mistMat = new THREE.MeshBasicMaterial({
    map: textures.softParticle,
    color: 0xdce4dc,
    transparent: true,
    opacity: 0.08,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mistMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < 14; i++) {
    const s = 135 + i * 52;
    const rn = sampleRoadByS(s);
    const side = i % 2 === 0 ? 1 : -1;
    const mx = rn.x + side * (115 + (i % 3) * 35);
    const mz = rn.z + 24;
    const my = groundHeightAt(mx, mz) + 14 + (i % 3) * 6;
    const m = new THREE.Mesh(mistGeo, mistMat);
    m.position.set(mx, my, mz);
    m.rotation.y = i * 0.45;
    m.userData.baseX = mx;
    m.userData.phase = i * 0.9;
    mistGroup.add(m);
    mistMeshes.push(m);
  }
  group.add(mistGroup);

  // Exhaust Heat Haze shimmer sprite behind tailpipe
  const hazeMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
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
      varying vec2 vUv;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float wave = sin(vUv.y * 28.0 - uTime * 16.0) * 0.5 + 0.5;
        float a = smoothstep(1.0, 0.25, d) * wave * 0.06;
        gl_FragColor = vec4(1.0, 0.96, 0.88, a);
      }
    `,
  });
  const hazeGeo = new THREE.PlaneGeometry(0.9, 1.1);
  const hazeMesh = new THREE.Mesh(hazeGeo, hazeMat);
  group.add(hazeMesh);

  let elapsed = 0;

  const alloc = (): ParticleSlot => {
    const slot = pool[cursor];
    cursor = (cursor + 1) % POOL_SIZE;
    return slot;
  };

  const spawnWheelKick = (x: number, y: number, z: number, surface: SurfaceType, speed: number) => {
    if (Math.abs(speed) < 1.2) return;
    const p = alloc();
    p.active = true;
    p.life = 0;
    p.x = x + (Math.random() - 0.5) * 0.28;
    p.y = y + 0.16;
    p.z = z + (Math.random() - 0.5) * 0.28;
    p.vx = (Math.random() - 0.5) * 1.4;
    p.vy = 0.8 + Math.random() * 1.7 + Math.min(2.2, Math.abs(speed) * 0.08);
    p.vz = (Math.random() - 0.5) * 1.4;

    if (surface === 'stream') {
      p.maxLife = 0.65;
      p.sizeStart = 0.55;
      p.sizeEnd = 1.85;
      p.r = 0.86; p.g = 0.94; p.b = 0.96;
      p.alpha = 0.52;
    } else if (surface === 'mud') {
      p.maxLife = 0.9;
      p.sizeStart = 0.5;
      p.sizeEnd = 2.6;
      p.r = 0.44; p.g = 0.30; p.b = 0.19;
      p.alpha = 0.48;
    } else if (surface === 'grass') {
      p.maxLife = 0.8;
      p.sizeStart = 0.45;
      p.sizeEnd = 2.2;
      p.r = 0.52; p.g = 0.48; p.b = 0.36;
      p.alpha = 0.34;
    } else {
      // Subtle tar dust
      p.maxLife = 0.7;
      p.sizeStart = 0.35;
      p.sizeEnd = 1.65;
      p.r = 0.72; p.g = 0.68; p.b = 0.62;
      p.alpha = 0.2;
    }
  };

  const spawnExhaust = (x: number, y: number, z: number, rpmNorm: number) => {
    const p = alloc();
    p.active = true;
    p.life = 0;
    p.maxLife = 0.85;
    p.x = x + (Math.random() - 0.5) * 0.08;
    p.y = y + 0.04;
    p.z = z + (Math.random() - 0.5) * 0.08;
    p.vx = (Math.random() - 0.5) * 0.35;
    p.vy = 0.55 + rpmNorm * 0.65;
    p.vz = (Math.random() - 0.5) * 0.35;
    p.sizeStart = 0.22;
    p.sizeEnd = 1.1;
    p.r = 0.62; p.g = 0.64; p.b = 0.63;
    p.alpha = 0.16 + rpmNorm * 0.18;
  };

  const update = (dt: number, enabled: boolean, heatHazeEnabled: boolean, exhaustPos: THREE.Vector3) => {
    elapsed += dt;
    points.visible = enabled;
    hazeMesh.visible = heatHazeEnabled;
    hazeMat.uniforms.uTime.value = elapsed;
    hazeMesh.position.set(exhaustPos.x, exhaustPos.y + 0.42, exhaustPos.z);

    // Gently drift valley mist
    for (let i = 0; i < mistMeshes.length; i++) {
      const m = mistMeshes[i];
      m.position.x = m.userData.baseX + Math.sin(elapsed * 0.08 + m.userData.phase) * 14;
    }

    if (!enabled) return;

    for (let i = 0; i < POOL_SIZE; i++) {
      const p = pool[i];
      if (!p.active) {
        positions[i * 3 + 1] = -9999;
        alphas[i] = 0;
        sizes[i] = 0;
        continue;
      }
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        positions[i * 3 + 1] = -9999;
        alphas[i] = 0;
        sizes[i] = 0;
        continue;
      }
      const t = p.life / p.maxLife;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vy -= 1.2 * dt; // light gravity curl
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
      colors[i * 3] = p.r;
      colors[i * 3 + 1] = p.g;
      colors[i * 3 + 2] = p.b;
      sizes[i] = p.sizeStart + (p.sizeEnd - p.sizeStart) * t;
      alphas[i] = p.alpha * (1 - t) * (t < 0.15 ? t / 0.15 : 1);
    }

    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.attributes.aSize.needsUpdate = true;
    geo.attributes.aAlpha.needsUpdate = true;
  };

  return {
    group,
    spawnWheelKick,
    spawnExhaust,
    update,
    dispose: () => {
      geo.dispose();
      mat.dispose();
      mistGeo.dispose();
      mistMat.dispose();
      hazeGeo.dispose();
      hazeMat.dispose();
    },
  };
}
