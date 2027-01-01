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

export interface WheelKickOptions {
  wetness?: number;
  roadWetness?: number; // rain wetness on asphalt/tar road
  gravel?: number;
  slip?: number;
  inMudPool?: boolean;
}

export interface ParticleSystem {
  group: THREE.Group;
  spawnWheelKick: (
    x: number,
    y: number,
    z: number,
    surface: SurfaceType,
    speed: number,
    opts?: WheelKickOptions
  ) => void;
  spawnExhaust: (x: number, y: number, z: number, rpmNorm: number) => void;
  update: (
    dt: number,
    enabled: boolean,
    heatHazeEnabled: boolean,
    exhaustPos: THREE.Vector3,
    envOpts?: {
      cameraPos?: THREE.Vector3;
      rainIntensity?: number;
      nightFactor?: number;
      morningMistFactor?: number;
    }
  ) => void;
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
        // Strict circular radial mask prevents any square quad artifacts even at extreme close-up
        float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
        if (d >= 1.0) discard;
        vec4 tex = texture2D(uMap, gl_PointCoord);
        float circleFalloff = smoothstep(1.0, 0.35, d);
        float a = tex.a * circleFalloff * vAlpha;
        if (a <= 0.01) discard;
        gl_FragColor = vec4(vColor, a);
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
  for (let i = 0; i < 18; i++) {
    const s = 140 + i * 36;
    const rn = sampleRoadByS(s);
    const side = i % 2 === 0 ? 1 : -1;
    // Mix broad valley mist banks with soft low wisps drifting across steep Kerala trail bends
    const closeWisp = i % 3 === 0 && s > 245;
    const offset = closeWisp ? side * (16 + (i % 4) * 5) : side * (95 + (i % 3) * 32);
    const mx = rn.x + rn.tz * offset;
    const mz = rn.z - rn.tx * offset;
    const my = groundHeightAt(mx, mz) + (closeWisp ? 3.8 + (i % 3) * 2.2 : 14 + (i % 3) * 6);
    const m = new THREE.Mesh(mistGeo, mistMat);
    m.position.set(mx, my, mz);
    if (closeWisp) m.scale.set(0.68, 0.52, 1);
    m.rotation.y = i * 0.45;
    m.userData.baseX = mx;
    m.userData.phase = i * 0.9;
    m.userData.driftAmp = closeWisp ? 6.5 : 14;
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

  // --- Camera-local reused monsoon rain streaks (ONLY near camera, zero GC!) ---
  const RAIN_COUNT = 680;
  const RAIN_BOX_W = 32;
  const RAIN_BOX_H = 18;
  const rainVerts = new Float32Array(RAIN_COUNT * 2 * 3);
  const rainOffsets = new Float32Array(RAIN_COUNT * 3);
  const rainSpeeds = new Float32Array(RAIN_COUNT);
  for (let i = 0; i < RAIN_COUNT; i++) {
    rainOffsets[i * 3] = (Math.random() - 0.5) * RAIN_BOX_W;
    rainOffsets[i * 3 + 1] = Math.random() * RAIN_BOX_H;
    rainOffsets[i * 3 + 2] = (Math.random() - 0.5) * RAIN_BOX_W;
    rainSpeeds[i] = 17 + Math.random() * 9;
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainVerts, 3));
  const rainMat = new THREE.LineBasicMaterial({
    color: 0xcfe0ec,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });
  const rainLines = new THREE.LineSegments(rainGeo, rainMat);
  rainLines.frustumCulled = false;
  rainLines.visible = false;
  group.add(rainLines);

