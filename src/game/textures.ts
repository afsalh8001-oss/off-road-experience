import * as THREE from 'three';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  anisotropy: number,
  repeatX = 1,
  repeatY = 1,
  wrap = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = Math.max(1, anisotropy);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// Fast seeded PRNG
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Tileable 2D value noise & multi-octave fBm for crisp, organic 1K-2K canvas PBR maps
function hash2(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileNoise(u: number, v: number, period: number, seed: number): number {
  const fx = u * period;
  const fy = v * period;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const n00 = hash2(ix, iy, period, seed);
  const n10 = hash2(ix + 1, iy, period, seed);
  const n01 = hash2(ix, iy + 1, period, seed);
  const n11 = hash2(ix + 1, iy + 1, period, seed);
  return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
}

function tileFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += tileNoise(u, v, p, seed + o * 31) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

// Convert a grayscale height buffer to a tangent-space normal DataTexture
function heightToNormalTexture(
  heights: Float32Array,
  size: number,
  strength: number,
  repeatX = 1,
  repeatY = 1
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heights[y * size + xp] - heights[y * size + xm]) * strength;
      const dy = (heights[yp * size + x] - heights[ym * size + x]) * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;
      const idx = (y * size + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export interface ProceduralTextureLibrary {
  tarAlbedo: THREE.Texture;
  tarNormal: THREE.Texture;
  tarRoughness: THREE.Texture;
  mudAlbedo: THREE.Texture;
  mudNormal: THREE.Texture;
  mudRoughness: THREE.Texture;
  mudHeight: THREE.DataTexture;
  grassAlbedo: THREE.Texture;
  grassNormal: THREE.Texture;
  grassRoughness: THREE.Texture;
  barkAlbedo: THREE.Texture;
  barkNormal: THREE.Texture;
  barkRoughness: THREE.Texture;
  rockAlbedo: THREE.Texture;
  rockNormal: THREE.Texture;
  rockRoughness: THREE.Texture;
  rockHeight: THREE.DataTexture;
  leafClusterAlbedo: THREE.Texture;
  leafClusterAltAlbedo: THREE.Texture;
  leafClusterNormal: THREE.Texture;
  leafClusterRoughness: THREE.Texture;
  grassTuftAlbedo: THREE.CanvasTexture;
  fernAlbedo: THREE.CanvasTexture;
  tyreTrackAlbedo: THREE.CanvasTexture;
  flakeNormal: THREE.DataTexture;
  paintRoughness: THREE.CanvasTexture;
  tyreAlbedo: THREE.Texture;
  tyreBump: THREE.CanvasTexture;
  tyreNormal: THREE.Texture;
  tyreRoughness: THREE.Texture;
  plasticGrainAlbedo: THREE.CanvasTexture;
  plasticGrainNormal: THREE.DataTexture;
  plasticGrainRoughness: THREE.CanvasTexture;
  leatherAlbedo: THREE.Texture;
  leatherNormal: THREE.Texture;
  leatherRoughness: THREE.Texture;
  stitchAlbedo: THREE.CanvasTexture;
  hardTopAlbedo: THREE.CanvasTexture;
  hardTopNormal: THREE.DataTexture;
  hardTopRoughness: THREE.CanvasTexture;
  bananaLeafAlbedo: THREE.CanvasTexture;
  bananaLeafNormal: THREE.DataTexture;
  bananaLeafRoughness: THREE.CanvasTexture;
  teaBushAlbedo: THREE.CanvasTexture;
  teaBushNormal: THREE.DataTexture;
  teaBushRoughness: THREE.CanvasTexture;
  glassDirtAlbedo: THREE.CanvasTexture;
  glassDirtAlpha: THREE.CanvasTexture;
  mudSplashAlbedo: THREE.CanvasTexture;
  mudSplashAlpha: THREE.CanvasTexture;
  softParticle: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  speedoDial: THREE.CanvasTexture;
  tachoDial: THREE.CanvasTexture;
  dispose: () => void;
}

export function createProceduralTextureLibrary(
  maxAnisotropy: number,
  isSoftwareGl = false
): ProceduralTextureLibrary {
  const aniso = Math.min(16, Math.max(1, maxAnisotropy));
  // Generate sharp 2K PBR sets on GPU with mipmaps & anisotropy 16; keep 512px on CPU software WebGL
  const hiSize = isSoftwareGl ? 512 : 2048;
  const medSize = isSoftwareGl ? 256 : 1024;

  // 1. Weathered Mountain Tar Road (1K aggregate asphalt + hairline cracks + matte non-glowing lines)
  const tarSize = hiSize;
  const [tarC, tarCtx] = makeCanvas(tarSize, tarSize);
  const [tarRC, tarRCtx] = makeCanvas(tarSize, tarSize);
  const tarH = new Float32Array(tarSize * tarSize);
  const rngTar = mulberry32(101);
  const tarImg = tarCtx.createImageData(tarSize, tarSize);
  const tarRImg = tarRCtx.createImageData(tarSize, tarSize);

  for (let y = 0; y < tarSize; y++) {
    const v = y / tarSize;
    for (let x = 0; x < tarSize; x++) {
      const i = y * tarSize + x;
      const u = x / tarSize;
      const macro = tileFbm(u, v, 6, 4, 11);
      const grain = tileFbm(u, v, 40, 3, 29);
      const micro = tileNoise(u, v, 128, 61);
      const speck = (rngTar() - 0.5) * 0.24;
      const leftTrack = Math.exp(-Math.pow((u - 0.30) / 0.1, 2));
      const rightTrack = Math.exp(-Math.pow((u - 0.70) / 0.1, 2));
      const wearTrack = leftTrack + rightTrack;
      // Subtle earthy soil dust along road shoulders
      const edgeDust = Math.pow(Math.abs(u - 0.5) * 2, 3.8);

      let r = 46 + (macro - 0.5) * 24 + (grain - 0.5) * 32 + (micro - 0.5) * 18 + speck * 34 - wearTrack * 9 + edgeDust * 40;
      let g = 47 + (macro - 0.5) * 24 + (grain - 0.5) * 32 + (micro - 0.5) * 18 + speck * 34 - wearTrack * 9 + edgeDust * 32;
      let b = 49 + (macro - 0.5) * 22 + (grain - 0.5) * 30 + (micro - 0.5) * 16 + speck * 30 - wearTrack * 8 + edgeDust * 22;

      // Subtle weathered hairline asphalt tar cracks
      const crackNoise = Math.abs(tileFbm(u * 2, v * 2, 8, 3, 73) - 0.5);
      const isCrack = crackNoise < 0.011 && macro > 0.38;
      if (isCrack) {
        r *= 0.55;
        g *= 0.55;
        b *= 0.55;
      }

      // Matte weathered white edge lines (capped ~154 sRGB, chalky roughness so they NEVER glow)
      let isLine = false;
      if ((u > 0.048 && u < 0.072) || (u > 0.928 && u < 0.952)) {
        const chip = Math.max(0, Math.min(1, 0.54 + (grain - 0.45) * 0.95));
        r = r * (1 - chip) + 154 * chip;
        g = g * (1 - chip) + 152 * chip;
        b = b * (1 - chip) + 144 * chip;
        isLine = true;
      }
      // Matte weathered dashed yellow centerline (muted ochre ~162 sRGB, zero glow)
      const dash = (y % Math.round(tarSize * 0.25)) < Math.round(tarSize * 0.115);
      if (dash && u > 0.487 && u < 0.513) {
        const chip = Math.max(0, Math.min(1, 0.56 + (grain - 0.45) * 0.9));
        r = r * (1 - chip) + 162 * chip;
        g = g * (1 - chip) + 134 * chip;
        b = b * (1 - chip) + 68 * chip;
        isLine = true;
      }

      const idx = i * 4;
      tarImg.data[idx] = Math.max(0, Math.min(255, r));
      tarImg.data[idx + 1] = Math.max(0, Math.min(255, g));
      tarImg.data[idx + 2] = Math.max(0, Math.min(255, b));
      tarImg.data[idx + 3] = 255;

      // Tar roughness centered firmly matte around 0.85 (217/255), chalky lines ~0.92 (235/255)
      const roughVal = isLine
        ? 235 + (grain - 0.5) * 16
        : 217 - wearTrack * 10 + (grain - 0.5) * 26 + speck * 22;
      const rough = Math.round(Math.max(194, Math.min(250, roughVal)));
      tarRImg.data[idx] = rough;
      tarRImg.data[idx + 1] = rough;
      tarRImg.data[idx + 2] = rough;
      tarRImg.data[idx + 3] = 255;

      tarH[i] = 0.5 + (grain - 0.5) * 0.34 + (micro - 0.5) * 0.2 + speck * 0.14 + (macro - 0.5) * 0.12 - wearTrack * 0.04 - (isCrack ? 0.26 : 0);
    }
  }
  tarCtx.putImageData(tarImg, 0, 0);
  tarRCtx.putImageData(tarRImg, 0, 0);
  const tarAlbedo = finalizeTexture(tarC, true, aniso, 1, 1);
  const tarRoughness = finalizeTexture(tarRC, false, aniso, 1, 1);
  const tarNormal = heightToNormalTexture(tarH, tarSize, 11.5);

  // 2. Kerala Red Laterite Mud & Off-Road Trail (rich iron-oxide terracotta + pebble clods + wet rut streaks + crisp POM height)
  const mudSize = hiSize;
  const [mudC, mudCtx] = makeCanvas(mudSize, mudSize);
  const [mudRC, mudRCtx] = makeCanvas(mudSize, mudSize);
  const mudH = new Float32Array(mudSize * mudSize);
  const mudHBytes = new Uint8Array(mudSize * mudSize * 4);
  const rngMud = mulberry32(202);
  const mudImg = mudCtx.createImageData(mudSize, mudSize);
  const mudRImg = mudRCtx.createImageData(mudSize, mudSize);

  for (let y = 0; y < mudSize; y++) {
    const v = y / mudSize;
    for (let x = 0; x < mudSize; x++) {
      const i = y * mudSize + x;
      const u = x / mudSize;
      // Match twin wheel tracks & raised centre ridge across ribbon UV
      const rutL = Math.exp(-Math.pow((u - 0.30) / 0.105, 2));
      const rutR = Math.exp(-Math.pow((u - 0.70) / 0.105, 2));
      const rutMask = Math.min(1, rutL + rutR);
      const ridgeMask = Math.exp(-Math.pow((u - 0.50) / 0.11, 2));
      const clods = tileFbm(u, v, 8, 4, 41);
      const pebbles = tileFbm(u, v, 34, 3, 57);
      const strata = tileFbm(u * 2.0, v * 0.75, 6, 3, 89);
      const ironstone = Math.max(0, tileFbm(u, v, 22, 2, 107) - 0.62) * 2.4;
      const grit = (rngMud() - 0.5) * 0.20;
      // Subtle weathered off-road tyre lug imprints pressed into ruts (avoid mechanical stripes when wet)
      const lugWave = Math.sin(v * Math.PI * 2 * 14 + Math.abs(u - 0.5) * 20 + (clods - 0.5) * 2.4);
      const lug = rutMask * Math.max(0, lugWave) * 0.055;

      const h = Math.max(
        0,
        Math.min(
          1,
          0.56 + ridgeMask * 0.12 - rutMask * 0.30 - lug + (clods - 0.5) * 0.42 + (pebbles - 0.5) * 0.24 + ironstone * 0.12 + grit * 0.20
        )
      );
      mudH[i] = h;
      const hb = Math.round(h * 255);
      const idx = i * 4;
      mudHBytes[idx] = hb;
      mudHBytes[idx + 1] = hb;
      mudHBytes[idx + 2] = hb;
      mudHBytes[idx + 3] = 255;

      const edgeGrass = Math.pow(Math.max(0, Math.abs(u - 0.5) - 0.39) / 0.11, 2);
      const darken = rutMask * 0.34 + lug * 0.65;
      // Authentic Western Ghats / Munnar iron-rich red laterite earth palette
      let r = (140 + (clods - 0.5) * 42 + (strata - 0.5) * 20 + (pebbles - 0.5) * 26 + ironstone * 20 + grit * 16) * (1 - darken);
      let g = (74 + (clods - 0.5) * 26 + (strata - 0.5) * 14 + (pebbles - 0.5) * 18 + ironstone * 6 + grit * 12) * (1 - darken);
      let b = (46 + (clods - 0.5) * 18 + (strata - 0.5) * 10 + (pebbles - 0.5) * 14 - ironstone * 4 + grit * 9) * (1 - darken);
      // Darker compacted wet clay & subtle red-olive moss right at edge verges
      r = r * (1 - edgeGrass) + 64 * edgeGrass;
      g = g * (1 - edgeGrass) + 74 * edgeGrass;
      b = b * (1 - edgeGrass) + 40 * edgeGrass;

      mudImg.data[idx] = Math.max(0, Math.min(255, r));
      mudImg.data[idx + 1] = Math.max(0, Math.min(255, g));
      mudImg.data[idx + 2] = Math.max(0, Math.min(255, b));
      mudImg.data[idx + 3] = 255;

      // Dry dusty laterite ~0.92 (234), damp compacted ruts ~0.76 (194) — shader drives live wetness sheen!
      const rough = Math.round(Math.max(186, Math.min(248, 234 - rutMask * 32 + ridgeMask * 8 + (pebbles - 0.5) * 16)));
      mudRImg.data[idx] = rough;
      mudRImg.data[idx + 1] = rough;
      mudRImg.data[idx + 2] = rough;
      mudRImg.data[idx + 3] = 255;
    }
  }
  mudCtx.putImageData(mudImg, 0, 0);
  mudRCtx.putImageData(mudRImg, 0, 0);
  const mudAlbedo = finalizeTexture(mudC, true, aniso, 1, 1);
  const mudRoughness = finalizeTexture(mudRC, false, aniso, 1, 1);
  const mudNormal = heightToNormalTexture(mudH, mudSize, 7.5);
  const mudHeight = new THREE.DataTexture(mudHBytes, mudSize, mudSize, THREE.RGBAFormat);
  mudHeight.colorSpace = THREE.NoColorSpace;
  mudHeight.wrapS = THREE.RepeatWrapping;
  mudHeight.wrapT = THREE.RepeatWrapping;
  mudHeight.magFilter = THREE.LinearFilter;
  mudHeight.minFilter = THREE.LinearMipmapLinearFilter;
  mudHeight.generateMipmaps = true;
  mudHeight.needsUpdate = true;

  // 3. Natural Munnar Grass & Soil Ground (1K fBm + crisp blades)
  const gSize = hiSize;
  const [gC, gCtx] = makeCanvas(gSize, gSize);
  const [gRC, gRCtx] = makeCanvas(gSize, gSize);
  const gH = new Float32Array(gSize * gSize);
  const rngG = mulberry32(303);
  const gImg = gCtx.createImageData(gSize, gSize);
  const gRImg = gRCtx.createImageData(gSize, gSize);

  for (let y = 0; y < gSize; y++) {
    const v = y / gSize;
    for (let x = 0; x < gSize; x++) {
      const i = y * gSize + x;
      const u = x / gSize;
      const patch = tileFbm(u, v, 6, 4, 83);
      const tuft = tileFbm(u, v, 28, 3, 97);
      const soilMask = Math.max(0, Math.min(1, (0.38 - patch) * 3.0));
      const grit = (rngG() - 0.5) * 0.14;

      let r = 68 + (patch - 0.5) * 32 + (tuft - 0.5) * 26 + grit * 20;
      let g = 90 + (patch - 0.5) * 38 + (tuft - 0.5) * 30 + grit * 22;
      let b = 46 + (patch - 0.5) * 20 + (tuft - 0.5) * 16 + grit * 14;
      r = r * (1 - soilMask) + (82 + (tuft - 0.5) * 22) * soilMask;
      g = g * (1 - soilMask) + (68 + (tuft - 0.5) * 18) * soilMask;
      b = b * (1 - soilMask) + (48 + (tuft - 0.5) * 14) * soilMask;

      const idx = i * 4;
      gImg.data[idx] = Math.max(0, Math.min(255, r));
      gImg.data[idx + 1] = Math.max(0, Math.min(255, g));
      gImg.data[idx + 2] = Math.max(0, Math.min(255, b));
      gImg.data[idx + 3] = 255;

      const rough = Math.round(Math.max(206, Math.min(248, 224 + (tuft - 0.5) * 22)));
      gRImg.data[idx] = rough;
      gRImg.data[idx + 1] = rough;
      gRImg.data[idx + 2] = rough;
      gRImg.data[idx + 3] = 255;

      gH[i] = 0.5 + (tuft - 0.5) * 0.45 + (patch - 0.5) * 0.28 + grit * 0.24;
    }
  }
  gCtx.putImageData(gImg, 0, 0);
  const bladeCount = Math.round(8200 * ((gSize / 512) * (gSize / 512) * 0.65));
  for (let i = 0; i < bladeCount; i++) {
    const gx = rngG() * gSize;
    const gy = rngG() * gSize;
    const len = (3 + rngG() * 7) * (gSize / 512);
    const ang = -Math.PI / 2 + (rngG() - 0.5) * 1.1;
    const v = rngG();
    gCtx.strokeStyle =
      v > 0.72
        ? 'rgba(122, 140, 72, 0.42)'
        : v > 0.35
        ? 'rgba(54, 76, 34, 0.44)'
        : 'rgba(38, 52, 24, 0.38)';
    gCtx.lineWidth = gSize >= 1024 ? 1.4 : 1;
    gCtx.beginPath();
    gCtx.moveTo(gx, gy);
    gCtx.lineTo(gx + Math.cos(ang) * len, gy + Math.sin(ang) * len);
    gCtx.stroke();
  }
  gRCtx.putImageData(gRImg, 0, 0);
  const grassAlbedo = finalizeTexture(gC, true, aniso, 4, 4);
  const grassRoughness = finalizeTexture(gRC, false, aniso, 4, 4);
  const grassNormal = heightToNormalTexture(gH, gSize, 9.0, 4, 4);

  // 4. Furrowed Tree Bark (albedo + normal + roughness ~0.92)
  const bSize = medSize;
  const [bkC, bkCtx] = makeCanvas(bSize, bSize);
  const [bkRC, bkRCtx] = makeCanvas(bSize, bSize);
  const bkH = new Float32Array(bSize * bSize);
  const bkImg = bkCtx.createImageData(bSize, bSize);
  const bkRImg = bkRCtx.createImageData(bSize, bSize);
  const rngBk = mulberry32(411);

  for (let y = 0; y < bSize; y++) {
    const v = y / bSize;
    for (let x = 0; x < bSize; x++) {
      const i = y * bSize + x;
      const u = x / bSize;
      const ridge = tileFbm(u * 3.0, v * 0.5, 6, 4, 121);
      const fiber = tileFbm(u * 8.0, v * 1.5, 8, 3, 137);
      const moss = Math.max(0, tileFbm(u, v, 5, 3, 151) - 0.62) * 2.2;
      const speck = (rngBk() - 0.5) * 0.14;
      const h = Math.max(0, Math.min(1, ridge * 0.65 + fiber * 0.28 + speck * 0.15));
      bkH[i] = h;

      let r = 96 + h * 46 + speck * 18;
      let g = 80 + h * 36 + speck * 16;
      let b = 64 + h * 26 + speck * 12;
      r = r * (1 - moss * 0.45) + 72 * (moss * 0.45);
      g = g * (1 - moss * 0.45) + 94 * (moss * 0.45);
      b = b * (1 - moss * 0.45) + 52 * (moss * 0.45);

      const idx = i * 4;
      bkImg.data[idx] = Math.max(0, Math.min(255, r));
      bkImg.data[idx + 1] = Math.max(0, Math.min(255, g));
      bkImg.data[idx + 2] = Math.max(0, Math.min(255, b));
      bkImg.data[idx + 3] = 255;

      const rough = Math.round(Math.max(220, Math.min(252, 236 - h * 14)));
      bkRImg.data[idx] = rough;
      bkRImg.data[idx + 1] = rough;
      bkRImg.data[idx + 2] = rough;
      bkRImg.data[idx + 3] = 255;
    }
  }
  bkCtx.putImageData(bkImg, 0, 0);
  bkRCtx.putImageData(bkRImg, 0, 0);
  const barkAlbedo = finalizeTexture(bkC, true, aniso, 2, 2);
  const barkRoughness = finalizeTexture(bkRC, false, aniso, 2, 2);
  const barkNormal = heightToNormalTexture(bkH, bSize, 13.0, 2, 2);

  // 4b. Weathered Kerala Granite & Mossy Rock Face PBR set (matte ~0.92 + heightmap for POM)
  const rkSize = medSize;
  const [rkC, rkCtx] = makeCanvas(rkSize, rkSize);
  const [rkRC, rkRCtx] = makeCanvas(rkSize, rkSize);
  const rkH = new Float32Array(rkSize * rkSize);
  const rkHBytes = new Uint8Array(rkSize * rkSize * 4);
  const rkImg = rkCtx.createImageData(rkSize, rkSize);
  const rkRImg = rkRCtx.createImageData(rkSize, rkSize);
  const rngRk = mulberry32(439);
  for (let y = 0; y < rkSize; y++) {
    const v = y / rkSize;
    for (let x = 0; x < rkSize; x++) {
      const i = y * rkSize + x;
      const u = x / rkSize;
      const strata = tileFbm(u * 1.1, v * 1.8, 6, 4, 211);
      const crack = Math.abs(tileFbm(u * 2, v * 2, 7, 3, 251) - 0.5);
      const isCrack = crack < 0.025 ? (1 - crack / 0.025) * 0.42 : 0;
      const crystal = tileFbm(u, v, 28, 3, 227);
      const moss = Math.max(0, tileFbm(u, v, 5, 3, 241) - 0.52) * 2.25;
      const lateriteStain = Math.max(0, tileFbm(u, v, 4, 2, 263) - 0.62) * 1.6;
      const speck = (rngRk() - 0.5) * 0.22;
      const h = Math.max(0, Math.min(1, strata * 0.58 + crystal * 0.34 - isCrack + speck * 0.16));
      rkH[i] = h;
      const hb = Math.round(h * 255);

      // Dark Western Ghats charnockite granite with mossy crevices & faint red laterite wash
      let r = (88 + (strata - 0.5) * 38 + (crystal - 0.5) * 28 + speck * 20) * (1 - isCrack * 0.55);
      let g = (90 + (strata - 0.5) * 34 + (crystal - 0.5) * 26 + speck * 20) * (1 - isCrack * 0.55);
      let b = (86 + (strata - 0.5) * 30 + (crystal - 0.5) * 24 + speck * 18) * (1 - isCrack * 0.55);
      r = r * (1 - moss * 0.52) + 58 * (moss * 0.52);
      g = g * (1 - moss * 0.52) + 86 * (moss * 0.52);
      b = b * (1 - moss * 0.52) + 40 * (moss * 0.52);
      r = r * (1 - lateriteStain * 0.32) + 128 * (lateriteStain * 0.32);
      g = g * (1 - lateriteStain * 0.32) + 68 * (lateriteStain * 0.32);
      b = b * (1 - lateriteStain * 0.32) + 42 * (lateriteStain * 0.32);

      const idx = i * 4;
      rkHBytes[idx] = hb;
      rkHBytes[idx + 1] = hb;
      rkHBytes[idx + 2] = hb;
      rkHBytes[idx + 3] = 255;

      rkImg.data[idx] = Math.max(0, Math.min(255, r));
      rkImg.data[idx + 1] = Math.max(0, Math.min(255, g));
      rkImg.data[idx + 2] = Math.max(0, Math.min(255, b));
      rkImg.data[idx + 3] = 255;

      const rough = Math.round(Math.max(210, Math.min(252, 238 - crystal * 12 + moss * 8)));
      rkRImg.data[idx] = rough;
      rkRImg.data[idx + 1] = rough;
      rkRImg.data[idx + 2] = rough;
      rkRImg.data[idx + 3] = 255;
    }
  }
  rkCtx.putImageData(rkImg, 0, 0);
  rkRCtx.putImageData(rkRImg, 0, 0);
  const rockAlbedo = finalizeTexture(rkC, true, aniso, 2, 2);
  const rockRoughness = finalizeTexture(rkRC, false, aniso, 2, 2);
  const rockNormal = heightToNormalTexture(rkH, rkSize, 13.5, 2, 2);
  const rockHeight = new THREE.DataTexture(rkHBytes, rkSize, rkSize, THREE.RGBAFormat);
  rockHeight.colorSpace = THREE.NoColorSpace;
  rockHeight.wrapS = THREE.RepeatWrapping;
  rockHeight.wrapT = THREE.RepeatWrapping;
  rockHeight.magFilter = THREE.LinearFilter;
  rockHeight.minFilter = THREE.LinearMipmapLinearFilter;
  rockHeight.generateMipmaps = true;
  rockHeight.needsUpdate = true;

  // 5. Alpha-Cut Leaf Card Clusters (TWO distinct rich foliage card sets for varied crowns!)
  const buildLeafCardCanvas = (seed: number, palette: string[], leafCount: number, size: number) => {
    const [lcC, lcCtx] = makeCanvas(size, size);
    const [lcRC, lcRCtx] = makeCanvas(size, size);
    const rngLc = mulberry32(seed);
    const s = size / 512;
    lcCtx.clearRect(0, 0, size, size);
    lcRCtx.fillStyle = 'rgb(180,180,180)'; // ~0.70 matte leaf roughness
    lcRCtx.fillRect(0, 0, size, size);

    lcCtx.strokeStyle = '#3d3023';
    lcCtx.lineWidth = 6 * s;
    lcCtx.lineCap = 'round';
    const twigs: Array<[number, number, number, number]> = [
      [256, 468, 256, 170],
      [256, 360, 124, 228],
      [256, 345, 388, 220],
      [256, 265, 160, 120],
      [256, 255, 352, 118],
    ];
    for (const [x0, y0, x1, y1] of twigs) {
      lcCtx.beginPath();
      lcCtx.moveTo(x0 * s, y0 * s);
      lcCtx.lineTo(x1 * s, y1 * s);
      lcCtx.stroke();
    }

    for (let i = 0; i < leafCount; i++) {
      const t = rngLc();
      const ang = t * Math.PI * 2;
      const rad = Math.pow(rngLc(), 0.6) * 192 * s;
      const lx = 256 * s + Math.cos(ang) * rad;
      const ly = 256 * s + Math.sin(ang) * rad * 0.92;
      const lw = (36 + rngLc() * 34) * s;
      const lh = (16 + rngLc() * 14) * s;
      const rot = ang + (rngLc() - 0.5) * 1.1;
      const col = palette[Math.floor(rngLc() * palette.length)];

      lcCtx.save();
      lcCtx.translate(lx, ly);
      lcCtx.rotate(rot);
      lcCtx.fillStyle = col;
      lcCtx.beginPath();
      lcCtx.moveTo(-lw * 0.5, 0);
      lcCtx.quadraticCurveTo(0, -lh, lw * 0.55, 0);
      lcCtx.quadraticCurveTo(0, lh, -lw * 0.5, 0);
      lcCtx.closePath();
      lcCtx.fill();
      lcCtx.strokeStyle = 'rgba(136, 158, 86, 0.36)';
      lcCtx.lineWidth = 1.5 * s;
      lcCtx.beginPath();
      lcCtx.moveTo(-lw * 0.45, 0);
      lcCtx.lineTo(lw * 0.46, 0);
      lcCtx.stroke();
      lcCtx.restore();

      lcRCtx.save();
      lcRCtx.translate(lx, ly);
      lcRCtx.rotate(rot);
      const rv = Math.round(168 + rngLc() * 28); // 0.66 - 0.77 (~0.70 target)
      lcRCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
      lcRCtx.beginPath();
      lcRCtx.ellipse(0, 0, lw * 0.48, lh * 0.55, 0, 0, Math.PI * 2);
      lcRCtx.fill();
      lcRCtx.restore();
    }
    return { lcC, lcCtx, lcRC };
  };

  const lcSize = isSoftwareGl ? 512 : 1024;
  const lcMain = buildLeafCardCanvas(
    557,
    ['#43652e', '#507536', '#5c823d', '#688940', '#395726', '#718a3f'],
    86,
    lcSize
  );
  const lcAlt = buildLeafCardCanvas(
    619,
    ['#4e662b', '#627632', '#758237', '#3c5425', '#827f3b', '#566b2e'],
    82,
    lcSize
  );
  const lcImg = lcMain.lcCtx.getImageData(0, 0, lcSize, lcSize);
  const lcH = new Float32Array(lcSize * lcSize);
  for (let i = 0; i < lcSize * lcSize; i++) {
    lcH[i] = lcImg.data[i * 4 + 3] > 20 ? lcImg.data[i * 4 + 1] / 255 : 0;
  }
  const leafClusterAlbedo = finalizeTexture(lcMain.lcC, true, aniso, 1, 1, false);
  const leafClusterAltAlbedo = finalizeTexture(lcAlt.lcC, true, aniso, 1, 1, false);
  const leafClusterRoughness = finalizeTexture(lcMain.lcRC, false, aniso, 1, 1, false);
  const leafClusterNormal = heightToNormalTexture(lcH, lcSize, 4.0);
  leafClusterNormal.wrapS = THREE.ClampToEdgeWrapping;
  leafClusterNormal.wrapT = THREE.ClampToEdgeWrapping;

  // 6. Alpha-Cut Roadside Grass Tuft Card
  const gtSize = 256;
  const [gtC, gtCtx] = makeCanvas(gtSize, gtSize);
  const rngGt = mulberry32(613);
  gtCtx.clearRect(0, 0, gtSize, gtSize);
  const bladeCols = ['#5d7738', '#6e8842', '#4d642e', '#838c4c', '#948a54', '#566e32'];
  for (let i = 0; i < 48; i++) {
    const bx = 28 + rngGt() * 200;
    const h = 92 + rngGt() * 155;
    const sway = (rngGt() - 0.5) * 76;
    const w = 5.5 + rngGt() * 7;
    gtCtx.fillStyle = bladeCols[Math.floor(rngGt() * bladeCols.length)];
    gtCtx.beginPath();
    gtCtx.moveTo(bx - w * 0.5, 254);
    gtCtx.quadraticCurveTo(bx + sway * 0.45 - w * 0.25, 254 - h * 0.55, bx + sway, 254 - h);
    gtCtx.quadraticCurveTo(bx + sway * 0.45 + w * 0.25, 254 - h * 0.55, bx + w * 0.5, 254);
    gtCtx.closePath();
    gtCtx.fill();
  }
  const grassTuftAlbedo = finalizeTexture(gtC, true, aniso, 1, 1, false);

  // 6b. Alpha-Cut Feathery Tropical Fern Frond Card (for Kerala cuttings, boulders & stream banks)
  const fnSize = 256;
  const [fnC, fnCtx] = makeCanvas(fnSize, fnSize);
  fnCtx.clearRect(0, 0, fnSize, fnSize);
  fnCtx.strokeStyle = '#3a5724';
  fnCtx.lineWidth = 4;
  fnCtx.beginPath();
  fnCtx.moveTo(128, 252);
  fnCtx.quadraticCurveTo(124, 130, 128, 14);
  fnCtx.stroke();
  for (let i = 0; i < 16; i++) {
    const t = i / 15;
    const py = 236 - t * 212;
    const pinnaLen = (1 - Math.abs(t - 0.34) * 1.25) * 94 + 14;
    const pinnaW = 10 * (1 - t * 0.45);
    const tone = i % 2 === 0 ? '#4d762f' : '#3d6326';
    for (const side of [-1, 1]) {
      fnCtx.fillStyle = tone;
      fnCtx.beginPath();
      fnCtx.moveTo(128, py + 2);
      fnCtx.quadraticCurveTo(128 + side * pinnaLen * 0.55, py - pinnaW * 1.1, 128 + side * pinnaLen, py - 8 - t * 6);
      fnCtx.quadraticCurveTo(128 + side * pinnaLen * 0.55, py + pinnaW * 0.65, 128, py - 3);
      fnCtx.closePath();
      fnCtx.fill();
    }
  }
  const fernAlbedo = finalizeTexture(fnC, true, aniso, 1, 1, false);

  // 6c. Persistent Mud Tyre Track Decal (dark recessed chevron tread imprint)
  const [ttC, ttCtx] = makeCanvas(128, 128);
  ttCtx.clearRect(0, 0, 128, 128);
  // Soft recessed track bed
  const ttGrad = ttCtx.createLinearGradient(0, 0, 128, 0);
  ttGrad.addColorStop(0, 'rgba(38, 18, 10, 0)');
  ttGrad.addColorStop(0.22, 'rgba(38, 18, 10, 0.58)');
  ttGrad.addColorStop(0.5, 'rgba(26, 12, 7, 0.68)');
  ttGrad.addColorStop(0.78, 'rgba(38, 18, 10, 0.58)');
  ttGrad.addColorStop(1, 'rgba(38, 18, 10, 0)');
  ttCtx.fillStyle = ttGrad;
  ttCtx.fillRect(0, 0, 128, 128);
  // Crisp off-road MT chevron lug stamps
  ttCtx.fillStyle = 'rgba(18, 8, 4, 0.72)';
  for (let y = 6; y < 126; y += 22) {
    ttCtx.beginPath();
    ttCtx.moveTo(16, y);
    ttCtx.lineTo(58, y + 9);
    ttCtx.lineTo(58, y + 17);
    ttCtx.lineTo(16, y + 8);
    ttCtx.closePath();
    ttCtx.fill();
    ttCtx.beginPath();
    ttCtx.moveTo(112, y + 6);
    ttCtx.lineTo(70, y + 15);
    ttCtx.lineTo(70, y + 23);
    ttCtx.lineTo(112, y + 14);
    ttCtx.closePath();
    ttCtx.fill();
  }
  const tyreTrackAlbedo = finalizeTexture(ttC, true, aniso, 1, 1, false);

  // 7. Metallic Clearcoat Micro-flake Normal Map (for glossy car paint ONLY)
  const fSize = 128;
  const fData = new Uint8Array(fSize * fSize * 4);
  const rngF = mulberry32(404);
  for (let i = 0; i < fSize * fSize; i++) {
    const nx = (rngF() - 0.5) * 0.22;
    const ny = (rngF() - 0.5) * 0.22;
    const nz = Math.sqrt(Math.max(0.01, 1 - nx * nx - ny * ny));
    const idx = i * 4;
    fData[idx] = Math.round((nx * 0.5 + 0.5) * 255);
    fData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
    fData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
    fData[idx + 3] = 255;
  }
  const flakeNormal = new THREE.DataTexture(fData, fSize, fSize, THREE.RGBAFormat);
  flakeNormal.colorSpace = THREE.NoColorSpace;
  flakeNormal.wrapS = THREE.RepeatWrapping;
  flakeNormal.wrapT = THREE.RepeatWrapping;
  flakeNormal.magFilter = THREE.LinearFilter;
  flakeNormal.minFilter = THREE.LinearMipmapLinearFilter;
  flakeNormal.generateMipmaps = true;
  flakeNormal.repeat.set(16, 16);
  flakeNormal.needsUpdate = true;

  const [prC, prCtx] = makeCanvas(128, 128);
  const prImg = prCtx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const n = tileFbm(x / 128, y / 128, 8, 3, 419);
      const rv = Math.round(50 + n * 24); // ~0.20 - 0.29
      const idx = (y * 128 + x) * 4;
      prImg.data[idx] = rv;
      prImg.data[idx + 1] = rv;
      prImg.data[idx + 2] = rv;
      prImg.data[idx + 3] = 255;
    }
  }
  prCtx.putImageData(prImg, 0, 0);
  const paintRoughness = finalizeTexture(prC, false, aniso, 4, 4);

  // 8. Mud-Terrain Tyre Tread PBR Set (deep aggressive blocks + diagonal sipes + mud-dusted grooves, matte 0.90)
  const tySize = medSize;
  const ts = tySize / 256;
  const [tyC, tyCtx] = makeCanvas(tySize, tySize);
  const [tyBC, tyBCtx] = makeCanvas(tySize, tySize);
  const [tyRC, tyRCtx] = makeCanvas(tySize, tySize);
  const rngTy = mulberry32(707);
  tyCtx.fillStyle = '#2d2824';
  tyCtx.fillRect(0, 0, tySize, tySize);
  tyBCtx.fillStyle = '#222222';
  tyBCtx.fillRect(0, 0, tySize, tySize);
  tyRCtx.fillStyle = 'rgb(232,232,232)';
  tyRCtx.fillRect(0, 0, tySize, tySize);

  const pitch = 24 * ts;
  for (let row = 0; row * pitch < tySize + pitch; row++) {
    const y = row * pitch;
    // Slight terracotta mud dust inside channels
    tyCtx.fillStyle = '#5c4835';
    tyCtx.fillRect(0, y + 14 * ts, tySize, 9 * ts);
    for (const [bx, bw, off, skew] of [
      [4, 54, 0, 5],
      [68, 52, 8, -4],
      [136, 52, 8, 4],
      [198, 54, 0, -5],
    ]) {
      const yy = (y + off * ts) % tySize;
      // Draw sculpted angled tread lug
      const drawLug = (ctx: CanvasRenderingContext2D, yShift: number) => {
        ctx.beginPath();
        ctx.moveTo(bx * ts, yy + yShift);
        ctx.lineTo((bx + bw) * ts, yy + yShift + skew * ts);
        ctx.lineTo((bx + bw - 3) * ts, yy + yShift + (13 + skew) * ts);
        ctx.lineTo((bx + 3) * ts, yy + yShift + 13 * ts);
        ctx.closePath();
        ctx.fill();
      };
      tyCtx.fillStyle = '#222224';
      drawLug(tyCtx, 0);
      drawLug(tyCtx, -tySize);
      tyBCtx.fillStyle = '#ededed';
      drawLug(tyBCtx, 0);
      drawLug(tyBCtx, -tySize);
      // Fine traction sipe slit across every lug block
      tyCtx.strokeStyle = '#141415';
      tyCtx.lineWidth = Math.max(1, 1.5 * ts);
      tyCtx.beginPath();
      tyCtx.moveTo((bx + 10) * ts, yy + 6 * ts);
      tyCtx.lineTo((bx + bw - 10) * ts, yy + (6 + skew) * ts);
      tyCtx.stroke();
    }
  }
  for (let i = 0; i < Math.round(2400 * ts); i++) {
    const px = rngTy() * tySize;
    const py = rngTy() * tySize;
    tyCtx.fillStyle = rngTy() > 0.5 ? 'rgba(84,68,52,0.28)' : 'rgba(14,14,14,0.26)';
    tyCtx.fillRect(px, py, 2 * ts, 2 * ts);
    const rv = Math.round(220 + rngTy() * 24);
    tyRCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    tyRCtx.fillRect(px, py, 3 * ts, 3 * ts);
  }
  const tyBData = tyBCtx.getImageData(0, 0, tySize, tySize).data;
  const tyH = new Float32Array(tySize * tySize);
  for (let i = 0; i < tySize * tySize; i++) tyH[i] = tyBData[i * 4] / 255;
  const tyreAlbedo = finalizeTexture(tyC, true, aniso, 1, 3);
  const tyreBump = finalizeTexture(tyBC, false, aniso, 1, 3);
  const tyreNormal = heightToNormalTexture(tyH, tySize, 10.5, 1, 3);
  const tyreRoughness = finalizeTexture(tyRC, false, aniso, 1, 3);

  // 8b. Pebbled Matte Plastic / Interior Grain (albedo, normal, roughness ~0.84 for cladding, dash)
  const pgSize = medSize;
  const [pgC, pgCtx] = makeCanvas(pgSize, pgSize);
  const [pgRC, pgRCtx] = makeCanvas(pgSize, pgSize);
  const pgH = new Float32Array(pgSize * pgSize);
  const pgImg = pgCtx.createImageData(pgSize, pgSize);
  const pgRImg = pgRCtx.createImageData(pgSize, pgSize);
  for (let y = 0; y < pgSize; y++) {
    const v = y / pgSize;
    for (let x = 0; x < pgSize; x++) {
      const i = y * pgSize + x;
      const u = x / pgSize;
      const pebble = tileFbm(u, v, 34, 3, 811);
      const macro = tileFbm(u, v, 8, 2, 827);
      pgH[i] = pebble * 0.8 + macro * 0.2;
      const lum = Math.round(215 + (pebble - 0.5) * 40 + (macro - 0.5) * 18);
      const idx = i * 4;
      pgImg.data[idx] = Math.max(0, Math.min(255, lum));
      pgImg.data[idx + 1] = Math.max(0, Math.min(255, lum));
      pgImg.data[idx + 2] = Math.max(0, Math.min(255, lum));
      pgImg.data[idx + 3] = 255;
      const rv = Math.round(Math.max(198, Math.min(242, 214 + (pebble - 0.5) * 26)));
      pgRImg.data[idx] = rv;
      pgRImg.data[idx + 1] = rv;
      pgRImg.data[idx + 2] = rv;
      pgRImg.data[idx + 3] = 255;
    }
  }
  pgCtx.putImageData(pgImg, 0, 0);
  pgRCtx.putImageData(pgRImg, 0, 0);
  const plasticGrainAlbedo = finalizeTexture(pgC, true, aniso, 3, 3);
  const plasticGrainRoughness = finalizeTexture(pgRC, false, aniso, 3, 3);
  const plasticGrainNormal = heightToNormalTexture(pgH, pgSize, 6.2, 3, 3);

  // 8c. Organic Fine-Grained Leather PBR Set (seats, wheel rim, gear boot, door armrests ~0.72-0.82 satin-matte)
  const ltSize = medSize;
  const [ltC, ltCtx] = makeCanvas(ltSize, ltSize);
  const [ltRC, ltRCtx] = makeCanvas(ltSize, ltSize);
  const ltH = new Float32Array(ltSize * ltSize);
  const ltImg = ltCtx.createImageData(ltSize, ltSize);
  const ltRImg = ltRCtx.createImageData(ltSize, ltSize);
  for (let y = 0; y < ltSize; y++) {
    const v = y / ltSize;
    for (let x = 0; x < ltSize; x++) {
      const i = y * ltSize + x;
      const u = x / ltSize;
      // Distinct Voronoi-like fine leather cellular pebble + soft directional hide creases
      const cell = tileFbm(u * 1.4, v * 1.4, 42, 3, 853);
      const ridge = 1.0 - Math.abs(cell - 0.5) * 2.0;
      const crease = tileFbm(u * 0.6, v * 2.2, 10, 2, 877);
      const h = Math.max(0, Math.min(1, ridge * 0.72 + crease * 0.28));
      ltH[i] = h;
      const lum = Math.round(188 + (h - 0.5) * 58 + (crease - 0.5) * 20);
      const idx = i * 4;
      ltImg.data[idx] = Math.max(0, Math.min(255, lum));
      ltImg.data[idx + 1] = Math.max(0, Math.min(255, lum - 2));
      ltImg.data[idx + 2] = Math.max(0, Math.min(255, lum - 4));
      ltImg.data[idx + 3] = 255;
      // Satin-matte worn automotive leather: high ridges slightly smoother (0.68), valleys matte (0.86)
      const rv = Math.round(Math.max(174, Math.min(224, 206 - ridge * 26)));
      ltRImg.data[idx] = rv;
      ltRImg.data[idx + 1] = rv;
      ltRImg.data[idx + 2] = rv;
      ltRImg.data[idx + 3] = 255;
    }
  }
  ltCtx.putImageData(ltImg, 0, 0);
  ltRCtx.putImageData(ltRImg, 0, 0);
  const leatherAlbedo = finalizeTexture(ltC, true, aniso, 4, 4);
  const leatherRoughness = finalizeTexture(ltRC, false, aniso, 4, 4);
  const leatherNormal = heightToNormalTexture(ltH, ltSize, 7.5, 4, 4);

  // 8d. Crisp Dashed Contrast Orange Leather Stitching Strip Texture
  const [stC, stCtx] = makeCanvas(256, 32);
  stCtx.fillStyle = '#1b1d1d';
  stCtx.fillRect(0, 0, 256, 32);
  stCtx.fillStyle = '#d46c2b';
  for (let x = 4; x < 256; x += 24) {
    stCtx.beginPath();
    stCtx.roundRect(x, 10, 14, 12, 4);
    stCtx.fill();
  }
  const stitchAlbedo = finalizeTexture(stC, true, aniso, 6, 1, true);

  // 8e. Sand Composite Hard Top Texture (matte textured fibreglass shell ~0.82)
  const [htC, htCtx] = makeCanvas(256, 256);
  const [htRC, htRCtx] = makeCanvas(256, 256);
  const htH = new Float32Array(256 * 256);
  const htImg = htCtx.createImageData(256, 256);
  const htRImg = htRCtx.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    const v = y / 256;
    for (let x = 0; x < 256; x++) {
      const i = y * 256 + x;
      const u = x / 256;
      const grain = tileFbm(u, v, 24, 3, 907);
      const streak = tileFbm(u, v, 6, 3, 919);
      htH[i] = grain * 0.65 + streak * 0.35;
      const lum = Math.round(230 + (grain - 0.5) * 24 + (streak - 0.5) * 18);
      const idx = i * 4;
      htImg.data[idx] = Math.max(0, Math.min(255, lum));
      htImg.data[idx + 1] = Math.max(0, Math.min(255, lum - 2));
      htImg.data[idx + 2] = Math.max(0, Math.min(255, lum - 6));
      htImg.data[idx + 3] = 255;
      const rv = Math.round(Math.max(190, Math.min(234, 210 + (grain - 0.5) * 24)));
      htRImg.data[idx] = rv;
      htRImg.data[idx + 1] = rv;
      htRImg.data[idx + 2] = rv;
      htRImg.data[idx + 3] = 255;
    }
  }
  htCtx.putImageData(htImg, 0, 0);
  htRCtx.putImageData(htRImg, 0, 0);
  const hardTopAlbedo = finalizeTexture(htC, true, aniso, 2, 2);
  const hardTopRoughness = finalizeTexture(htRC, false, aniso, 2, 2);
  const hardTopNormal = heightToNormalTexture(htH, 256, 4.2, 2, 2);

  // 8f. Subtle Glass Dirt / Dust Overlay with Twin Wiper-Arc Cleared Zones
  const gdSize = 512;
  const [gdC, gdCtx] = makeCanvas(gdSize, gdSize);
  const [gdAC, gdACtx] = makeCanvas(gdSize, gdSize);
  const rngGd = mulberry32(947);
  gdCtx.fillStyle = '#9c8a72';
  gdCtx.fillRect(0, 0, gdSize, gdSize);
  gdACtx.fillStyle = '#202020';
  gdACtx.fillRect(0, 0, gdSize, gdSize);
  // Dust gradient denser around perimeter & lower edge
  const edgeGrad = gdACtx.createRadialGradient(gdSize * 0.5, gdSize * 0.52, gdSize * 0.14, gdSize * 0.5, gdSize * 0.5, gdSize * 0.62);
  edgeGrad.addColorStop(0, 'rgba(30,30,30,0)');
  edgeGrad.addColorStop(0.62, 'rgba(110,110,110,0.48)');
  edgeGrad.addColorStop(1, 'rgba(215,215,215,0.88)');
  gdACtx.fillStyle = edgeGrad;
  gdACtx.fillRect(0, 0, gdSize, gdSize);
  // Subtle mineral dust specks & rain streaks
  for (let i = 0; i < 650; i++) {
    const px = rngGd() * gdSize;
    const py = rngGd() * gdSize;
    const rad = 1 + rngGd() * 4;
    const a = 0.08 + rngGd() * 0.24;
    gdACtx.fillStyle = `rgba(210,210,210,${a})`;
    gdACtx.beginPath();
    gdACtx.arc(px, py, rad, 0, Math.PI * 2);
    gdACtx.fill();
  }
  // Punch clean twin wiper arcs so the view straight ahead stays crisp & clear!
  gdACtx.globalCompositeOperation = 'destination-out';
  for (const cx of [gdSize * 0.34, gdSize * 0.72]) {
    const wy = gdSize * 0.96;
    const gWipe = gdACtx.createRadialGradient(cx, wy, gdSize * 0.05, cx, wy, gdSize * 0.62);
    gWipe.addColorStop(0, 'rgba(0,0,0,0.92)');
    gWipe.addColorStop(0.84, 'rgba(0,0,0,0.88)');
    gWipe.addColorStop(1, 'rgba(0,0,0,0)');
    gdACtx.fillStyle = gWipe;
    gdACtx.beginPath();
    gdACtx.arc(cx, wy, gdSize * 0.62, Math.PI, Math.PI * 2);
    gdACtx.fill();
  }
  gdACtx.globalCompositeOperation = 'source-over';
  const glassDirtAlbedo = finalizeTexture(gdC, true, aniso, 1, 1, false);
  const glassDirtAlpha = finalizeTexture(gdAC, false, aniso, 1, 1, false);

  // 8g. Dynamic Off-Road Mud Splash Spatter Map (builds up on lower panels, fenders & rockers)
  const msSize = 512;
  const [msC, msCtx] = makeCanvas(msSize, msSize);
  const [msAC, msACtx] = makeCanvas(msSize, msSize);
  const rngMs = mulberry32(991);
  msCtx.fillStyle = '#5e3d26';
  msCtx.fillRect(0, 0, msSize, msSize);
  msACtx.clearRect(0, 0, msSize, msSize);
  // Lower edge mud film gradient + organic radial spatter droplets thrown upward by tyres
  const botFilm = msACtx.createLinearGradient(0, msSize, 0, msSize * 0.25);
  botFilm.addColorStop(0, 'rgba(240,240,240,0.95)');
  botFilm.addColorStop(0.45, 'rgba(190,190,190,0.52)');
  botFilm.addColorStop(1, 'rgba(0,0,0,0)');
  msACtx.fillStyle = botFilm;
  msACtx.fillRect(0, 0, msSize, msSize);
  for (let i = 0; i < 420; i++) {
    const u = rngMs();
    const spreadY = Math.pow(rngMs(), 1.45) * msSize * 0.88;
    const px = u * msSize;
    const py = msSize - spreadY;
    const rad = 2 + Math.pow(rngMs(), 2) * 18;
    const tone = rngMs() > 0.5 ? '#4c301d' : '#734d31';
    msCtx.fillStyle = tone;
    msCtx.beginPath();
    msCtx.ellipse(px, py, rad * (0.8 + rngMs() * 0.9), rad * 0.65, (rngMs() - 0.5) * 1.1, 0, Math.PI * 2);
    msCtx.fill();
    msACtx.fillStyle = `rgba(255,255,255,${0.55 + rngMs() * 0.45})`;
    msACtx.beginPath();
    msACtx.ellipse(px, py, rad * (0.8 + rngMs() * 0.9), rad * 0.65, (rngMs() - 0.5) * 1.1, 0, Math.PI * 2);
    msACtx.fill();
  }
  const mudSplashAlbedo = finalizeTexture(msC, true, aniso, 1, 1, false);
  const mudSplashAlpha = finalizeTexture(msAC, false, aniso, 1, 1, false);

  // 9. Banana Frond Albedo (alpha-cut ribbed fronds in muted natural Kerala greens)
  const [blC, blCtx] = makeCanvas(256, 512);
  blCtx.clearRect(0, 0, 256, 512);
  blCtx.save();
  blCtx.beginPath();
  blCtx.moveTo(128, 12);
  blCtx.bezierCurveTo(212, 80, 240, 260, 198, 430);
  blCtx.quadraticCurveTo(156, 488, 128, 504);
  blCtx.quadraticCurveTo(100, 488, 58, 430);
  blCtx.bezierCurveTo(16, 260, 44, 80, 128, 12);
  blCtx.closePath();
  const blGrad = blCtx.createLinearGradient(0, 0, 256, 512);
  blGrad.addColorStop(0, '#557d31');
  blGrad.addColorStop(0.5, '#426b26');
  blGrad.addColorStop(1, '#2f521b');
  blCtx.fillStyle = blGrad;
  blCtx.fill();
  blCtx.clip();
  blCtx.strokeStyle = 'rgba(116, 150, 68, 0.42)';
  blCtx.lineWidth = 2;
  for (let y = 30; y < 490; y += 14) {
    blCtx.beginPath();
    blCtx.moveTo(128, y);
    blCtx.lineTo(10, y + 26);
    blCtx.moveTo(128, y);
    blCtx.lineTo(246, y + 26);
    blCtx.stroke();
  }
  blCtx.globalCompositeOperation = 'destination-out';
  blCtx.strokeStyle = 'rgba(0,0,0,1)';
  blCtx.lineWidth = 4;
  for (const [sy, side] of [
    [140, 1],
    [245, -1],
    [335, 1],
    [390, -1],
  ]) {
    blCtx.beginPath();
    blCtx.moveTo(128 + side * 110, sy);
    blCtx.lineTo(128 + side * 34, sy - 14);
    blCtx.stroke();
  }
  blCtx.restore();
  blCtx.strokeStyle = '#7e9b52';
  blCtx.lineWidth = 6;
  blCtx.beginPath();
  blCtx.moveTo(128, 18);
  blCtx.lineTo(128, 504);
  blCtx.stroke();
  const bananaLeafAlbedo = finalizeTexture(blC, true, aniso, 1, 1, false);
  const blImg = blCtx.getImageData(0, 0, 256, 512);
  const blH = new Float32Array(256 * 512);
  const [blRC, blRCtx] = makeCanvas(256, 512);
  blRCtx.fillStyle = 'rgb(179,179,179)';
  blRCtx.fillRect(0, 0, 256, 512);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 256; x++) {
      const i = y * 256 + x;
      const a = blImg.data[i * 4 + 3];
      const rib = Math.sin((y - Math.abs(x - 128) * 0.22) * 0.44) * 0.14;
      blH[i] = a > 20 ? 0.5 + rib + blImg.data[i * 4 + 1] / 700 : 0;
    }
  }
  const blNS = 256;
  const blHSq = new Float32Array(blNS * blNS);
  for (let y = 0; y < blNS; y++) {
    for (let x = 0; x < blNS; x++) {
      blHSq[y * blNS + x] = blH[Math.min(511, y * 2) * 256 + x];
    }
  }
  const bananaLeafNormal = heightToNormalTexture(blHSq, blNS, 6.0);
  bananaLeafNormal.wrapS = THREE.ClampToEdgeWrapping;
  bananaLeafNormal.wrapT = THREE.ClampToEdgeWrapping;
  const bananaLeafRoughness = finalizeTexture(blRC, false, aniso, 1, 1, false);

  // 10. Tea Bush Leaf Texture
  const tbSize = medSize;
  const [tbC, tbCtx] = makeCanvas(tbSize, tbSize);
  const [tbRC, tbRCtx] = makeCanvas(tbSize, tbSize);
  const tbH = new Float32Array(tbSize * tbSize);
  const rngTb = mulberry32(505);
  tbCtx.fillStyle = '#22381c';
  tbCtx.fillRect(0, 0, tbSize, tbSize);
  tbRCtx.fillStyle = 'rgb(180,180,180)';
  tbRCtx.fillRect(0, 0, tbSize, tbSize);
  const tbS = tbSize / 256;
  for (let i = 0; i < Math.round(980 * tbS); i++) {
    const lx = rngTb() * tbSize;
    const ly = rngTb() * tbSize;
    const ang = rngTb() * Math.PI * 2;
    const lw = (5 + rngTb() * 9) * tbS;
    const lh = (2.8 + rngTb() * 4.5) * tbS;
    const bright = rngTb();
    tbCtx.save();
    tbCtx.translate(lx, ly);
    tbCtx.rotate(ang);
    tbCtx.fillStyle =
      bright > 0.72 ? '#5a7a33' : bright > 0.36 ? '#3f5f28' : '#263f1c';
    tbCtx.beginPath();
    tbCtx.ellipse(0, 0, lw, lh, 0, 0, Math.PI * 2);
    tbCtx.fill();
    tbCtx.restore();

    const rv = Math.round(166 + rngTb() * 30);
    tbRCtx.save();
    tbRCtx.translate(lx, ly);
    tbRCtx.rotate(ang);
    tbRCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    tbRCtx.beginPath();
    tbRCtx.ellipse(0, 0, lw, lh, 0, 0, Math.PI * 2);
    tbRCtx.fill();
    tbRCtx.restore();
  }
  const tbImg = tbCtx.getImageData(0, 0, tbSize, tbSize).data;
  for (let i = 0; i < tbSize * tbSize; i++) tbH[i] = tbImg[i * 4 + 1] / 255;
  const teaBushAlbedo = finalizeTexture(tbC, true, aniso, 2, 2);
  const teaBushNormal = heightToNormalTexture(tbH, tbSize, 7.8, 2, 2);
  const teaBushRoughness = finalizeTexture(tbRC, false, aniso, 2, 2);

  // 11. Soft Radial Particle (dust / mist / droplets — fades smoothly to zero well inside quad bounds!)
  const [spC, spCtx] = makeCanvas(128, 128);
  const spGrad = spCtx.createRadialGradient(64, 64, 2, 64, 64, 56);
  spGrad.addColorStop(0.0, 'rgba(255,255,255,0.95)');
  spGrad.addColorStop(0.28, 'rgba(255,255,255,0.62)');
  spGrad.addColorStop(0.62, 'rgba(255,255,255,0.18)');
  spGrad.addColorStop(0.88, 'rgba(255,255,255,0.02)');
  spGrad.addColorStop(1.0, 'rgba(255,255,255,0)');
  spCtx.fillStyle = spGrad;
  spCtx.fillRect(0, 0, 128, 128);
  const softParticle = new THREE.CanvasTexture(spC);
  softParticle.colorSpace = THREE.SRGBColorSpace;

  // 12. Soft Contact Shadow / AO Disc
  const [csC, csCtx] = makeCanvas(128, 128);
  const csGrad = csCtx.createRadialGradient(64, 64, 10, 64, 64, 62);
  csGrad.addColorStop(0, 'rgba(8,10,6,0.90)');
  csGrad.addColorStop(0.55, 'rgba(8,10,6,0.44)');
  csGrad.addColorStop(1, 'rgba(8,10,6,0)');
  csCtx.fillStyle = csGrad;
  csCtx.fillRect(0, 0, 128, 128);
  const contactShadow = new THREE.CanvasTexture(csC);
  contactShadow.colorSpace = THREE.SRGBColorSpace;

  // 13. Interior Analog Gauge Dials
  const speedoDial = createGaugeDialTexture('KM/H', 0, 120, 20, 100, '#f2eee2', '#d99b43');
  const tachoDial = createGaugeDialTexture('RPM x1000', 0, 6, 1, 5, '#f2eee2', '#e0533c');
  speedoDial.anisotropy = aniso;
  tachoDial.anisotropy = aniso;

  // Ensure every procedural albedo, normal, roughness, height & cutout texture uses trilinear mipmaps + anisotropy
  [
    tarNormal, mudNormal, mudHeight, grassNormal, barkNormal, rockNormal, rockHeight,
    leafClusterNormal, flakeNormal, tyreNormal, plasticGrainNormal,
    leatherNormal, hardTopNormal, bananaLeafNormal, teaBushNormal,
    contactShadow, softParticle,
  ].forEach((tex) => {
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = aniso;
    tex.needsUpdate = true;
  });

  return {
    tarAlbedo,
    tarNormal,
    tarRoughness,
    mudAlbedo,
    mudNormal,
    mudRoughness,
    mudHeight,
    grassAlbedo,
    grassNormal,
    grassRoughness,
    barkAlbedo,
    barkNormal,
    barkRoughness,
    rockAlbedo,
    rockNormal,
    rockRoughness,
    rockHeight,
    leafClusterAlbedo,
    leafClusterAltAlbedo,
    leafClusterNormal,
    leafClusterRoughness,
    grassTuftAlbedo,
    fernAlbedo,
    tyreTrackAlbedo,
    flakeNormal,
    paintRoughness,
    tyreAlbedo,
    tyreBump,
    tyreNormal,
    tyreRoughness,
    plasticGrainAlbedo,
    plasticGrainNormal,
    plasticGrainRoughness,
    leatherAlbedo,
    leatherNormal,
    leatherRoughness,
    stitchAlbedo,
    hardTopAlbedo,
    hardTopNormal,
    hardTopRoughness,
    bananaLeafAlbedo,
    bananaLeafNormal,
    bananaLeafRoughness,
    teaBushAlbedo,
    teaBushNormal,
    teaBushRoughness,
    glassDirtAlbedo,
    glassDirtAlpha,
    mudSplashAlbedo,
    mudSplashAlpha,
    softParticle,
    contactShadow,
    speedoDial,
    tachoDial,
    dispose: () => {
      [
        tarAlbedo,
        tarNormal,
        tarRoughness,
        mudAlbedo,
        mudNormal,
        mudRoughness,
        mudHeight,
        grassAlbedo,
        grassNormal,
        grassRoughness,
        barkAlbedo,
        barkNormal,
        barkRoughness,
        rockAlbedo,
        rockNormal,
        rockRoughness,
        rockHeight,
        leafClusterAlbedo,
        leafClusterAltAlbedo,
        leafClusterNormal,
        leafClusterRoughness,
        grassTuftAlbedo,
        fernAlbedo,
        tyreTrackAlbedo,
        flakeNormal,
        paintRoughness,
        tyreAlbedo,
        tyreBump,
        tyreNormal,
        tyreRoughness,
        plasticGrainAlbedo,
        plasticGrainNormal,
        plasticGrainRoughness,
        leatherAlbedo,
        leatherNormal,
        leatherRoughness,
        stitchAlbedo,
        hardTopAlbedo,
        hardTopNormal,
        hardTopRoughness,
        bananaLeafAlbedo,
        bananaLeafNormal,
        bananaLeafRoughness,
        teaBushAlbedo,
        teaBushNormal,
        teaBushRoughness,
        glassDirtAlbedo,
        glassDirtAlpha,
        mudSplashAlbedo,
        mudSplashAlpha,
        softParticle,
        contactShadow,
        speedoDial,
        tachoDial,
      ].forEach((t) => t.dispose());
    },
  };
}

