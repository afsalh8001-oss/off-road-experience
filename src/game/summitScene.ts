import * as THREE from 'three';
import { getSummitLayout, groundHeightAt } from './worldMath';

export interface SummitInteractionTarget {
  kind: 'none' | 'tea_shop' | 'bench' | 'campfire';
  label: string;
  distanceM: number;
}

export interface SummitScene {
  group: THREE.Group;
  radioWorldPos: THREE.Vector3;
  getInteractionTarget: (x: number, z: number) => SummitInteractionTarget;
  update: (opts: {
    elapsed: number;
    dt: number;
    nightFactor: number;
    duskFactor: number;
    rainIntensity: number;
    waterfallBoost: number;
    playerX?: number;
    playerZ?: number;
  }) => void;
  dispose: () => void;
}

function makeCanvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds the complete Munnar Hilltop Destination:
 * - Summit marker board & safety railing overlooking a vast mist sea & layered Western Ghats
 * - Authentic Kerala Chaya Kada ("ചായക്കട") with tin roof, benches, snack jar, hanging bananas,
 *   steaming brass samovar, kettle & glasses, vintage radio, shopkeeper, locals & sleeping dog
 * - Terraced tea pickers, summit cliff waterfall, grazing cattle, railing monkeys, distant temple
 * - Night campfire with flickering flames, embers & warm orange light
 */