  // --- Night Fireflies (soft pulsing warm green-gold dots near roadside tea/forest!) ---
  const FIREFLY_COUNT = 72;
  const ffPos = new Float32Array(FIREFLY_COUNT * 3);
  const ffBase = new Float32Array(FIREFLY_COUNT * 3);
  const ffPhase = new Float32Array(FIREFLY_COUNT);
  for (let i = 0; i < FIREFLY_COUNT; i++) {
    const s = 40 + Math.random() * 540;
    const rn = sampleRoadByS(s);
    const side = i % 2 === 0 ? 1 : -1;
    const off = side * (4.8 + Math.random() * 14);
    const fx = rn.x + rn.tz * off;
    const fz = rn.z - rn.tx * off;
    const fy = groundHeightAt(fx, fz) + 1.0 + Math.random() * 2.6;
    ffBase[i * 3] = fx;
    ffBase[i * 3 + 1] = fy;
    ffBase[i * 3 + 2] = fz;
    ffPos[i * 3] = fx;
    ffPos[i * 3 + 1] = fy;
    ffPos[i * 3 + 2] = fz;
    ffPhase[i] = Math.random() * Math.PI * 2;
  }
  const ffGeo = new THREE.BufferGeometry();
  ffGeo.setAttribute('position', new THREE.BufferAttribute(ffPos, 3));
  const ffMat = new THREE.PointsMaterial({
    map: textures.softParticle,
    color: 0xdff56e,
    size: 0.42,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const fireflyPoints = new THREE.Points(ffGeo, ffMat);
  fireflyPoints.visible = false;
  group.add(fireflyPoints);

  let elapsed = 0;

  const alloc = (): ParticleSlot => {
    const slot = pool[cursor];
    cursor = (cursor + 1) % POOL_SIZE;
    return slot;
  };

  const spawnWheelKick = (
    x: number,
    y: number,
    z: number,
    surface: SurfaceType,
    speed: number,
    opts?: WheelKickOptions
  ) => {
    const absSpeed = Math.abs(speed);
    const slip = opts?.slip ?? 0;
    // Zero particles when stationary or barely creeping with no slip
    if (absSpeed < 1.35 && slip < 0.28) return;

    const wet = opts?.wetness ?? 0;
    const roadWet = opts?.roadWetness ?? 0;
    const gravel = opts?.gravel ?? 0;
    const inPool = Boolean(opts?.inMudPool);
    const speedFactor = Math.min(1.5, Math.max(0.2, absSpeed / 10));
    const slipBoost = 1 + slip * 1.15;

    // 1. DRY ASPHALT (tar): ZERO constant tyre smoke or dust during normal driving!
    // Only emit delicate water spray when asphalt is genuinely wet (rain/puddles) and moving fast!
    if (surface === 'tar') {
      if (roadWet < 0.22 || absSpeed < 3.0) return;
      const p = alloc();
      p.active = true;
      p.life = 0;
      p.maxLife = 0.48 + roadWet * 0.22;
      p.x = x + (Math.random() - 0.5) * 0.22;
      p.y = y + 0.08;
      p.z = z + (Math.random() - 0.5) * 0.22;
      p.vx = (Math.random() - 0.5) * 1.1 * slipBoost;
      p.vy = 0.55 + Math.random() * 0.9 + Math.min(1.2, absSpeed * 0.05);
      p.vz = (Math.random() - 0.5) * 1.1 * slipBoost;
      p.sizeStart = 0.28;
      p.sizeEnd = 1.05 + roadWet * 0.45;
      p.r = 0.84; p.g = 0.90; p.b = 0.94;
      p.alpha = (0.14 + roadWet * 0.22) * Math.min(1, speedFactor);
      return;
    }

    // 2. Main surface-specific plume (stream spray / mud splash / dry dirt & gravel dust / grass dust)
    const p = alloc();
    p.active = true;
    p.life = 0;
    p.x = x + (Math.random() - 0.5) * 0.28;
    p.y = y + 0.12;
    p.z = z + (Math.random() - 0.5) * 0.28;
    p.vx = (Math.random() - 0.5) * 1.8 * slipBoost;
    p.vy = (0.85 + Math.random() * 1.7 + Math.min(2.2, absSpeed * 0.08)) * (inPool ? 1.2 : 1.0);
    p.vz = (Math.random() - 0.5) * 1.8 * slipBoost;

    if (surface === 'stream') {
      // Crisp white water spray on stream crossings
      p.maxLife = 0.58;
      p.sizeStart = 0.44;
      p.sizeEnd = 1.75;
      p.r = 0.86; p.g = 0.94; p.b = 0.98;
      p.alpha = 0.48 * Math.min(1.2, speedFactor + slip * 0.6);
    } else if (inPool) {
      // Turbid reddish-brown muddy water splash burst
      p.maxLife = 0.64;
      p.sizeStart = 0.46;
      p.sizeEnd = 1.95;
      p.r = 0.54; p.g = 0.34; p.b = 0.22;
      p.alpha = 0.52 * Math.min(1.2, speedFactor + slip * 0.6);
    } else if (surface === 'mud') {
      if (wet > 0.35 || roadWet > 0.35) {
        // Wet Kerala red laterite mud splashes (NO dusty cloud when muddy!)
        p.maxLife = 0.56;
        p.sizeStart = 0.34;
        p.sizeEnd = 1.15;
        p.r = 0.42; p.g = 0.20; p.b = 0.12;
        p.alpha = (0.48 + Math.max(wet, roadWet) * 0.2) * Math.min(1.2, speedFactor + slip * 0.7);
      } else {
        // Dry dirt / gravel dust ONLY when surface is dry!
        p.maxLife = 0.82;
        p.sizeStart = 0.38;
        p.sizeEnd = 1.85;
        p.r = 0.66; p.g = 0.40; p.b = 0.26;
        p.alpha = (0.28 + gravel * 0.16) * Math.min(1.2, speedFactor + slip * 0.8);
      }
    } else {
      // Grass / dry trail edge dust — subtle and proportional to speed/slip
      if (roadWet > 0.45) {
        p.active = false;
        return;
      }
      p.maxLife = 0.68;
      p.sizeStart = 0.32;
      p.sizeEnd = 1.45;
      p.r = 0.54; p.g = 0.48; p.b = 0.36;
      p.alpha = 0.20 * Math.min(1.2, speedFactor + slip * 0.7);
    }

    // Secondary crisp round gravel/pebble scatter kicked off tyres on rocky sections
    if (gravel > 0.28 && Math.random() < gravel * 0.8) {
      const g = alloc();
      g.active = true;
      g.life = 0;
      g.maxLife = 0.4 + Math.random() * 0.24;
      g.x = x + (Math.random() - 0.5) * 0.28;
      g.y = y + 0.10;
      g.z = z + (Math.random() - 0.5) * 0.28;
      g.vx = (Math.random() - 0.5) * 3.4 * slipBoost;
      g.vy = 1.3 + Math.random() * 2.1;
      g.vz = (Math.random() - 0.5) * 3.4 * slipBoost;
      g.sizeStart = 0.16;
      g.sizeEnd = 0.11;
      g.r = 0.38; g.g = 0.33; g.b = 0.28;
      g.alpha = 0.82;
    }
  };

  const spawnExhaust = (x: number, y: number, z: number, rpmNorm: number) => {
    // Only emit subtle faint diesel puff under real heavy acceleration (zero constant idle smoke!)
    if (rpmNorm < 0.32) return;
    const p = alloc();
    p.active = true;
    p.life = 0;
    p.maxLife = 0.55;
    p.x = x + (Math.random() - 0.5) * 0.06;
    p.y = y + 0.03;
    p.z = z + (Math.random() - 0.5) * 0.06;
    p.vx = (Math.random() - 0.5) * 0.25;
    p.vy = 0.42 + rpmNorm * 0.48;
    p.vz = (Math.random() - 0.5) * 0.25;
    p.sizeStart = 0.16;
    p.sizeEnd = 0.65;
    p.r = 0.58; p.g = 0.60; p.b = 0.60;
    p.alpha = (rpmNorm - 0.28) * 0.14;
  };

  const update: ParticleSystem['update'] = (dt, enabled, heatHazeEnabled, exhaustPos, envOpts) => {
    elapsed += dt;
    points.visible = enabled;
    hazeMesh.visible = heatHazeEnabled;
    hazeMat.uniforms.uTime.value = elapsed;
    hazeMesh.position.set(exhaustPos.x, exhaustPos.y + 0.42, exhaustPos.z);

    const rainAmt = envOpts?.rainIntensity ?? 0;
    const nightAmt = envOpts?.nightFactor ?? 0;
    const mistAmt = envOpts?.morningMistFactor ?? 0.25;

    // Munnar morning mist responds dynamically to dawn, mist & post-rain air
    mistMat.opacity = 0.04 + mistAmt * 0.14;
    mistMat.color.setHex(nightAmt > 0.55 ? 0x26374e : 0xdce4dc);

    // Gently drift valley mist and low Kerala trail wisps
    for (let i = 0; i < mistMeshes.length; i++) {
      const m = mistMeshes[i];
      const amp = m.userData.driftAmp ?? 14;
      m.position.x = m.userData.baseX + Math.sin(elapsed * 0.08 + m.userData.phase) * amp;
    }

    // Reused camera-local rain streaks box (zero wasted off-screen particles!)
    const camPos = envOpts?.cameraPos;
    if (rainAmt > 0.04 && camPos) {
      rainLines.visible = true;
      rainMat.opacity = Math.min(0.65, 0.16 + rainAmt * 0.52);
      const activeCount = Math.floor(RAIN_COUNT * (0.28 + rainAmt * 0.72));
      const streakLen = 0.65 + rainAmt * 0.9;
      const windX = 1.6 * rainAmt;
      const windZ = 0.9 * rainAmt;
      for (let i = 0; i < RAIN_COUNT; i++) {
        if (i >= activeCount) {
          rainVerts[i * 6 + 1] = -9999;
          rainVerts[i * 6 + 4] = -9999;
          continue;
        }
        rainOffsets[i * 3 + 1] -= rainSpeeds[i] * dt;
        rainOffsets[i * 3] += windX * dt;
        rainOffsets[i * 3 + 2] += windZ * dt;
        if (rainOffsets[i * 3 + 1] < -2.5) rainOffsets[i * 3 + 1] += RAIN_BOX_H;
        if (rainOffsets[i * 3] > RAIN_BOX_W * 0.5) rainOffsets[i * 3] -= RAIN_BOX_W;
        if (rainOffsets[i * 3 + 2] > RAIN_BOX_W * 0.5) rainOffsets[i * 3 + 2] -= RAIN_BOX_W;

        const wx = camPos.x + rainOffsets[i * 3];
        const wy = camPos.y + rainOffsets[i * 3 + 1];
        const wz = camPos.z + rainOffsets[i * 3 + 2];
        rainVerts[i * 6] = wx;
        rainVerts[i * 6 + 1] = wy;
        rainVerts[i * 6 + 2] = wz;
        rainVerts[i * 6 + 3] = wx - windX * 0.045;
        rainVerts[i * 6 + 4] = wy - streakLen;
        rainVerts[i * 6 + 5] = wz - windZ * 0.045;
      }
      rainGeo.attributes.position.needsUpdate = true;
    } else {
      rainLines.visible = false;
    }

    // Pulsing fireflies near roadside flora at night (retreat during heavy rain)
    const ffVis = nightAmt > 0.35 && rainAmt < 0.55;
    fireflyPoints.visible = ffVis;
    if (ffVis) {
      ffMat.opacity = (nightAmt - 0.3) * (1 - rainAmt * 1.4) * 0.92;
      for (let i = 0; i < FIREFLY_COUNT; i++) {
        const ph = ffPhase[i] + elapsed * 1.35;
        ffPos[i * 3] = ffBase[i * 3] + Math.sin(ph * 0.7) * 0.9;
        ffPos[i * 3 + 1] = ffBase[i * 3 + 1] + Math.sin(ph * 1.2) * 0.45;
        ffPos[i * 3 + 2] = ffBase[i * 3 + 2] + Math.cos(ph * 0.8) * 0.9;
      }
      ffGeo.attributes.position.needsUpdate = true;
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
      rainGeo.dispose();
      rainMat.dispose();
      ffGeo.dispose();
      ffMat.dispose();
    },
  };
}