interface TextureManifestEntry {
  albedo?: string;
  normal?: string;
  roughness?: string;
}

interface TextureManifest {
  sets?: Partial<Record<'tar' | 'mud' | 'grass' | 'bark' | 'leaves' | 'rock' | 'leather' | 'tyre', TextureManifestEntry>>;
}

/**
 * Checks /textures/manifest.json and swaps in any user-supplied 1K–2K PBR texture maps
 * directly onto the live texture library with zero 404 console errors when absent.
 */
export async function loadExternalTextureSets(
  lib: ProceduralTextureLibrary,
  maxAnisotropy: number
): Promise<number> {
  let manifest: TextureManifest | null = null;
  try {
    const res = await fetch('/textures/manifest.json', { cache: 'no-cache' });
    if (!res.ok) return 0;
    manifest = (await res.json()) as TextureManifest;
  } catch {
    return 0;
  }
  const sets = manifest?.sets;
  if (!sets) return 0;

  const loader = new THREE.TextureLoader();
  const loadImageInto = (url: string, target: THREE.Texture, isColor: boolean): Promise<boolean> =>
    new Promise((resolve) => {
      loader.load(
        url,
        (loaded) => {
          target.image = loaded.image;
          target.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          target.generateMipmaps = true;
          target.minFilter = THREE.LinearMipmapLinearFilter;
          target.magFilter = THREE.LinearFilter;
          target.anisotropy = Math.min(16, Math.max(1, maxAnisotropy));
          target.needsUpdate = true;
          loaded.dispose();
          resolve(true);
        },
        undefined,
        () => resolve(false)
      );
    });

  const targets: Array<[keyof NonNullable<TextureManifest['sets']>, THREE.Texture, THREE.Texture, THREE.Texture]> = [
    ['tar', lib.tarAlbedo, lib.tarNormal, lib.tarRoughness],
    ['mud', lib.mudAlbedo, lib.mudNormal, lib.mudRoughness],
    ['grass', lib.grassAlbedo, lib.grassNormal, lib.grassRoughness],
    ['bark', lib.barkAlbedo, lib.barkNormal, lib.barkRoughness],
    ['leaves', lib.leafClusterAlbedo, lib.leafClusterNormal, lib.leafClusterRoughness],
    ['rock', lib.rockAlbedo, lib.rockNormal, lib.rockRoughness],
    ['leather', lib.leatherAlbedo, lib.leatherNormal, lib.leatherRoughness],
    ['tyre', lib.tyreAlbedo, lib.tyreNormal, lib.tyreRoughness],
  ];

  const jobs: Promise<boolean>[] = [];
  for (const [key, albedoTex, normalTex, roughTex] of targets) {
    const entry = sets[key];
    if (!entry) continue;
    if (entry.albedo) jobs.push(loadImageInto(entry.albedo, albedoTex, true));
    if (entry.normal) jobs.push(loadImageInto(entry.normal, normalTex, false));
    if (entry.roughness) jobs.push(loadImageInto(entry.roughness, roughTex, false));
  }
  const results = await Promise.all(jobs);
  return results.filter(Boolean).length;
}