export function createSummitScene(): SummitScene {
  const group = new THREE.Group();
  const layout = getSummitLayout();
  const disposables: Array<{ dispose: () => void }> = [];
  const tGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const tMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };
  const tTex = <T extends THREE.Texture>(t: T): T => {
    disposables.push(t);
    return t;
  };

  // --- Shared PBR materials ---
  const woodMat = tMat(new THREE.MeshStandardMaterial({ color: 0x5c3c24, roughness: 0.9, metalness: 0.0 }));
  const darkWoodMat = tMat(new THREE.MeshStandardMaterial({ color: 0x3f2818, roughness: 0.92, metalness: 0.0 }));
  const tinRoofMat = tMat(new THREE.MeshStandardMaterial({ color: 0x5a6368, roughness: 0.56, metalness: 0.62 }));
  const railMetalMat = tMat(new THREE.MeshStandardMaterial({ color: 0x3c4347, roughness: 0.52, metalness: 0.65 }));
  const brassMat = tMat(new THREE.MeshStandardMaterial({ color: 0xc9963e, roughness: 0.28, metalness: 0.85 }));
  const creamWallMat = tMat(new THREE.MeshStandardMaterial({ color: 0xd9cdb4, roughness: 0.92, metalness: 0.0 }));
  const skinMat = tMat(new THREE.MeshStandardMaterial({ color: 0x7c4e31, roughness: 0.82 }));
  const whiteClothMat = tMat(new THREE.MeshStandardMaterial({ color: 0xebe8df, roughness: 0.92 }));
  const glassMat = tMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xdcebf0,
      transparent: true,
      opacity: 0.42,
      roughness: 0.12,
      metalness: 0.05,
    })
  );

  // --- 1. ROADSIDE MARKER BOARD ("VIEWPOINT & CHAYA KADA") ---
  const signGroup = new THREE.Group();
  signGroup.position.set(layout.markerBoard.x, layout.markerBoard.y, layout.markerBoard.z);
  signGroup.rotation.y = layout.markerBoard.yaw;
  const postGeo = tGeo(new THREE.BoxGeometry(0.14, 2.3, 0.14));
  for (const px of [-0.85, 0.85]) {
    const post = new THREE.Mesh(postGeo, darkWoodMat);
    post.position.set(px, 1.15, 0);
    signGroup.add(post);
  }
  const markerTex = tTex(
    makeCanvasTexture(512, 192, (ctx, w, h) => {
      ctx.fillStyle = '#183a2c';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#d99b43';
      ctx.lineWidth = 10;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = '#f2ede0';
      ctx.font = 'bold 42px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('VIEWPOINT  ▲', w / 2, 74);
      ctx.fillStyle = '#e6c278';
      ctx.font = 'bold 34px sans-serif';
      ctx.fillText('ചായക്കട · 1,720m', w / 2, 128);
      ctx.fillStyle = '#c8d6cc';
      ctx.font = '20px monospace';
      ctx.fillText('STEEP SWITCHBACK · 4L RECOMMENDED', w / 2, 162);
    })
  );
  const boardMesh = new THREE.Mesh(
    tGeo(new THREE.BoxGeometry(2.25, 0.9, 0.1)),
    tMat(new THREE.MeshStandardMaterial({ map: markerTex, roughness: 0.72 }))
  );
  boardMesh.position.y = 2.05;
  signGroup.add(boardMesh);
  group.add(signGroup);

  // --- 2. SUMMIT PARKING STONES & VIEWPOINT SAFETY RAILING ---
  const stoneGeo = tGeo(new THREE.BoxGeometry(0.75, 0.34, 0.42));
  const stoneMat = tMat(new THREE.MeshStandardMaterial({ color: 0xc8c0b4, roughness: 0.95 }));
  const p = layout.parking;
  const rx = Math.cos(p.heading);
  const rz = -Math.sin(p.heading);
  const fx = Math.sin(p.heading);
  const fz = Math.cos(p.heading);
  for (let i = -5; i <= 5; i++) {
    const sx = p.x + rx * i * 2.1 + fx * 12.2;
    const sz = p.z + rz * i * 2.1 + fz * 12.2;
    const sy = groundHeightAt(sx, sz) + 0.12;
    const st = new THREE.Mesh(stoneGeo, stoneMat);
    st.position.set(sx, sy, sz);
    st.rotation.y = p.heading;
    group.add(st);
  }

  // Long cliff-edge wooden/steel viewpoint safety railing
  const railGroup = new THREE.Group();
  const railCenter = layout.viewpointEdge;
  railGroup.position.set(railCenter.x, railCenter.y, railCenter.z);
  const railSpan = 30;
  const railPostGeo = tGeo(new THREE.CylinderGeometry(0.06, 0.065, 1.15, 6));
  for (let x = -railSpan * 0.5; x <= railSpan * 0.5; x += 2.5) {
    const rp = new THREE.Mesh(railPostGeo, railMetalMat);
    rp.position.set(x, 0.56, 0);
    railGroup.add(rp);
  }
  const topRail = new THREE.Mesh(tGeo(new THREE.BoxGeometry(railSpan + 0.2, 0.08, 0.08)), railMetalMat);
  topRail.position.set(0, 1.1, 0);
  const midRail = new THREE.Mesh(tGeo(new THREE.BoxGeometry(railSpan + 0.2, 0.055, 0.055)), railMetalMat);
  midRail.position.set(0, 0.62, 0);
  railGroup.add(topRail, midRail);
  group.add(railGroup);

  // --- 3. MIST SEA BELOW & LAYERED WESTERN GHATS SILHOUETTES ---
  const mistSeaGeo = tGeo(new THREE.PlaneGeometry(900, 420, 1, 1));
  mistSeaGeo.rotateX(-Math.PI / 2);
  const mistTimeUniform = { value: 0 };
  const mistNightUniform = { value: 0 };
  const mistSeaMat = tMat(
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: mistTimeUniform,
        uNight: mistNightUniform,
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
        uniform float uNight;
        varying vec2 vUv;
        void main() {
          float w1 = sin(vUv.x * 16.0 + uTime * 0.08) * cos(vUv.y * 10.0 - uTime * 0.05);
          float w2 = sin(vUv.x * 29.0 - uTime * 0.11 + vUv.y * 14.0) * 0.5;
          float cloud = smoothstep(-0.6, 0.85, (w1 + w2) * 0.55);
          float edge = smoothstep(0.0, 0.18, vUv.y) * smoothstep(1.0, 0.8, vUv.y) * smoothstep(0.0, 0.14, vUv.x) * smoothstep(1.0, 0.86, vUv.x);
          vec3 dayCol = vec3(0.88, 0.92, 0.93);
          vec3 nightCol = vec3(0.14, 0.21, 0.30);
          vec3 col = mix(dayCol, nightCol, uNight);
          gl_FragColor = vec4(col, edge * (0.45 + cloud * 0.38));
        }
      `,
    })
  );
  const mistSea = new THREE.Mesh(mistSeaGeo, mistSeaMat);
  mistSea.position.set(p.x, layout.mistSeaY, layout.viewpointEdge.z + 185);
  group.add(mistSea);

  // 3 Layered distant Western Ghats peak ridges rising through the mist sea
  const ridgeDefs = [
    { dist: 210, width: 420, height: 68, color: 0x3b5856, yOff: -12 },
    { dist: 310, width: 560, height: 98, color: 0x4b6572, yOff: -6 },
    { dist: 420, width: 700, height: 126, color: 0x5c7282, yOff: 0 },
  ];
  const ghatMats: THREE.MeshBasicMaterial[] = [];
  for (let r = 0; r < ridgeDefs.length; r++) {
    const rd = ridgeDefs[r];
    const shape = new THREE.Shape();
    shape.moveTo(-rd.width * 0.5, -45);
    const segs = 24;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const x = -rd.width * 0.5 + t * rd.width;
      const h =
        Math.sin(t * Math.PI) * rd.height * (0.68 + 0.32 * Math.sin(t * 14 + r * 2.1)) +
        Math.cos(t * 24 - r) * 8;
      shape.lineTo(x, h);
    }
    shape.lineTo(rd.width * 0.5, -45);
    shape.closePath();
    const rMat = tMat(new THREE.MeshBasicMaterial({ color: rd.color, fog: true }));
    ghatMats.push(rMat);
    const rMesh = new THREE.Mesh(tGeo(new THREE.ShapeGeometry(shape)), rMat);
    rMesh.position.set(p.x + (r - 1) * 35, layout.mistSeaY + rd.yOff, layout.viewpointEdge.z + rd.dist);
    group.add(rMesh);
  }

  // --- 4. KERALA ROADSIDE TEA SHOP ("ചായക്കട") ---
  const shop = new THREE.Group();
  shop.position.set(layout.teaShop.x, layout.teaShop.y, layout.teaShop.z);
  shop.rotation.y = layout.teaShop.yaw;

  // Raised red-oxide concrete plinth floor
  const plinth = new THREE.Mesh(
    tGeo(new THREE.BoxGeometry(5.8, 0.32, 3.8)),
    tMat(new THREE.MeshStandardMaterial({ color: 0x7b3324, roughness: 0.88 }))
  );
  plinth.position.y = 0.16;
  shop.add(plinth);

  // Back & half-side weathered cream/timber walls
  const backWall = new THREE.Mesh(tGeo(new THREE.BoxGeometry(5.4, 2.75, 0.18)), creamWallMat);
  backWall.position.set(0, 1.65, -1.62);
  shop.add(backWall);

  for (const sx of [-2.62, 2.62]) {
    const sideLower = new THREE.Mesh(tGeo(new THREE.BoxGeometry(0.18, 1.35, 3.3)), creamWallMat);
    sideLower.position.set(sx, 0.96, -0.05);
    shop.add(sideLower);
  }

  // Corner timber posts
  const shopPostGeo = tGeo(new THREE.BoxGeometry(0.13, 2.85, 0.13));
  for (const [px, pz] of [
    [-2.58, 1.56],
    [2.58, 1.56],
    [-2.58, -1.56],
    [2.58, -1.56],
    [0, 1.56],
  ]) {
    const sp = new THREE.Mesh(shopPostGeo, darkWoodMat);
    sp.position.set(px, 1.72, pz);
    shop.add(sp);
  }

  // Sloped corrugated tin roof with cozy rain overhang
  const roofMesh = new THREE.Mesh(tGeo(new THREE.BoxGeometry(6.7, 0.1, 4.95)), tinRoofMat);
  roofMesh.position.set(0, 3.22, 0.12);
  roofMesh.rotation.x = 0.16;
  shop.add(roofMesh);

  // Hand-painted Malayalam signboard: "ചായക്കട"
  const chayaSignTex = tTex(
    makeCanvasTexture(512, 160, (ctx, w, h) => {
      ctx.fillStyle = '#f2e5c4';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#8b2f1c';
      ctx.lineWidth = 10;
      ctx.strokeRect(8, 8, w - 16, h - 16);
      ctx.fillStyle = '#7a2414';
      ctx.font = 'bold 74px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('ചായക്കട', w / 2, h / 2 - 8);
      ctx.fillStyle = '#3c523e';
      ctx.font = 'bold 20px monospace';
      ctx.fillText('SUMMIT TEA & PAZHAMPORI', w / 2, h - 28);
    })
  );
  const chayaSign = new THREE.Mesh(
    tGeo(new THREE.BoxGeometry(2.75, 0.78, 0.08)),
    tMat(new THREE.MeshStandardMaterial({ map: chayaSignTex, roughness: 0.78 }))
  );
  chayaSign.position.set(0, 2.46, 2.62);
  shop.add(chayaSign);
  const bracketGeo = tGeo(new THREE.BoxGeometry(0.06, 0.28, 0.06));
  for (const bx of [-0.95, 0.95]) {
    const bracket = new THREE.Mesh(bracketGeo, darkWoodMat);
    bracket.position.set(bx, 2.91, 2.58);
    shop.add(bracket);
  }

  // Front counter plank
  const counter = new THREE.Mesh(tGeo(new THREE.BoxGeometry(4.2, 0.96, 0.68)), woodMat);
  counter.position.set(-0.35, 0.8, 0.95);
  shop.add(counter);

  // Steaming brass samovar + spout
  const samovar = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.16, 0.2, 0.56, 12)), brassMat);
  samovar.position.set(-1.55, 1.56, 0.95);
  const samovarCap = new THREE.Mesh(tGeo(new THREE.ConeGeometry(0.17, 0.14, 12)), brassMat);
  samovarCap.position.set(-1.55, 1.9, 0.95);
  shop.add(samovar, samovarCap);

  // Rising steam puffs above brass samovar
  const steamGeo = tGeo(new THREE.SphereGeometry(0.09, 8, 6));
  const steamMat = tMat(
    new THREE.MeshBasicMaterial({ color: 0xf4f7f5, transparent: true, opacity: 0.42, depthWrite: false })
  );
  const steamPuffs: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const sf = new THREE.Mesh(steamGeo, steamMat);
    sf.position.set(-1.55, 2.02 + i * 0.14, 0.95);
    shop.add(sf);
    steamPuffs.push(sf);
  }

  // Kettle & chaya glasses on counter
  const kettle = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.09, 0.13, 0.22, 10)), railMetalMat);
  kettle.position.set(-0.75, 1.39, 0.95);
  shop.add(kettle);
  const teaLiquidMat = tMat(new THREE.MeshStandardMaterial({ color: 0x9c5526, roughness: 0.28 }));
  for (let i = 0; i < 4; i++) {
    const gx = -0.25 + i * 0.16;
    const cup = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.036, 0.028, 0.09, 8)), glassMat);
    cup.position.set(gx, 1.325, 0.98);
    const tea = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.03, 0.025, 0.06, 8)), teaLiquidMat);
    tea.position.set(gx, 1.315, 0.98);
    shop.add(cup, tea);
  }

  // Glass snack jar filled with golden pazhampori & vadas
  const jar = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.18, 0.18, 0.36, 12)), glassMat);
  jar.position.set(0.82, 1.46, 0.95);
  const snackMat = tMat(new THREE.MeshStandardMaterial({ color: 0xc97b24, roughness: 0.85 }));
  for (let i = 0; i < 5; i++) {
    const sn = new THREE.Mesh(tGeo(new THREE.BoxGeometry(0.12, 0.065, 0.08)), snackMat);
    sn.position.set(0.82 + (i % 2 - 0.5) * 0.1, 1.35 + i * 0.055, 0.95 + (i % 3 - 1) * 0.04);
    sn.rotation.y = i * 0.9;
    shop.add(sn);
  }
  const jarLid = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.19, 0.19, 0.04, 12)), railMetalMat);
  jarLid.position.set(0.82, 1.65, 0.95);
  shop.add(jar, jarLid);

  // Vintage transistor radio sitting on counter shelf
  const radioMesh = new THREE.Mesh(
    tGeo(new THREE.BoxGeometry(0.32, 0.18, 0.14)),
    tMat(new THREE.MeshStandardMaterial({ color: 0x3a241b, roughness: 0.65 }))
  );
  radioMesh.position.set(1.42, 1.37, 0.88);
  const radioDial = new THREE.Mesh(
    tGeo(new THREE.PlaneGeometry(0.18, 0.06)),
    tMat(new THREE.MeshBasicMaterial({ color: 0xf7c96a }))
  );
  radioDial.position.set(1.42, 1.39, 0.955);
  shop.add(radioMesh, radioDial);

  // Hanging yellow-green Kerala banana bunches from front roof beam
  const bananaYellow = tMat(new THREE.MeshStandardMaterial({ color: 0xdfb938, roughness: 0.65 }));
  const bananaGreen = tMat(new THREE.MeshStandardMaterial({ color: 0x769934, roughness: 0.7 }));
  for (const [bx, matB] of [
    [-1.95, bananaYellow],
    [2.05, bananaGreen],
  ] as const) {
    const bunch = new THREE.Group();
    bunch.position.set(bx, 2.55, 1.48);
    const stem = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.025, 0.025, 0.65, 6)), darkWoodMat);
    stem.position.y = 0.25;
    bunch.add(stem);
    for (let k = 0; k < 6; k++) {
      const ang = (k / 6) * Math.PI * 2;
      const b = new THREE.Mesh(tGeo(new THREE.CapsuleGeometry(0.036, 0.16, 4, 6)), matB);
      b.position.set(Math.cos(ang) * 0.1, -0.05 - (k % 2) * 0.14, Math.sin(ang) * 0.1);
      b.rotation.z = Math.cos(ang) * 0.35;
      bunch.add(b);
    }
    shop.add(bunch);
  }

  // Front wooden tea benches
  const makeBench = (len = 2.0) => {
    const bg = new THREE.Group();
    const top = new THREE.Mesh(tGeo(new THREE.BoxGeometry(len, 0.08, 0.42)), woodMat);
    top.position.y = 0.48;
    const legGeo = tGeo(new THREE.BoxGeometry(0.1, 0.48, 0.38));
    const l1 = new THREE.Mesh(legGeo, darkWoodMat);
    l1.position.set(-len * 0.38, 0.24, 0);
    const l2 = new THREE.Mesh(legGeo, darkWoodMat);
    l2.position.set(len * 0.38, 0.24, 0);
    bg.add(top, l1, l2);
    return bg;
  };
  const frontBench = makeBench(2.4);
  frontBench.position.set(-0.3, 0.32, 2.15);
  shop.add(frontBench);

  // Hanging kerosene / brass lantern (glows cosy amber at dusk/night/rain!)
  const lanternBulbMat = tMat(
    new THREE.MeshStandardMaterial({
      color: 0xffd284,
      emissive: 0xff9f38,
      emissiveIntensity: 0.4,
      roughness: 0.25,
    })
  );
  const lantern = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.09, 0.11, 0.22, 8)), lanternBulbMat);
  lantern.position.set(0.25, 2.48, 1.38);
  shop.add(lantern);
  const lanternLight = new THREE.PointLight(0xffa947, 2.5, 22, 1.3);
  lanternLight.position.set(0.25, 2.38, 1.55);
  shop.add(lanternLight);

  // Shopkeeper + 2 local villagers
  const makePerson = (shirtHex: number, lungiHex: number, seated = false) => {
    const pg = new THREE.Group();
    const legs = new THREE.Mesh(
      tGeo(new THREE.CylinderGeometry(0.18, 0.22, seated ? 0.48 : 0.86, 8)),
      tMat(new THREE.MeshStandardMaterial({ color: lungiHex, roughness: 0.92 }))
    );
    legs.position.y = seated ? 0.24 : 0.43;
    const torso = new THREE.Mesh(
      tGeo(new THREE.BoxGeometry(0.42, 0.56, 0.24)),
      tMat(new THREE.MeshStandardMaterial({ color: shirtHex, roughness: 0.88 }))
    );
    torso.position.y = seated ? 0.72 : 1.08;
    const head = new THREE.Mesh(tGeo(new THREE.SphereGeometry(0.145, 10, 8)), skinMat);
    head.position.y = seated ? 1.12 : 1.48;
    pg.add(legs, torso, head);
    return pg;
  };
  const shopkeeper = makePerson(0xf0ece0, 0xe8e4d8, false);
  shopkeeper.position.set(-0.3, 0.32, 0.2);
  shop.add(shopkeeper);

  const localBench = makePerson(0x3b6c94, 0x2c4b3c, true);
  localBench.position.set(-1.05, 0.78, 2.15);
  localBench.rotation.y = Math.PI;
  shop.add(localBench);

  // Sleeping curled brown dog beside the tea bench
  const dogGroup = new THREE.Group();
  const dogFur = tMat(new THREE.MeshStandardMaterial({ color: 0x8b5a2f, roughness: 0.94 }));
  const dogBody = new THREE.Mesh(tGeo(new THREE.SphereGeometry(0.24, 10, 8)), dogFur);
  dogBody.scale.set(1.35, 0.58, 0.9);
  dogBody.position.set(0, 0.14, 0);
  const dogHead = new THREE.Mesh(tGeo(new THREE.SphereGeometry(0.13, 8, 6)), dogFur);
  dogHead.position.set(0.28, 0.16, 0.08);
  dogGroup.add(dogBody, dogHead);
  dogGroup.position.set(1.55, 0.32, 2.08);
  dogGroup.rotation.y = -0.5;
  shop.add(dogGroup);

  group.add(shop);

  // Compute radio world position for 3D Web Audio music
  shop.updateMatrixWorld(true);
  const radioWorldPos = new THREE.Vector3();
  radioMesh.getWorldPosition(radioWorldPos);

  // --- 5. VIEWPOINT BENCH (sit and enjoy the mist sea!) ---
  const viewBench = makeBench(2.4);
  viewBench.position.set(layout.bench.x, layout.bench.y, layout.bench.z);
  viewBench.rotation.y = layout.bench.yaw;
  group.add(viewBench);

  // --- 6. NIGHT CAMPFIRE WITH LOCALS ---
  const fireGroup = new THREE.Group();
  fireGroup.position.set(layout.campfire.x, layout.campfire.y, layout.campfire.z);
  const logGeo = tGeo(new THREE.CylinderGeometry(0.08, 0.09, 1.05, 6));
  for (let i = 0; i < 4; i++) {
    const lg = new THREE.Mesh(logGeo, darkWoodMat);
    lg.rotation.z = Math.PI / 2;
    lg.rotation.y = (i / 4) * Math.PI;
    lg.position.y = 0.09;
    fireGroup.add(lg);
  }
  const ringStoneGeo = tGeo(new THREE.SphereGeometry(0.15, 7, 5));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const st = new THREE.Mesh(ringStoneGeo, stoneMat);
    st.position.set(Math.cos(a) * 0.72, 0.08, Math.sin(a) * 0.72);
    st.scale.set(1, 0.65, 1);
    fireGroup.add(st);
  }
  const flameMat = tMat(
    new THREE.MeshBasicMaterial({
      color: 0xff8f24,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  const flameInner = new THREE.Mesh(tGeo(new THREE.ConeGeometry(0.28, 0.78, 8)), flameMat);
  flameInner.position.y = 0.45;
  const flameLight = new THREE.PointLight(0xff7e26, 0, 20, 1.45);
  flameLight.position.set(0, 1.0, 0);
  fireGroup.add(flameInner, flameLight);

  // Two locals gathered warmly by the campfire
  const fireLocal1 = makePerson(0x9e4b3a, 0x3b4856, true);
  fireLocal1.position.set(-1.35, 0.0, 0.35);
  fireLocal1.rotation.y = Math.PI * 0.45;
  const fireLocal2 = makePerson(0x4c7c57, 0xebe6db, true);
  fireLocal2.position.set(1.25, 0.0, 0.55);
  fireLocal2.rotation.y = -Math.PI * 0.55;
  fireGroup.add(fireLocal1, fireLocal2);
  group.add(fireGroup);

  // --- 7. TEA PICKERS ON SUMMIT SLOPES ---
  const pickers: THREE.Group[] = [];
  const pickerColors = [0xd44658, 0x4b89b8, 0xdca130, 0x9b4d8e];
  const basketMat = tMat(new THREE.MeshStandardMaterial({ color: 0x8f6638, roughness: 0.95 }));
  for (let i = 0; i < 4; i++) {
    const px = p.x - 16 - i * 4.2;
    const pz = p.z - 12 + (i % 2) * 5.2;
    const py = groundHeightAt(px, pz);
    const picker = makePerson(pickerColors[i], 0x3e5d40, false);
    const basket = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.24, 0.16, 0.44, 8)), basketMat);
    basket.position.set(0, 1.02, -0.28);
    picker.add(basket);
    picker.position.set(px, py, pz);
    picker.rotation.y = i * 1.1;
    group.add(picker);
    pickers.push(picker);
  }

  // --- 8. GRAZING CATTLE ON SUMMIT MEADOW ---
  const cattleHeads: THREE.Group[] = [];
  const cowMat = tMat(new THREE.MeshStandardMaterial({ color: 0xebe6dc, roughness: 0.92 }));
  const cowBrown = tMat(new THREE.MeshStandardMaterial({ color: 0x6b4528, roughness: 0.92 }));
  for (let i = 0; i < 3; i++) {
    const cx = p.x + 17 + i * 3.8;
    const cz = p.z - 18 + (i % 2) * 3.2;
    const cy = groundHeightAt(cx, cz);
    const cow = new THREE.Group();
    const cm = i === 1 ? cowBrown : cowMat;
    const cb = new THREE.Mesh(tGeo(new THREE.BoxGeometry(0.75, 0.68, 1.45)), cm);
    cb.position.y = 0.95;
    cow.add(cb);
    for (const [lx, lz] of [
      [-0.26, 0.52],
      [0.26, 0.52],
      [-0.26, -0.52],
      [0.26, -0.52],
    ]) {
      const leg = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.08, 0.07, 0.66, 6)), cm);
      leg.position.set(lx, 0.33, lz);
      cow.add(leg);
    }
    const hp = new THREE.Group();
    hp.position.set(0, 1.12, 0.72);
    const head = new THREE.Mesh(tGeo(new THREE.BoxGeometry(0.36, 0.34, 0.5)), cm);
    head.position.set(0, -0.1, 0.22);
    hp.add(head);
    cow.add(hp);
    cow.position.set(cx, cy, cz);
    cow.rotation.y = i * 1.6 + 0.4;
    group.add(cow);
    cattleHeads.push(hp);
  }

  // --- 9. MONKEYS ON THE VIEWPOINT SAFETY RAILING ---
  const monkeys: THREE.Group[] = [];
  const mMat = tMat(new THREE.MeshStandardMaterial({ color: 0x705841, roughness: 0.92 }));
  for (let i = 0; i < 3; i++) {
    const mg = new THREE.Group();
    const mb = new THREE.Mesh(tGeo(new THREE.SphereGeometry(0.18, 8, 6)), mMat);
    mb.position.y = 0.18;
    const mh = new THREE.Mesh(tGeo(new THREE.SphereGeometry(0.11, 8, 6)), mMat);
    mh.position.set(0, 0.4, 0.08);
    const tail = new THREE.Mesh(tGeo(new THREE.CylinderGeometry(0.02, 0.02, 0.42, 5)), mMat);
    tail.position.set(0, 0.28, -0.2);
    tail.rotation.x = -0.8;
    mg.add(mb, mh, tail);
    mg.position.set(-7 + i * 6.5, 1.14, 0);
    railGroup.add(mg);
    monkeys.push(mg);
  }

  // --- 10. SMALL SUMMIT CLIFF WATERFALL ---
  const wfMesh = new THREE.Mesh(
    tGeo(new THREE.PlaneGeometry(3.8, 18)),
    tMat(
      new THREE.MeshBasicMaterial({
        color: 0xd9eef2,
        transparent: true,
        opacity: 0.58,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    )
  );
  wfMesh.position.set(layout.waterfall.x, layout.waterfall.y, layout.waterfall.z);
  wfMesh.rotation.y = 0.35;
  group.add(wfMesh);

  // --- 11. DISTANT HILLSIDE TEMPLE WITH GOLDEN KALASHAM ---
  const temple = new THREE.Group();
  temple.position.set(layout.temple.x, layout.temple.y, layout.temple.z);
  const tBase = new THREE.Mesh(tGeo(new THREE.BoxGeometry(7.5, 4.2, 6.2)), whiteClothMat);
  tBase.position.y = 2.1;
  const gop1 = new THREE.Mesh(
    tGeo(new THREE.BoxGeometry(5.2, 2.2, 4.4)),
    tMat(new THREE.MeshStandardMaterial({ color: 0xe6c07b, roughness: 0.78 }))
  );
  gop1.position.y = 5.3;
  const gop2 = new THREE.Mesh(
    tGeo(new THREE.ConeGeometry(2.6, 3.6, 4)),
    tMat(new THREE.MeshStandardMaterial({ color: 0xd47d34, roughness: 0.72 }))
  );
  gop2.rotation.y = Math.PI / 4;
  gop2.position.y = 8.1;
  const kalasham = new THREE.Mesh(tGeo(new THREE.SphereGeometry(0.42, 10, 8)), brassMat);
  kalasham.position.y = 10.1;
  const templeGlow = new THREE.PointLight(0xffb85c, 2.2, 34, 1.4);
  templeGlow.position.set(0, 6.5, 3.8);
  temple.add(tBase, gop1, gop2, kalasham, templeGlow);
  group.add(temple);

  const getInteractionTarget = (x: number, z: number): SummitInteractionTarget => {
    const dShop = Math.hypot(x - layout.teaShop.counterX, z - layout.teaShop.counterZ);
    if (dShop < 4.4) {
      return { kind: 'tea_shop', label: '[X] Buy Chaya & Pazhampori (20c) · [U] Missions', distanceM: dShop };
    }
    const dBench = Math.hypot(x - layout.bench.x, z - layout.bench.z);
    if (dBench < 2.8) {
      return { kind: 'bench', label: '[X] Sit on Bench & Enjoy the View', distanceM: dBench };
    }
    const dFire = Math.hypot(x - layout.campfire.x, z - layout.campfire.z);
    if (dFire < 3.5) {
      return { kind: 'campfire', label: '[X] Warm up by the Campfire', distanceM: dFire };
    }
    return { kind: 'none', label: '', distanceM: 999 };
  };

  const ghatDayColors = [
    new THREE.Color(0x3b5856),
    new THREE.Color(0x4b6572),
    new THREE.Color(0x5c7282),
  ];
  const ghatNightColors = [
    new THREE.Color(0x0f1924),
    new THREE.Color(0x162231),
    new THREE.Color(0x1c2b3d),
  ];
  let lastGhatNight = -1;
  let lastWfBoostSummit = -1;

  const update: SummitScene['update'] = (opts) => {
    mistTimeUniform.value = opts.elapsed;
    mistNightUniform.value = opts.nightFactor;

    const ghatNight = opts.nightFactor * 0.65;
    if (Math.abs(ghatNight - lastGhatNight) > 0.004) {
      lastGhatNight = ghatNight;
      ghatMats[0].color.copy(ghatDayColors[0]).lerp(ghatNightColors[0], ghatNight);
      ghatMats[1].color.copy(ghatDayColors[1]).lerp(ghatNightColors[1], ghatNight);
      ghatMats[2].color.copy(ghatDayColors[2]).lerp(ghatNightColors[2], ghatNight);
    }

    // Cosy tea-shop lantern & temple lamp glow brighter at dusk/night & in rain
    const lanternOn = Math.max(opts.nightFactor, opts.duskFactor * 0.85, opts.rainIntensity * 0.75);
    lanternBulbMat.emissiveIntensity = 0.4 + lanternOn * 3.8;
    lanternLight.intensity = 1.2 + lanternOn * 7.5;
    templeGlow.intensity = 0.8 + lanternOn * 5.2;

    if (Math.abs(opts.waterfallBoost - lastWfBoostSummit) > 0.005) {
      lastWfBoostSummit = opts.waterfallBoost;
      wfMesh.scale.x = 1 + opts.waterfallBoost * 0.5;
    }

    // Skip small hilltop character/steam/fire animations while the player is >240m down the trail
    const nearSummit =
      opts.playerX === undefined ||
      opts.playerZ === undefined ||
      Math.hypot(opts.playerX - p.x, opts.playerZ - p.z) < 240;
    if (!nearSummit) return;

    // Samovar rising steam animation
    for (let i = 0; i < steamPuffs.length; i++) {
      const cyc = (opts.elapsed * 0.65 + i * 0.25) % 1;
      steamPuffs[i].position.y = 1.98 + cyc * 0.72;
      steamPuffs[i].position.x = -1.55 + Math.sin(opts.elapsed * 1.4 + i) * 0.06;
      steamPuffs[i].scale.setScalar(0.65 + cyc * 1.35);
    }

    // Night campfire ignites automatically at dusk & night
    const fireOn = opts.nightFactor > 0.25 || opts.duskFactor > 0.35;
    flameInner.visible = fireOn;
    if (fireOn) {
      const flick = 0.88 + Math.sin(opts.elapsed * 13.0) * 0.14 + Math.cos(opts.elapsed * 7.3) * 0.08;
      flameInner.scale.set(flick, 0.85 + Math.sin(opts.elapsed * 11) * 0.22, flick);
      flameLight.intensity = 4.5 * flick;
    } else {
      flameLight.intensity = 0;
    }

    // Gentle living animations: shopkeeper sway, breathing dog, cattle grazing, monkeys hopping, tea pickers
    shopkeeper.rotation.y = Math.sin(opts.elapsed * 0.8) * 0.18;
    dogBody.scale.y = 0.58 + Math.sin(opts.elapsed * 2.1) * 0.04;
    for (let i = 0; i < cattleHeads.length; i++) {
      cattleHeads[i].rotation.x = 0.35 + Math.sin(opts.elapsed * 1.1 + i * 2.0) * 0.28;
    }
    for (let i = 0; i < monkeys.length; i++) {
      monkeys[i].position.y = 1.14 + Math.max(0, Math.sin(opts.elapsed * 2.4 + i * 1.7)) * 0.18;
    }
    for (let i = 0; i < pickers.length; i++) {
      pickers[i].rotation.x = 0.14 + Math.sin(opts.elapsed * 1.6 + i) * 0.08;
    }
  };

  return {
    group,
    radioWorldPos,
    getInteractionTarget,
    update,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
