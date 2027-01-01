import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getStreamCrossings, groundHeightAt, sampleRoadByS } from './worldMath';

export interface ElephantCrossingInfo {
  active: boolean;
  distanceM: number;
  blockingRoad: boolean;
}

export interface WorldExtras {
  group: THREE.Group;
  update: (opts: {
    elapsed: number;
    dt: number;
    vx: number;
    vz: number;
    nightFactor: number;
    duskFactor: number;
    dawnFactor: number;
    rainIntensity: number;
    waterfallBoost: number;
    rainbowIntensity: number;
    sunDir: THREE.Vector3;
    skyHour: number;
  }) => ElephantCrossingInfo;
  dispose: () => void;
}

/**
 * Adds living Munnar atmosphere extras:
 * 1) Lit Kerala tiled-roof village houses (warm glowing windows & porches at dusk/night)
 * 2) Cascading animated waterfalls upstream of both stream crossings (stronger after rain)
 * 3) Post-rain rainbow arc in the opposite-sun sky
 * 4) Occasional dusk elephant crossing the hill road (articulated legs, trunk & ears)
 */
export function createWorldExtras(): WorldExtras {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  // --- 1. LIT KERALA HILLSIDE VILLAGE HOUSES ---
  const wallMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xded4be, roughness: 0.92, metalness: 0.0 }));
  const roofMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x8e3d28, roughness: 0.88, metalness: 0.0 }));
  const timberMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x4e3522, roughness: 0.9, metalness: 0.0 }));
  const windowGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffd28a,
      emissive: 0xffae47,
      emissiveIntensity: 0.05,
      roughness: 0.35,
    })
  );
  const houseLights: THREE.PointLight[] = [];

  const wallGeo = trackGeo(new THREE.BoxGeometry(5.6, 2.8, 4.2));
  const roofGeo = trackGeo(new THREE.ConeGeometry(4.5, 2.05, 4));
  roofGeo.rotateY(Math.PI / 4);
  const verandaGeo = trackGeo(new THREE.BoxGeometry(6.1, 0.25, 1.3));
  const pillarGeo = trackGeo(new THREE.CylinderGeometry(0.1, 0.1, 2.4, 6));
  const winGeo = trackGeo(new THREE.PlaneGeometry(0.92, 0.72));
  const doorGeo = trackGeo(new THREE.PlaneGeometry(0.95, 1.75));

  const houseSpots = [
    { s: 96, side: 1, dist: 16.5 },
    { s: 128, side: -1, dist: 18.0 },
    { s: 172, side: 1, dist: 15.2 },
    { s: 224, side: -1, dist: 17.5 },
    { s: 382, side: 1, dist: 16.0 },
    { s: 562, side: -1, dist: 15.8 },
  ];

  const wallGeos: THREE.BufferGeometry[] = [];
  const roofGeos: THREE.BufferGeometry[] = [];
  const timberGeos: THREE.BufferGeometry[] = [];
  const winGeos: THREE.BufferGeometry[] = [];
  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _p = new THREE.Vector3();
  const _sc = new THREE.Vector3(1, 1, 1);
  const _e = new THREE.Euler();
  const _hMat = new THREE.Matrix4();
  const _partMat = new THREE.Matrix4();

  const pushTransformed = (arr: THREE.BufferGeometry[], src: THREE.BufferGeometry, local: THREE.Matrix4) => {
    const g = src.index ? src.toNonIndexed() : src.clone();
    _m.multiplyMatrices(_hMat, local);
    g.applyMatrix4(_m);
    arr.push(g);
  };

  for (let i = 0; i < houseSpots.length; i++) {
    const hs = houseSpots[i];
    const rn = sampleRoadByS(hs.s);
    const rx = rn.tz;
    const rz = -rn.tx;
    const hx = rn.x + rx * hs.side * hs.dist;
    const hz = rn.z + rz * hs.side * hs.dist;
    const hy = groundHeightAt(hx, hz) - 0.15;

    _q.setFromEuler(_e.set(0, Math.atan2(-rx * hs.side, -rz * hs.side), 0));
    _hMat.compose(_p.set(hx, hy, hz), _q, _sc.set(1, 1, 1));

    _partMat.makeTranslation(0, 1.4, 0);
    pushTransformed(wallGeos, wallGeo, _partMat);

    _partMat.compose(_p.set(0, 3.65, 0), _q.identity(), _sc.set(1.06, 1.0, 0.85));
    pushTransformed(roofGeos, roofGeo, _partMat);

    _partMat.makeTranslation(0, 0.16, 2.5);
    pushTransformed(timberGeos, verandaGeo, _partMat);

    for (const px of [-2.4, 2.4]) {
      _partMat.makeTranslation(px, 1.35, 2.8);
      pushTransformed(timberGeos, pillarGeo, _partMat);
    }

    _partMat.makeTranslation(0, 1.05, 2.115);
    pushTransformed(timberGeos, doorGeo, _partMat);

    for (const wx of [-1.65, 1.65]) {
      _partMat.makeTranslation(wx, 1.55, 2.115);
      pushTransformed(winGeos, winGeo, _partMat);
      _partMat.compose(_p.set(wx, 1.55, -2.115), _q.setFromEuler(_e.set(0, Math.PI, 0)), _sc.set(1, 1, 1));
      pushTransformed(winGeos, winGeo, _partMat);
    }

    // Add warm porch glow PointLight to the nearest village cottages so night drives feel alive
    if (i < 3 || i === 4) {
      const pl = new THREE.PointLight(0xffb55c, 0, 22, 1.6);
      pl.position.set(0, 2.2, 3.2).applyMatrix4(_hMat);
      group.add(pl);
      houseLights.push(pl);
    }
  }

  const mergeBatch = (geos: THREE.BufferGeometry[], mat: THREE.Material, receiveShadow = false) => {
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!merged) return;
    trackGeo(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.receiveShadow = receiveShadow;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  };
  mergeBatch(wallGeos, wallMat, true);
  mergeBatch(roofGeos, roofMat, false);
  mergeBatch(timberGeos, timberMat, false);
  mergeBatch(winGeos, windowGlowMat, false);
  let lastWfBoost = -1;
  let lastLightsOn = -1;

  // --- 2. CASCADING MOUNTAIN WATERFALLS (surge strongly after monsoon rain!) ---
  const wfTimeUniform = { value: 0 };
  const wfBoostUniform = { value: 0 };
  const wfMat = trackMat(
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: wfTimeUniform,
        uBoost: wfBoostUniform,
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
        uniform float uBoost;
        varying vec2 vUv;
        void main() {
          float speed = 1.6 + uBoost * 2.2;
          float streak1 = sin(vUv.x * 26.0) * 0.5 + 0.5;
          float streak2 = sin((vUv.y * 10.0 + uTime * speed) + vUv.x * 14.0) * 0.5 + 0.5;
          float streak3 = sin((vUv.y * 18.0 + uTime * speed * 1.45) - vUv.x * 9.0) * 0.5 + 0.5;
          float edgeX = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);
          float edgeY = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.85, vUv.y);
          float foam = mix(0.35, 1.0, streak1 * 0.4 + streak2 * 0.35 + streak3 * 0.25);
          vec3 baseCol = mix(vec3(0.45, 0.68, 0.72), vec3(0.92, 0.96, 0.97), foam * (0.65 + uBoost * 0.35));
          float alpha = edgeX * edgeY * (0.34 + uBoost * 0.42) * (0.55 + foam * 0.45);
          gl_FragColor = vec4(baseCol, alpha);
        }
      `,
    })
  );
  const wfSprayMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xe6f0f2,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    })
  );
  const wfSheetGeo = trackGeo(new THREE.PlaneGeometry(5.6, 16.5, 1, 6));
  const wfSprayGeo = trackGeo(new THREE.SphereGeometry(2.6, 10, 8));
  const waterfallMeshes: THREE.Mesh[] = [];
  const waterfallSprays: THREE.Mesh[] = [];
  const cliffGeo = trackGeo(new THREE.DodecahedronGeometry(6.2, 1));
  const cliffMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x4b5349, roughness: 0.96 }));

  for (const c of getStreamCrossings()) {
    const wx = c.x + c.tx * 24;
    const wz = c.z + c.tz * 24;
    const baseY = c.waterY;
    const cliff = new THREE.Mesh(cliffGeo, cliffMat);
    cliff.scale.set(1.3, 1.55, 0.9);
    cliff.position.set(wx + c.tx * 3.8, baseY + 4.8, wz + c.tz * 3.8);
    cliff.lookAt(c.x, baseY + 4.8, c.z);
    group.add(cliff);

    const sheet = new THREE.Mesh(wfSheetGeo, wfMat);
    sheet.position.set(wx, baseY + 7.6, wz);
    sheet.lookAt(c.x, baseY + 7.6, c.z);
    group.add(sheet);
    waterfallMeshes.push(sheet);

    const spray = new THREE.Mesh(wfSprayGeo, wfSprayMat);
    spray.position.set(wx - c.tx * 1.2, baseY + 1.0, wz - c.tz * 1.2);
    spray.scale.set(1.5, 0.72, 1.35);
    group.add(spray);
    waterfallSprays.push(spray);
  }

  // --- 3. POST-RAIN RAINBOW ARC ---
  const rbGeo = trackGeo(new THREE.RingGeometry(155, 182, 48, 1, 0, Math.PI));
  const rbOpacityUniform = { value: 0.0 };
  const rbMat = trackMat(
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uOpacity: rbOpacityUniform,
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vPos;
        void main() {
          vUv = uv;
          vPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vPos;
        vec3 spectrum(float t) {
          vec3 c = 0.5 + 0.5 * cos(6.28318 * (t * 0.85 + vec3(0.0, 0.33, 0.67)));
          return c;
        }
        void main() {
          float r = length(vPos.xy);
          float band = clamp((r - 155.0) / 27.0, 0.0, 1.0);
          float softEdge = smoothstep(0.0, 0.18, band) * smoothstep(1.0, 0.82, band);
          float horizonFade = smoothstep(-2.0, 26.0, vPos.y);
          vec3 col = spectrum(1.0 - band);
          gl_FragColor = vec4(col, softEdge * horizonFade * uOpacity * 0.38);
        }
      `,
    })
  );
  const rainbowMesh = new THREE.Mesh(rbGeo, rbMat);
  rainbowMesh.renderOrder = -1;
  rainbowMesh.visible = false;
  group.add(rainbowMesh);

  // --- 4. OCCASIONAL KERALA ELEPHANT CROSSING AT DUSK ---
  const elGroup = new THREE.Group();
  const elSkinMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x3b3835, roughness: 0.94, metalness: 0.0 }));
  const tuskMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xebe3cc, roughness: 0.45, metalness: 0.05 }));

  const elBody = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.55, 1.38, 2.7)), elSkinMat);
  elBody.position.set(0, 1.88, 0);
  elBody.castShadow = true;
  elGroup.add(elBody);

  const elHead = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.12, 1.05, 1.15)), elSkinMat);
  elHead.position.set(0, 2.28, 1.52);
  elHead.castShadow = true;
  elGroup.add(elHead);

  const earGeo = trackGeo(new THREE.BoxGeometry(0.12, 0.92, 0.72));
  const earL = new THREE.Mesh(earGeo, elSkinMat);
  earL.position.set(0.68, 2.28, 1.34);
  const earR = new THREE.Mesh(earGeo, elSkinMat);
  earR.position.set(-0.68, 2.28, 1.34);
  elGroup.add(earL, earR);

  const trunkPivot = new THREE.Group();
  trunkPivot.position.set(0, 2.02, 2.1);
  const trunkSeg = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.16, 0.22, 1.48, 8)), elSkinMat);
  trunkSeg.position.set(0, -0.68, 0.14);
  trunkSeg.rotation.x = 0.22;
  trunkPivot.add(trunkSeg);
  elGroup.add(trunkPivot);

  const tuskGeo = trackGeo(new THREE.ConeGeometry(0.075, 0.85, 8));
  for (const side of [-1, 1]) {
    const tusk = new THREE.Mesh(tuskGeo, tuskMat);
    tusk.rotation.x = Math.PI * 0.42;
    tusk.position.set(side * 0.34, 1.9, 2.26);
    elGroup.add(tusk);
  }

  const legGeo = trackGeo(new THREE.CylinderGeometry(0.22, 0.26, 1.45, 8));
  const legPivots: THREE.Group[] = [];
  for (const [lx, lz] of [
    [-0.48, 0.88],
    [0.48, 0.88],
    [-0.48, -0.88],
    [0.48, -0.88],
  ]) {
    const lp = new THREE.Group();
    lp.position.set(lx, 1.35, lz);
    const lMesh = new THREE.Mesh(legGeo, elSkinMat);
    lMesh.position.y = -0.68;
    lMesh.castShadow = true;
    lp.add(lMesh);
    elGroup.add(lp);
    legPivots.push(lp);
  }

  const elCrossingNode = sampleRoadByS(115);
  const elRightX = elCrossingNode.tz;
  const elRightZ = -elCrossingNode.tx;
  let elProgress = -11; // meters lateral offset across road
  let elActive = false;
  let elWalkPhase = 0;
  elGroup.visible = false;
  group.add(elGroup);

  const update: WorldExtras['update'] = (opts) => {
    const duskWindow = opts.duskFactor > 0.26 || (opts.skyHour >= 17.4 && opts.skyHour <= 19.6);
    const lightsOn = opts.nightFactor > 0.2 || opts.duskFactor > 0.35 || opts.rainIntensity > 0.65;

    // 1. Warm lit village houses at dusk/night (skip redundant intensity writes)
    const nextGlow = lightsOn ? 1.85 + opts.nightFactor * 1.15 : 0.04;
    if (Math.abs(nextGlow - lastLightsOn) > 0.02) {
      lastLightsOn = nextGlow;
      windowGlowMat.emissiveIntensity = nextGlow;
      const plIntensity = lightsOn ? 3.8 + opts.nightFactor * 4.2 : 0;
      for (const pl of houseLights) {
        pl.intensity = plIntensity;
      }
    }

    // 2. Waterfalls surge after rain (skip redundant scale updates when steady)
    wfTimeUniform.value = opts.elapsed;
    if (Math.abs(opts.waterfallBoost - lastWfBoost) > 0.005) {
      lastWfBoost = opts.waterfallBoost;
      wfBoostUniform.value = opts.waterfallBoost;
      wfSprayMat.opacity = 0.16 + opts.waterfallBoost * 0.28;
      const s = 1 + opts.waterfallBoost * 0.42;
      const sx = 1.35 + opts.waterfallBoost * 0.9;
      const sy = 0.65 + opts.waterfallBoost * 0.55;
      const sz = 1.3 + opts.waterfallBoost * 0.7;
      for (let i = 0; i < waterfallMeshes.length; i++) {
        waterfallMeshes[i].scale.set(s, 1, 1);
        waterfallSprays[i].scale.set(sx, sy, sz);
      }
    }

    // 3. Post-rain rainbow arc in the opposite-sun sky
    const rbVis = opts.rainbowIntensity > 0.03;
    rainbowMesh.visible = rbVis;
    if (rbVis) {
      rbOpacityUniform.value = opts.rainbowIntensity;
      // Place arc opposite the sun direction around the vehicle
      const oppX = -opts.sunDir.x;
      const oppZ = -opts.sunDir.z;
      const oppLen = Math.hypot(oppX, oppZ) || 1;
      const nx = oppX / oppLen;
      const nz = oppZ / oppLen;
      rainbowMesh.position.set(opts.vx + nx * 290, 22, opts.vz + nz * 290);
      rainbowMesh.lookAt(opts.vx, 22, opts.vz);
    }

    // 4. Dusk Elephant crossing (triggers smoothly when player drives near s=115 at dusk)
    const distToCrossing = Math.hypot(opts.vx - elCrossingNode.x, opts.vz - elCrossingNode.z);
    if (duskWindow && !elActive && distToCrossing < 62 && distToCrossing > 8 && elProgress <= -10) {
      elActive = true;
    }
    if (!duskWindow && elProgress > 12) {
      elActive = false;
      elProgress = -11;
    }

    let blockingRoad = false;
    if (elActive) {
      elProgress += opts.dt * 1.45;
      elWalkPhase += opts.dt * 3.1;
      const ex = elCrossingNode.x + elRightX * elProgress;
      const ez = elCrossingNode.z + elRightZ * elProgress;
      const ey = groundHeightAt(ex, ez);
      elGroup.visible = true;
      elGroup.position.set(ex, ey, ez);
      elGroup.rotation.y = Math.atan2(elRightX, elRightZ);

      legPivots[0].rotation.x = Math.sin(elWalkPhase) * 0.28;
      legPivots[1].rotation.x = -Math.sin(elWalkPhase) * 0.28;
      legPivots[2].rotation.x = -Math.sin(elWalkPhase) * 0.28;
      legPivots[3].rotation.x = Math.sin(elWalkPhase) * 0.28;
      trunkPivot.rotation.x = Math.sin(elWalkPhase * 0.7) * 0.22;
      earL.rotation.y = 0.2 + Math.sin(elWalkPhase * 0.9) * 0.16;
      earR.rotation.y = -0.2 - Math.sin(elWalkPhase * 0.9) * 0.16;

      blockingRoad = Math.abs(elProgress) < 5.5;
      if (elProgress > 14) {
        elActive = false;
        elGroup.visible = false;
      }
      return {
        active: true,
        distanceM: Math.hypot(opts.vx - ex, opts.vz - ez),
        blockingRoad,
      };
    }

    elGroup.visible = false;
    return { active: false, distanceM: 999, blockingRoad: false };
  };

  return {
    group,
    update,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