function createGaugeDialTexture(
  label: string,
  min: number,
  max: number,
  step: number,
  redlineStart: number,
  fgColor: string,
  accentColor: string
): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size, size);
  const cx = size / 2;
  const cy = size / 2;
  ctx.fillStyle = '#141716';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = '#3c433e';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(cx, cy, 118, 0, Math.PI * 2);
  ctx.stroke();

  const startAng = Math.PI * 0.78;
  const endAng = Math.PI * 2.22;
  const span = endAng - startAng;

  const redT = (redlineStart - min) / (max - min);
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(cx, cy, 98, startAng + span * redT, endAng);
  ctx.stroke();

  const subCount = ((max - min) / step) * 2;
  for (let i = 0; i <= subCount; i++) {
    const t = i / subCount;
    const ang = startAng + span * t;
    const major = i % 2 === 0;
    const r0 = major ? 82 : 91;
    const r1 = 104;
    ctx.strokeStyle = t >= redT ? accentColor : fgColor;
    ctx.lineWidth = major ? 4 : 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
    ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
    ctx.stroke();

    if (major) {
      const val = Math.round(min + t * (max - min));
      ctx.fillStyle = t >= redT ? accentColor : fgColor;
      ctx.font = 'bold 20px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(val), cx + Math.cos(ang) * 63, cy + Math.sin(ang) * 63);
    }
  }

  ctx.fillStyle = '#aeb5ad';
  ctx.font = '600 15px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, cx, cy + 50);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface DashScreenController {
  texture: THREE.CanvasTexture;
  update: (data: {
    altitudeM: number;
    compassDeg: number;
    compassDir: string;
    lowRange: boolean;
    diffFront: boolean;
    diffRear: boolean;
    pitchDeg: number;
    rollDeg: number;
    surface: string;
    speedKmh: number;
  }) => void;
  dispose: () => void;
}

