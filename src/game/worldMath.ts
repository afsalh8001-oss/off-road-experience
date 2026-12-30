import type { SurfaceType } from './settings';

export type BiomeType = 'tea' | 'banana' | 'shola' | 'ridge';

export interface RoadNode {
  s: number;
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  halfWidth: number;
  mudFactor: number; // 0 = pure tar road, 1 = muddy off-road trail
}

export interface RoadInfo {
  distance: number; // unsigned distance from centerline
  signedOffset: number; // + right of road tangent, - left
  s: number;
  roadX: number;
  roadY: number;
  roadZ: number;
  tx: number;
  tz: number;
  halfWidth: number;
  mudFactor: number;
  surface: SurfaceType;
  heading: number; // radians, atan2(tx, tz)
}

export interface StreamCrossing {
  s: number;
  x: number;
  z: number;
  tx: number; // flow direction unit X
  tz: number; // flow direction unit Z
  width: number;
  waterY: number;
  depth: number;
}

export const ROAD_START_S = -100;
export const ROAD_END_S = 780;
export const TAR_END_S = 205;
export const MUD_FULL_S = 248;
export const WORLD_RADIUS = 560;
export const CHUNK_SIZE = 64;
export const BASE_ALTITUDE_M = 1520;

// Deterministic fast value noise for terrain & flora
function hash2(ix: number, iz: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

export function noise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function fbm2D(x: number, z: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    value += amp * noise2D(x * freq, z * freq);
    norm += amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return value / norm;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Compute the natural Munnar hill height BEFORE carving the road bed
export function rawHillHeightAt(x: number, z: number): number {
  // Broad rolling ridges typical of Kerala's Western Ghats around Munnar
  const ridgeA = Math.sin(x * 0.0085 + 0.4) * Math.cos(z * 0.0072 - 0.3) * 28;
  const ridgeB = Math.sin((x + z * 0.7) * 0.015 + 1.2) * 14;
  const detail = (fbm2D(x * 0.011 + 11.4, z * 0.011 - 7.8, 4) - 0.5) * 26;
  const fine = (fbm2D(x * 0.045 - 3.1, z * 0.045 + 5.7, 2) - 0.5) * 3.2;

  // Slope downward toward the lush banana valley (+Z > 200)
  const valleyDrop = smoothstep(130, 560, z) * -26;
  // Distant panoramic peak ring outside the main roaming basin
  const r = Math.hypot(x, z - 220);
  const rimLift = smoothstep(260, 540, r) * 58;
  // Iconic Anamudi-style ridge peak straight ahead on the horizon from spawn
  const peakDist = Math.hypot(x - 160, z - 360);
  const heroPeak = Math.exp(-(peakDist * peakDist) / (155 * 155)) * 46;
  // Left hillside vista peak
  const leftPeakDist = Math.hypot(x + 210, z - 190);
  const leftPeak = Math.exp(-(leftPeakDist * leftPeakDist) / (140 * 140)) * 38;

  // Subtle valley trough beneath the tar road viewpoint (right side near spawn)
  const viewValleyDist = Math.hypot(x - 105, z - 60);
  const viewValley = Math.exp(-(viewValleyDist * viewValleyDist) / (105 * 105)) * -19;

  return 18 + ridgeA * 0.58 + ridgeB * 0.42 + detail * 0.65 + fine + valleyDrop + rimLift + heroPeak + leftPeak + viewValley;
}

// Build smooth winding Munnar road centerline nodes
const ROAD_STEP = 4;
const ROAD_NODES: RoadNode[] = [];
const STREAM_CROSSINGS_DATA: StreamCrossing[] = [];

function buildRoadNodes(): void {
  const pts: Array<{ s: number; x: number; z: number }> = [];
  for (let s = ROAD_START_S; s <= ROAD_END_S; s += ROAD_STEP) {
    // Sweeping ridge road that curves gracefully around hills before diving into banana valley
    const x =
      Math.sin(s * 0.0115) * 44 +
      Math.sin(s * 0.026 - 0.55) * 16 +
      smoothstep(220, 620, s) * Math.sin(s * 0.018 + 1.1) * 28;
    const z = s;
    pts.push({ s, x, z });
  }

  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    const tx = dx / len;
    const tz = dz / len;
    const s = pts[i].s;
    const mudFactor = smoothstep(TAR_END_S, MUD_FULL_S, s);
    const halfWidth = 4.2 - mudFactor * 0.55 + Math.sin(s * 0.05) * 0.25 * mudFactor;
    const y = rawHillHeightAt(pts[i].x, pts[i].z);
    ROAD_NODES.push({ s, x: pts[i].x, y, z: pts[i].z, tx, tz, halfWidth, mudFactor });
  }

  // Smooth road elevation twice for enjoyable driving grades (no sudden bumps)
  const ys = ROAD_NODES.map((n) => n.y);
  for (let pass = 0; pass < 8; pass++) {
    const nextYs = [...ys];
    for (let i = 2; i < ROAD_NODES.length - 2; i++) {
      nextYs[i] = (ys[i - 2] + ys[i - 1] * 2 + ys[i] * 3 + ys[i + 1] * 2 + ys[i + 2]) / 9;
    }
    for (let i = 0; i < ys.length; i++) ys[i] = nextYs[i];
  }
  for (let i = 0; i < ROAD_NODES.length; i++) {
    ROAD_NODES[i].y = ys[i];
  }

  // Define 2 scenic fordable stream crossings in the muddy banana plantation valley
  const crossingPositions = [312, 520];
  for (const cs of crossingPositions) {
    const node = sampleRoadByS(cs);
    // Flow roughly perpendicular to the road heading
    const fx = -node.tz;
    const fz = node.tx;
    STREAM_CROSSINGS_DATA.push({
      s: cs,
      x: node.x,
      z: node.z,
      tx: fx,
      tz: fz,
      width: cs === 312 ? 9.5 : 11.5,
      waterY: node.y - 0.16,
      depth: 0.42,
    });
  }
}

export function sampleRoadByS(s: number): RoadNode {
  const clamped = Math.max(ROAD_START_S, Math.min(ROAD_END_S, s));
  const fIdx = (clamped - ROAD_START_S) / ROAD_STEP;
  const i0 = Math.floor(fIdx);
  const i1 = Math.min(ROAD_NODES.length - 1, i0 + 1);
  const t = fIdx - i0;
  const a = ROAD_NODES[i0];
  const b = ROAD_NODES[i1];
  const tx = a.tx + (b.tx - a.tx) * t;
  const tz = a.tz + (b.tz - a.tz) * t;
  const tLen = Math.hypot(tx, tz) || 1;
  return {
    s: clamped,
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    tx: tx / tLen,
    tz: tz / tLen,
    halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * t,
    mudFactor: a.mudFactor + (b.mudFactor - a.mudFactor) * t,
  };
}

buildRoadNodes();

export function getRoadNodes(): readonly RoadNode[] {
  return ROAD_NODES;
}

export function getStreamCrossings(): readonly StreamCrossing[] {
  return STREAM_CROSSINGS_DATA;
}

export function getStreamInfoAt(x: number, z: number): {
  depth: number;
  waterY: number;
  crossing: StreamCrossing | null;
  distanceFromCenter: number;
} {
  let bestDepth = 0;
  let bestWaterY = -999;
  let bestCrossing: StreamCrossing | null = null;
  let bestDist = Infinity;

  for (const c of STREAM_CROSSINGS_DATA) {
    // Perpendicular distance to stream flow line (with natural meander curve)
    const dx = x - c.x;
    const dz = z - c.z;
    const along = dx * c.tx + dz * c.tz;
    if (Math.abs(along) > 150) continue;
    const meander = Math.sin(along * 0.055) * 6.5 + Math.cos(along * 0.025) * 4.0;
    const across = Math.abs(-dx * c.tz + dz * c.tx - meander);
    const halfW = c.width * 0.5;
    if (across < halfW + 4) {
      const bankMask = 1 - smoothstep(halfW * 0.55, halfW + 0.5, across);
      const depth = bankMask * c.depth;
      if (across < bestDist) {
        bestDist = across;
        bestDepth = depth;
        bestWaterY = c.waterY;
        bestCrossing = c;
      }
    }
  }
  return { depth: bestDepth, waterY: bestWaterY, crossing: bestCrossing, distanceFromCenter: bestDist };
}

export function getRoadInfo(x: number, z: number): RoadInfo {
  // Fast local search around approximate index (since z ~= s monotonically)
  const approxIdx = Math.max(0, Math.min(ROAD_NODES.length - 1, Math.round((z - ROAD_START_S) / ROAD_STEP)));
  const searchStart = Math.max(0, approxIdx - 14);
  const searchEnd = Math.min(ROAD_NODES.length - 1, approxIdx + 14);

  let bestIdx = approxIdx;
  let bestDistSq = Infinity;
  for (let i = searchStart; i <= searchEnd; i++) {
    const n = ROAD_NODES[i];
    const dSq = (x - n.x) * (x - n.x) + (z - n.z) * (z - n.z);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }

  // Refine along adjacent segment
  const base = ROAD_NODES[bestIdx];
  const prev = ROAD_NODES[Math.max(0, bestIdx - 1)];
  const next = ROAD_NODES[Math.min(ROAD_NODES.length - 1, bestIdx + 1)];
  const nextDx = next.x - base.x;
  const nextDz = next.z - base.z;
  const nextLenSq = nextDx * nextDx + nextDz * nextDz;
  const prevDx = prev.x - base.x;
  const prevDz = prev.z - base.z;
  const prevLenSq = prevDx * prevDx + prevDz * prevDz;

  const projNext = (x - base.x) * nextDx + (z - base.z) * nextDz;
  const projPrev = (x - base.x) * prevDx + (z - base.z) * prevDz;
  let sOffset = 0;
  if (projNext > 0 && nextLenSq > 1e-6) {
    sOffset = Math.min(1, projNext / nextLenSq) * (next.s - base.s);
  } else if (projPrev > 0 && prevLenSq > 1e-6) {
    sOffset = Math.min(1, projPrev / prevLenSq) * (prev.s - base.s);
  }

  const node = sampleRoadByS(base.s + (Number.isFinite(sOffset) ? sOffset : 0));
  const rx = x - node.x;
  const rz = z - node.z;
  const signedOffset = rx * node.tz - rz * node.tx;
  const distance = Math.abs(signedOffset);

  const stream = getStreamInfoAt(x, z);
  let surface: SurfaceType = 'grass';
  if (stream.depth > 0.08) {
    surface = 'stream';
  } else if (distance <= node.halfWidth + 0.55) {
    surface = node.mudFactor > 0.35 ? 'mud' : 'tar';
  } else if (node.mudFactor > 0.5 && distance <= node.halfWidth + 3.2) {
    surface = 'mud';
  }

  return {
    distance,
    signedOffset,
    s: node.s,
    roadX: node.x,
    roadY: node.y,
    roadZ: node.z,
    tx: node.tx,
    tz: node.tz,
    halfWidth: node.halfWidth,
    mudFactor: node.mudFactor,
    surface,
    heading: Math.atan2(node.tx, node.tz),
  };
}

// Compute terrain height with smooth road bench carving, ruts on mud trail, and stream beds
export function groundHeightAt(x: number, z: number): number {
  const baseH = rawHillHeightAt(x, z);
  const road = getRoadInfo(x, z);
  const blend = 1 - smoothstep(road.halfWidth + 0.8, road.halfWidth + 14.5, road.distance);

  let h = baseH * (1 - blend) + road.roadY * blend;

  // On muddy off-road trail, add subtle wheel ruts & organic washboard bumps
  if (road.mudFactor > 0.15 && road.distance < road.halfWidth + 1.5) {
    const rutMask = 1 - smoothstep(road.halfWidth * 0.85, road.halfWidth + 1.2, road.distance);
    const leftRut = Math.exp(-Math.pow((road.signedOffset + 0.88) / 0.55, 2));
    const rightRut = Math.exp(-Math.pow((road.signedOffset - 0.88) / 0.55, 2));
    const rutWave = 0.65 + 0.35 * Math.sin(road.s * 0.38);
    const mudDepth = (leftRut + rightRut) * 0.16 * rutWave + (noise2D(x * 0.35, z * 0.35) - 0.5) * 0.14;
    h -= mudDepth * rutMask * road.mudFactor;
  }

  // Slight crown on the tar road so it sits proud of grassy shoulders
  if (road.mudFactor < 0.5 && road.distance < road.halfWidth + 0.5) {
    const crown = Math.cos(Math.min(1, road.distance / (road.halfWidth + 0.5)) * Math.PI * 0.5) * 0.04;
    h += crown * (1 - road.mudFactor);
  }

  // Carve shallow smooth channels for streams
  const stream = getStreamInfoAt(x, z);
  if (stream.crossing && stream.distanceFromCenter < stream.crossing.width * 0.5 + 6) {
    const hw = stream.crossing.width * 0.5;
    const carve = 1 - smoothstep(hw * 0.45, hw + 5.5, stream.distanceFromCenter);
    const bedY = stream.waterY - stream.crossing.depth * 0.62;
    h = h * (1 - carve) + bedY * carve;
  }

  return h;
}

export function getBiomeAt(x: number, z: number): BiomeType {
  const road = getRoadInfo(x, z);
  const h = rawHillHeightAt(x, z);
  if (h > 46) return 'ridge';
  if (road.s > 218 || (z > 218 && noise2D(x * 0.025, z * 0.025) > 0.34)) {
    const sholaPatch = fbm2D(x * 0.018 + 20, z * 0.018 - 9, 2);
    if (road.distance > 18 && sholaPatch > 0.56) return 'shola';
    return 'banana';
  }
  const sholaPatch = fbm2D(x * 0.022 - 5, z * 0.022 + 12, 2);
  if (sholaPatch > 0.62 && road.distance > 12) return 'shola';
  return 'tea';
}

export function getAltitudeMeters(worldY: number): number {
  return Math.round(BASE_ALTITUDE_M + (worldY - 18) * 3.8);
}

export function getCompassLabel(headingRad: number): string {
  // heading 0 = North (+Z), +PI/2 = East (+X)
  const deg = (((headingRad * 180) / Math.PI) % 360 + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round(deg / 45) % 8;
  return dirs[idx];
}

export function getCompassDegrees(headingRad: number): number {
  return (((headingRad * 180) / Math.PI) % 360 + 360) % 360;
}

export function getSpawnTransform(): { x: number; y: number; z: number; heading: number } {
  const s = 14;
  const node = sampleRoadByS(s);
  const y = groundHeightAt(node.x, node.z);
  return {
    x: node.x,
    y,
    z: node.z,
    heading: Math.atan2(node.tx, node.tz),
  };
}