export function createDashScreenController(anisotropy = 16): DashScreenController {
  // 2048x1024 high-DPI touchscreen canvas rendered via 4x crisp vector transform
  const scale = 4;
  const [c, ctx] = makeCanvas(512 * scale, 256 * scale);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = Math.min(16, Math.max(1, anisotropy));

  let lastDraw = 0;

  const update: DashScreenController['update'] = (d) => {
    const now = performance.now();
    if (now - lastDraw < 90) return;
    lastDraw = now;

    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.fillStyle = '#090f0d';
    ctx.fillRect(0, 0, 512, 256);

    ctx.strokeStyle = 'rgba(217,155,67,0.48)';
    ctx.lineWidth = 3;
    ctx.strokeRect(8, 8, 496, 240);

    ctx.fillStyle = 'rgba(217,155,67,0.20)';
    ctx.fillRect(10, 10, 492, 36);
    ctx.fillStyle = '#f5d493';
    ctx.font = '800 18px ui-monospace, "JetBrains Mono", Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`TERRAIN: ${d.surface.toUpperCase()}`, 22, 34);
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(d.speedKmh)} KM/H`, 490, 34);

    ctx.fillStyle = '#8fa396';
    ctx.font = '600 15px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('ALTITUDE', 26, 78);
    ctx.fillStyle = '#f2f0e8';
    ctx.font = 'bold 46px monospace';
    ctx.fillText(`${d.altitudeM}`, 24, 126);
    ctx.fillStyle = '#8fa396';
    ctx.font = '600 16px sans-serif';
    ctx.fillText('m ASL', 142, 124);

    const cx = 256;
    const cy = 132;
    ctx.strokeStyle = 'rgba(242,240,232,0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 48, 0, Math.PI * 2);
    ctx.stroke();

    const rad = (-d.compassDeg * Math.PI) / 180;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rad);
    ctx.fillStyle = '#e06a48';
    ctx.beginPath();
    ctx.moveTo(0, -40);
    ctx.lineTo(8, 0);
    ctx.lineTo(-8, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#d6ded8';
    ctx.beginPath();
    ctx.moveTo(0, 40);
    ctx.lineTo(8, 0);
    ctx.lineTo(-8, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = '#f2f0e8';
    ctx.font = 'bold 20px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${d.compassDir} ${Math.round(d.compassDeg)}°`, cx, 210);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#8fa396';
    ctx.font = '600 15px sans-serif';
    ctx.fillText('TRANSFER', 486, 78);

    ctx.fillStyle = d.lowRange ? '#d99b43' : '#56b578';
    ctx.font = 'bold 38px monospace';
    ctx.fillText(d.lowRange ? '4L' : '4H', 486, 118);

    ctx.font = 'bold 17px monospace';
    ctx.fillStyle = d.diffFront ? '#d99b43' : '#4a554f';
    ctx.fillText(`F-LOCK ${d.diffFront ? 'ON' : 'OFF'}`, 486, 158);
    ctx.fillStyle = d.diffRear ? '#d99b43' : '#4a554f';
    ctx.fillText(`R-LOCK ${d.diffRear ? 'ON' : 'OFF'}`, 486, 184);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#9aa89e';
    ctx.font = '600 15px monospace';
    ctx.fillText(`P ${d.pitchDeg >= 0 ? '+' : ''}${Math.round(d.pitchDeg)}°  R ${d.rollDeg >= 0 ? '+' : ''}${Math.round(d.rollDeg)}°`, 24, 210);

    texture.needsUpdate = true;
  };

  return {
    texture,
    update,
    dispose: () => texture.dispose(),
  };
}
