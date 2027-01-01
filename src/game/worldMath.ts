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

export interface TrailDetail {
  rutDepth: number;      // meters lowered inside twin tyre ruts
  ridgeHeight: number;   // meters raised along centre ridge between ruts
  potholeDepth: number;  // meters lowered inside localized potholes
  gullyDepth: number;    // meters lowered in washed-out cross-gullies
  wetness: number;       // 0 = dry red laterite dust, 1 = saturated mud/water
  gravelFactor: number;  // 0..1 loose gravel / pebble density
  streamDepth: number;   // stream water depth
  inMudPool: boolean;
  poolWaterY: number;
}

export interface TrailBoulder {
  id: number;
  s: number;
  x: number;
  z: number;
  radiusX: number;
  radiusZ: number;
  height: number;        // lift height protruding above groundHeightAt
  yaw: number;
  variant: 0 | 1 | 2;    // 0=flat slab, 1=angular granite, 2=rounded boulder
  climbable: boolean;    // true when positioned inside/across track
}

export interface MudPool {
  s: number;
  x: number;
  z: number;
  radiusX: number;
  radiusZ: number;
  yaw: number;
  waterY: number;
  depth: number;
}

export const ROAD_START_S = -100;
export const ROAD_END_S = 780;
export const TAR_END_S = 205;
export const MUD_FULL_S = 248;
export const SUMMIT_CLIMB_S = 668;
export const SUMMIT_PARKING_S = 746;
export const SUMMIT_VIEWPOINT_S = 760;
export const WORLD_RADIUS = 640;
export const CHUNK_SIZE = 64;
export const BASE_ALTITUDE_M = 1520;

export interface SummitLayout {
  parking: { x: number; y: number; z: number; heading: number };
  markerBoard: { x: number; y: number; z: number; yaw: number };
  teaShop: { x: number; y: number; z: number; yaw: number; counterX: number; counterZ: number };
  bench: { x: number; y: number; z: number; yaw: number };
  campfire: { x: number; y: number; z: number };
  viewpointEdge: { x: number; y: number; z: number; yaw: number };
  temple: { x: number; y: number; z: number };
  waterfall: { x: number; y: number; z: number; dirX: number; dirZ: number };
  mistSeaY: number;
  summitY: number;
}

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
const TRAIL_BOULDERS: TrailBoulder[] = [];
const BOULDER_BUCKETS = new Map<number, TrailBoulder[]>();
const BOULDER_BUCKET_SIZE = 12;
const MUD_POOLS_DATA: MudPool[] = [];
const POOLS_BY_BUCKET = new Map<number, MudPool[]>();

function bucketKey(x: number, z: number): number {
  const bx = Math.floor(x / BOULDER_BUCKET_SIZE) + 512;
  const bz = Math.floor(z / BOULDER_BUCKET_SIZE) + 512;
  return bx * 2048 + bz;
}

function registerBoulder(b: TrailBoulder): void {
  TRAIL_BOULDERS.push(b);
  const maxR = Math.max(b.radiusX, b.radiusZ) + 0.5;
  const x0 = Math.floor((b.x - maxR) / BOULDER_BUCKET_SIZE);
  const x1 = Math.floor((b.x + maxR) / BOULDER_BUCKET_SIZE);
  const z0 = Math.floor((b.z - maxR) / BOULDER_BUCKET_SIZE);
  const z1 = Math.floor((b.z + maxR) / BOULDER_BUCKET_SIZE);
  for (let bx = x0; bx <= x1; bx++) {
    for (let bz = z0; bz <= z1; bz++) {
      const key = (bx + 512) * 2048 + (bz + 512);
      let arr = BOULDER_BUCKETS.get(key);
      if (!arr) {
        arr = [];
        BOULDER_BUCKETS.set(key, arr);
      }
      arr.push(b);
    }
  }
}

function registerPool(p: MudPool): void {
  MUD_POOLS_DATA.push(p);
  const maxR = Math.max(p.radiusX, p.radiusZ) + 1.0;
  const x0 = Math.floor((p.x - maxR) / BOULDER_BUCKET_SIZE);
  const x1 = Math.floor((p.x + maxR) / BOULDER_BUCKET_SIZE);
  const z0 = Math.floor((p.z - maxR) / BOULDER_BUCKET_SIZE);
  const z1 = Math.floor((p.z + maxR) / BOULDER_BUCKET_SIZE);
  for (let bx = x0; bx <= x1; bx++) {
    for (let bz = z0; bz <= z1; bz++) {
      const key = (bx + 512) * 2048 + (bz + 512);
      let arr = POOLS_BY_BUCKET.get(key);
      if (!arr) {
        arr = [];
        POOLS_BY_BUCKET.set(key, arr);
      }
      arr.push(p);
    }
  }
}

// Deterministic washed-out gully stations on the steep Kerala off-road trail
const GULLY_STATIONS: ReadonlyArray<{ s: number; skew: number; width: number; depth: number }> = [
  { s: 268, skew: 0.42, width: 2.3, depth: 0.24 },
  { s: 294, skew: -0.35, width: 2.6, depth: 0.27 },
  { s: 344, skew: 0.48, width: 2.8, depth: 0.26 },
  { s: 382, skew: -0.44, width: 2.5, depth: 0.29 },
  { s: 418, skew: 0.38, width: 3.0, depth: 0.31 },
  { s: 458, skew: -0.50, width: 2.6, depth: 0.26 },
  { s: 492, skew: 0.34, width: 2.9, depth: 0.28 },
  { s: 556, skew: -0.42, width: 2.7, depth: 0.30 },
  { s: 604, skew: 0.46, width: 3.1, depth: 0.32 },
  { s: 648, skew: -0.38, width: 2.8, depth: 0.27 },
  { s: 696, skew: 0.40, width: 3.0, depth: 0.29 },
];

// Deterministic trail potholes (localized wheel-jarring bowls in red laterite)
interface TrailPothole {
  s: number;
  lat: number;
  radius: number;
  depth: number;
}
const TRAIL_POTHOLES: TrailPothole[] = [];

function buildTrailFeatures(): void {
  // Potholes scattered down the mud track from s=252..736
  for (let s = 252; s <= 736; s += 9.5) {
    const n1 = noise2D(s * 0.37, 8.1);
    if (n1 < 0.32) continue;
    const n2 = noise2D(s * 0.71, 2.4);
    const lat = n2 < 0.42 ? -0.86 + (n2 - 0.2) * 0.45 : n2 > 0.58 ? 0.86 + (n2 - 0.8) * 0.45 : (n2 - 0.5) * 0.5;
    TRAIL_POTHOLES.push({
      s: s + (n1 - 0.5) * 3.5,
      lat,
      radius: 0.78 + n1 * 0.55,
      depth: 0.14 + n1 * 0.14,
    });
  }

  // Embedded boulders: mixture of track-edge armour and climbable rock-garden boulders inside track
  let bid = 1;
  for (let s = 252; s <= 740; s += 5.5) {
    const node = sampleRoadByS(s);
    const stream = getStreamInfoAt(node.x, node.z);
    const seedA = noise2D(s * 0.49, 14.7);
    const seedB = noise2D(s * 0.83, 4.9);
    const rx = node.tz;
    const rz = -node.tx;

    // 1. Track-edge & cutting boulders (both sides, denser near streams and steep bends)
    if (seedA > 0.24 || stream.crossing) {
      const side = seedB > 0.5 ? 1 : -1;
      const edgeDist = node.halfWidth * (0.78 + seedA * 0.58);
      const bx = node.x + rx * side * edgeDist;
      const bz = node.z + rz * side * edgeDist;
      const rad = 0.48 + seedB * 0.72;
      registerBoulder({
        id: bid++,
        s,
        x: bx,
        z: bz,
        radiusX: rad * (0.85 + seedA * 0.4),
        radiusZ: rad * (0.82 + (1 - seedA) * 0.42),
        height: 0.22 + seedB * 0.36,
        yaw: seedA * Math.PI * 2,
        variant: (bid % 3) as 0 | 1 | 2,
        climbable: edgeDist < node.halfWidth + 0.25,
      });
    }

    // 2. Opposite-side occasional boulder for asymmetric rocky framing
    if (seedB > 0.58) {
      const side = seedB > 0.5 ? -1 : 1;
      const edgeDist = node.halfWidth * (0.88 + seedB * 0.65);
      const bx = node.x + rx * side * edgeDist;
      const bz = node.z + rz * side * edgeDist;
      const rad = 0.45 + seedA * 0.68;
      registerBoulder({
        id: bid++,
        s,
        x: bx,
        z: bz,
        radiusX: rad * 1.15,
        radiusZ: rad * 0.9,
        height: 0.26 + seedA * 0.38,
        yaw: seedB * Math.PI * 2,
        variant: ((bid + 1) % 3) as 0 | 1 | 2,
        climbable: false,
      });
    }

    // 3. Climbable rock-garden boulders right in the tyre tracks (suspension climbs these!)
    const inRockGarden = (s >= 274 && s <= 305) || (s >= 352 && s <= 400) || (s >= 468 && s <= 510) || (s >= 578 && s <= 632);
    if ((inRockGarden && seedA > 0.42) || (stream.crossing && seedB > 0.35)) {
      const lane = seedB > 0.62 ? 0.86 : seedB < 0.36 ? -0.86 : (seedA - 0.5) * 0.7;
      const bx = node.x + rx * lane;
      const bz = node.z + rz * lane;
      const rad = 0.56 + seedA * 0.46;
      registerBoulder({
        id: bid++,
        s,
        x: bx,
        z: bz,
        radiusX: rad * (1.05 + seedB * 0.25),
        radiusZ: rad * (0.95 + (1 - seedB) * 0.3),
        height: 0.16 + seedA * 0.2,
        yaw: (seedA + seedB) * Math.PI,
        variant: (seedB > 0.55 ? 0 : 2) as 0 | 1 | 2,
        climbable: true,
      });
    }
  }

  // Muddy water pools nestled in washed-out gullies and low rut depressions
  for (const g of GULLY_STATIONS) {
    const node = sampleRoadByS(g.s);
    const rx = node.tz;
    const rz = -node.tx;
    const lat = (noise2D(g.s * 0.27, 6.2) - 0.5) * 1.4;
    const px = node.x + rx * lat;
    const pz = node.z + rz * lat;
    const bedY = groundHeightAt(px, pz);
    registerPool({
      s: g.s,
      x: px,
      z: pz,
      radiusX: 1.35 + noise2D(g.s, 1.3) * 0.9,
      radiusZ: 2.3 + noise2D(g.s, 4.7) * 1.4,
      yaw: Math.atan2(node.tx, node.tz) + g.skew * 0.3,
      waterY: bedY + 0.125,
      depth: 0.16,
    });
  }
  for (let s = 258; s <= 728; s += 24) {
    const seed = noise2D(s * 0.21, 3.3);
    if (seed < 0.34) continue;
    const node = sampleRoadByS(s);
    if (getStreamInfoAt(node.x, node.z).crossing) continue;
    const rx = node.tz;
    const rz = -node.tx;
    const lat = seed > 0.62 ? 0.86 : seed < 0.48 ? -0.86 : 0;
    const px = node.x + rx * lat;
    const pz = node.z + rz * lat;
    const bedY = groundHeightAt(px, pz);
    registerPool({
      s,
      x: px,
      z: pz,
      radiusX: 0.72 + seed * 0.58,
      radiusZ: 1.6 + seed * 1.9,
      yaw: Math.atan2(node.tx, node.tz),
      waterY: bedY + 0.105,
      depth: 0.13,
    });
  }
}

function buildRoadNodes(): void {
  const pts: Array<{ s: number; x: number; z: number }> = [];
  for (let s = ROAD_START_S; s <= ROAD_END_S; s += ROAD_STEP) {
    // Sweeping Munnar ridge road -> winding Kerala S-bends -> steep switchback summit climb
    const trailBendWeight = smoothstep(TAR_END_S, MUD_FULL_S + 80, s);
    const climbBend =
      smoothstep(SUMMIT_CLIMB_S - 10, 730, s) *
      Math.sin(((s - (SUMMIT_CLIMB_S - 10)) / 62) * Math.PI * 2.0) *
      14.5 *
      (1 - smoothstep(730, 750, s));
    const x =
      Math.sin(s * 0.0115) * 44 +
      Math.sin(s * 0.026 - 0.55) * 16 +
      smoothstep(220, 620, s) * Math.sin(s * 0.018 + 1.1) * 28 +
      trailBendWeight * (Math.sin(s * 0.044 + 0.35) * 10.5 + Math.cos(s * 0.078 - 0.8) * 3.8) +
      climbBend;
    const z = s; // strictly monotonic so O(1) lookup in getRoadInfo remains exact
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
    // Narrow Kerala hill track (halfWidth ~2.55–2.85m), widening smoothly to an ~8.4m parking apron at the summit
    const summitWiden = smoothstep(728, 742, s) * (1 - smoothstep(764, 776, s)) * 5.6;
    const halfWidth = 4.2 - mudFactor * 1.48 + Math.sin(s * 0.065) * 0.22 * mudFactor + summitWiden;
    const y = rawHillHeightAt(pts[i].x, pts[i].z);
    ROAD_NODES.push({ s, x: pts[i].x, y, z: pts[i].z, tx, tz, halfWidth, mudFactor });
  }

  // Smooth road elevation for comfortable tar grades, then layer steeper rolling climbs + dramatic +18m hilltop summit lift
  const ys = ROAD_NODES.map((n) => n.y);
  for (let pass = 0; pass < 8; pass++) {
    const nextYs = [...ys];
    for (let i = 2; i < ROAD_NODES.length - 2; i++) {
      nextYs[i] = (ys[i - 2] + ys[i - 1] * 2 + ys[i] * 3 + ys[i + 1] * 2 + ys[i + 2]) / 9;
    }
    for (let i = 0; i < ys.length; i++) ys[i] = nextYs[i];
  }
  const summitRefNode = ROAD_NODES.find((n) => n.s >= SUMMIT_PARKING_S) ?? ROAD_NODES[ROAD_NODES.length - 1];
  const targetSummitY = ys[ROAD_NODES.indexOf(summitRefNode)] + 18.5;
  for (let i = 0; i < ROAD_NODES.length; i++) {
    const s = ROAD_NODES[i].s;
    const steepWeight = smoothstep(TAR_END_S + 8, MUD_FULL_S + 55, s) * (1 - smoothstep(722, 738, s));
    const steepUndulation =
      steepWeight * (Math.sin(s * 0.045) * 3.4 + Math.sin(s * 0.095 + 1.4) * 1.35);
    const summitLift = smoothstep(SUMMIT_CLIMB_S, 734, s) * 18.5;
    const baseRoadY = ys[i] + steepUndulation + summitLift;
    const flatBlend = smoothstep(732, 740, s);
    ROAD_NODES[i].y = baseRoadY * (1 - flatBlend) + targetSummitY * flatBlend;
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
      depth: 0.44,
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
buildTrailFeatures();

export function getRoadNodes(): readonly RoadNode[] {
  return ROAD_NODES;
}

export function getStreamCrossings(): readonly StreamCrossing[] {
  return STREAM_CROSSINGS_DATA;
}

export function getTrailBoulders(): readonly TrailBoulder[] {
  return TRAIL_BOULDERS;
}

export function getMudPools(): readonly MudPool[] {
  return MUD_POOLS_DATA;
}

export function getTrailBouldersNear(x: number, z: number, radius: number): TrailBoulder[] {
  const out: TrailBoulder[] = [];
  const seen = new Set<number>();
  const x0 = Math.floor((x - radius) / BOULDER_BUCKET_SIZE);
  const x1 = Math.floor((x + radius) / BOULDER_BUCKET_SIZE);
  const z0 = Math.floor((z - radius) / BOULDER_BUCKET_SIZE);
  const z1 = Math.floor((z + radius) / BOULDER_BUCKET_SIZE);
  for (let bx = x0; bx <= x1; bx++) {
    for (let bz = z0; bz <= z1; bz++) {
      const arr = BOULDER_BUCKETS.get((bx + 512) * 2048 + (bz + 512));
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const b = arr[i];
        if (seen.has(b.id)) continue;
        seen.add(b.id);
        if (Math.hypot(b.x - x, b.z - z) <= radius + Math.max(b.radiusX, b.radiusZ)) {
          out.push(b);
        }
      }
    }
  }
  return out;
}

/**
 * Smooth dome height lift of embedded boulders at world (x, z).
 * Returns 0 when clear of all boulders; smoothly rises so 4x4 suspension climbs rocks cleanly.
 */
export function sampleBoulderLiftAt(x: number, z: number): number {
  const arr = BOULDER_BUCKETS.get(bucketKey(x, z));
  if (!arr) return 0;
  let maxLift = 0;
  for (let i = 0; i < arr.length; i++) {
    const b = arr[i];
    const dx = x - b.x;
    const dz = z - b.z;
    const cy = Math.cos(-b.yaw);
    const sy = Math.sin(-b.yaw);
    const lx = dx * cy - dz * sy;
    const lz = dx * sy + dz * cy;
    const nx = lx / Math.max(0.2, b.radiusX);
    const nz = lz / Math.max(0.2, b.radiusZ);
    const r2 = nx * nx + nz * nz;
    if (r2 >= 1.0) continue;
    // Smooth cosine dome for flat slabs & rounded embedded boulders so wheels never snag
    const dome = b.variant === 0 ? Math.pow(1 - r2, 0.58) : Math.pow(1 - r2, 0.72);
    const lift = dome * b.height;
    if (lift > maxLift) maxLift = lift;
  }
  return maxLift;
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
  const searchStart = Math.max(0, approxIdx - 16);
  const searchEnd = Math.min(ROAD_NODES.length - 1, approxIdx + 16);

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
  } else if (node.mudFactor > 0.5 && distance <= node.halfWidth + 2.8) {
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

function sampleTrailSurfaceMicro(road: RoadInfo, x: number, z: number): {
  rutDepth: number;
  ridgeHeight: number;
  potholeDepth: number;
  gullyDepth: number;
  wetness: number;
  gravelFactor: number;
} {
  if (road.mudFactor <= 0.1 || road.distance > road.halfWidth + 2.2) {
    return { rutDepth: 0, ridgeHeight: 0, potholeDepth: 0, gullyDepth: 0, wetness: 0, gravelFactor: 0 };
  }

  const mf = road.mudFactor;
  const trackMask = 1 - smoothstep(road.halfWidth * 0.88, road.halfWidth + 1.2, road.distance);

  // Twin tyre ruts positioned right on TRACK_WIDTH = 1.72 (±0.86m)
  const leftRut = Math.exp(-Math.pow((road.signedOffset + 0.86) / 0.44, 2));
  const rightRut = Math.exp(-Math.pow((road.signedOffset - 0.86) / 0.44, 2));
  const rutWave = 0.68 + 0.32 * Math.sin(road.s * 0.28 + noise2D(road.s * 0.12, 1.7) * 2.2);
  const rutDepth = (leftRut + rightRut) * 0.27 * rutWave * trackMask * mf;

  // Raised red-laterite centre ridge crowned between the two ruts
  const centreCrown = Math.exp(-Math.pow(road.signedOffset / 0.42, 2));
  const ridgeWave = 0.72 + 0.28 * noise2D(road.s * 0.19, 9.3);
  const ridgeHeight = centreCrown * 0.155 * ridgeWave * trackMask * mf;

  // Washed-out rainwater cross-gullies
  let gullyDepth = 0;
  for (let i = 0; i < GULLY_STATIONS.length; i++) {
    const g = GULLY_STATIONS[i];
    const ds = road.s - (g.s + road.signedOffset * g.skew);
    if (Math.abs(ds) < g.width) {
      const t = 1 - Math.abs(ds) / g.width;
      const gMask = t * t * (3 - 2 * t) * trackMask;
      const d = gMask * g.depth * mf;
      if (d > gullyDepth) gullyDepth = d;
    }
  }

  // Localized potholes inside ruts and shoulders
  let potholeDepth = 0;
  for (let i = 0; i < TRAIL_POTHOLES.length; i++) {
    const ph = TRAIL_POTHOLES[i];
    const ds = road.s - ph.s;
    if (Math.abs(ds) > ph.radius) continue;
    const dl = road.signedOffset - ph.lat;
    const d2 = ds * ds + dl * dl;
    const r2 = ph.radius * ph.radius;
    if (d2 < r2) {
      const falloff = 1 - d2 / r2;
      const pDepth = falloff * falloff * ph.depth * mf;
      if (pDepth > potholeDepth) potholeDepth = pDepth;
    }
  }

  // Wet vs dry patches: fBm patchiness + deep ruts/gullies/potholes collect monsoon moisture
  const patchWet = smoothstep(0.36, 0.72, fbm2D(x * 0.065 + 4.1, z * 0.065 - 2.3, 3));
  const rutWet = Math.min(1, (rutDepth + gullyDepth + potholeDepth) * 2.8);
  const wetness = Math.max(0, Math.min(1, (patchWet * 0.58 + rutWet * 0.72) * mf));

  // Loose gravel is rich on dry centre ridge, track edges, and rock-garden stretches
  const edgeMask = smoothstep(road.halfWidth * 0.52, road.halfWidth + 0.35, road.distance);
  const rockGardenBoost =
    (road.s >= 272 && road.s <= 308) ||
    (road.s >= 350 && road.s <= 402) ||
    (road.s >= 466 && road.s <= 514) ||
    (road.s >= 576 && road.s <= 634)
      ? 0.45
      : 0;
  const gravelFactor = Math.max(
    0,
    Math.min(1, (centreCrown * 0.6 + edgeMask * 0.72 + (1 - wetness) * 0.25 + rockGardenBoost) * mf)
  );

  return { rutDepth, ridgeHeight, potholeDepth, gullyDepth, wetness, gravelFactor };
}

export function getTrailDetailAt(x: number, z: number): TrailDetail {
  const road = getRoadInfo(x, z);
  const stream = getStreamInfoAt(x, z);
  const micro = sampleTrailSurfaceMicro(road, x, z);

  let inMudPool = false;
  let poolWaterY = -999;
  const pools = POOLS_BY_BUCKET.get(bucketKey(x, z));
  if (pools) {
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i];
      const dx = x - p.x;
      const dz = z - p.z;
      const cy = Math.cos(-p.yaw);
      const sy = Math.sin(-p.yaw);
      const lx = dx * cy - dz * sy;
      const lz = dx * sy + dz * cy;
      const nx = lx / p.radiusX;
      const nz = lz / p.radiusZ;
      if (nx * nx + nz * nz <= 1.0) {
        inMudPool = true;
        poolWaterY = Math.max(poolWaterY, p.waterY);
      }
    }
  }

  const streamWet = stream.depth > 0.01 ? Math.min(1, stream.depth * 3 + 0.45) : 0;
  const wetness = inMudPool ? 1.0 : Math.max(micro.wetness, streamWet);
  const gravelFactor = stream.depth > 0.04 ? Math.max(micro.gravelFactor, 0.7) : micro.gravelFactor;

  return {
    rutDepth: micro.rutDepth,
    ridgeHeight: micro.ridgeHeight,
    potholeDepth: micro.potholeDepth,
    gullyDepth: micro.gullyDepth,
    wetness,
    gravelFactor,
    streamDepth: stream.depth,
    inMudPool,
    poolWaterY,
  };
}

// Compute terrain height with smooth road bench carving, deep twin ruts, raised centre ridge, potholes, gullies & stream beds
export function groundHeightAt(x: number, z: number): number {
  const baseH = rawHillHeightAt(x, z);
  const road = getRoadInfo(x, z);
  const blend = 1 - smoothstep(road.halfWidth + 0.65, road.halfWidth + 11.5, road.distance);

  let h = baseH * (1 - blend) + road.roadY * blend;

  // On red laterite off-road trail, sculpt twin ruts, raised centre ridge, washed-out gullies & potholes
  if (road.mudFactor > 0.1 && road.distance < road.halfWidth + 2.2) {
    const micro = sampleTrailSurfaceMicro(road, x, z);
    const organicRough =
      (noise2D(x * 0.42, z * 0.42) - 0.5) * 0.12 * road.mudFactor *
      (1 - smoothstep(road.halfWidth * 0.9, road.halfWidth + 1.6, road.distance));
    h += micro.ridgeHeight - micro.rutDepth - micro.potholeDepth - micro.gullyDepth + organicRough;
  }

  // Slight embankment lip on the outer edge of narrow mud cuttings for authentic sunken hill-track framing
  if (road.mudFactor > 0.35 && road.distance > road.halfWidth + 0.4 && road.distance < road.halfWidth + 4.8) {
    const lipT = Math.sin(((road.distance - (road.halfWidth + 0.4)) / 4.4) * Math.PI);
    h += lipT * 0.34 * road.mudFactor * (0.65 + 0.35 * noise2D(x * 0.08, z * 0.08));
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

  // Flatten the summit hilltop plateau smoothly so parking, tea shop, bench & campfire sit on solid level ground
  const summitCenter = sampleRoadByS(SUMMIT_PARKING_S);
  const dxS = x - summitCenter.x;
  const dzS = z - summitCenter.z;
  const dSummit = Math.hypot(dxS, dzS);
  if (dSummit < 27 && z <= SUMMIT_VIEWPOINT_S + 6) {
    const platBlend = 1 - smoothstep(16.0, 26.5, dSummit);
    h = h * (1 - platBlend) + summitCenter.y * platBlend;
  }
  // Dramatic cliff drop-off past the viewpoint safety railing overlooking the mist sea & Western Ghats
  if (z > SUMMIT_VIEWPOINT_S + 3.5) {
    const dropT = smoothstep(SUMMIT_VIEWPOINT_S + 3.5, SUMMIT_VIEWPOINT_S + 38, z);
    const cliffFloor = summitCenter.y - 42;
    h = h * (1 - dropT) + cliffFloor * dropT;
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

let cachedSummitLayout: SummitLayout | null = null;

export function getSummitLayout(): SummitLayout {
  if (cachedSummitLayout) return cachedSummitLayout;
  const parkNode = sampleRoadByS(SUMMIT_PARKING_S);
  const markerNode = sampleRoadByS(680);
  const rx = parkNode.tz;
  const rz = -parkNode.tx;
  const summitY = groundHeightAt(parkNode.x, parkNode.z);

  // Chaya Kada sits on the right side of the flat summit plateau facing the parking apron & viewpoint
  const shopX = parkNode.x + rx * 9.2;
  const shopZ = parkNode.z + rz * 9.2;
  const shopYaw = Math.atan2(-rx, -rz);
  const counterX = shopX - rx * 2.2;
  const counterZ = shopZ - rz * 2.2;

  // Viewpoint bench overlooking the mist sea on the far left edge
  const benchX = parkNode.x - rx * 5.8 + parkNode.tx * 11.2;
  const benchZ = parkNode.z - rz * 5.8 + parkNode.tz * 11.2;

  // Campfire sits warmly between parking and the Chaya Kada benches
  const fireX = parkNode.x + rx * 5.0 - parkNode.tx * 6.5;
  const fireZ = parkNode.z + rz * 5.0 - parkNode.tz * 6.5;

  cachedSummitLayout = {
    parking: { x: parkNode.x, y: summitY, z: parkNode.z, heading: Math.atan2(parkNode.tx, parkNode.tz) },
    markerBoard: {
      x: markerNode.x + markerNode.tz * 4.4,
      y: groundHeightAt(markerNode.x + markerNode.tz * 4.4, markerNode.z - markerNode.tx * 4.4),
      z: markerNode.z - markerNode.tx * 4.4,
      yaw: Math.atan2(-markerNode.tx, -markerNode.tz),
    },
    teaShop: {
      x: shopX,
      y: summitY,
      z: shopZ,
      yaw: shopYaw,
      counterX,
      counterZ,
    },
    bench: {
      x: benchX,
      y: summitY,
      z: benchZ,
      yaw: Math.atan2(parkNode.tx, parkNode.tz),
    },
    campfire: {
      x: fireX,
      y: summitY,
      z: fireZ,
    },
    viewpointEdge: {
      x: parkNode.x,
      y: summitY,
      z: SUMMIT_VIEWPOINT_S + 1.5,
      yaw: 0,
    },
    temple: {
      x: parkNode.x - 68,
      y: groundHeightAt(parkNode.x - 68, parkNode.z - 52),
      z: parkNode.z - 52,
    },
    waterfall: {
      x: parkNode.x - 28,
      y: summitY - 11,
      z: SUMMIT_VIEWPOINT_S - 6,
      dirX: 0.72,
      dirZ: 0.69,
    },
    mistSeaY: summitY - 16.5,
    summitY,
  };
  return cachedSummitLayout;
}

/**
 * Exact rendered surface elevation at (x, z) including road ribbon lift (+0.095m tar / +0.085m mud
 * with smooth edge taper matching worldBuilder.ts buildRoadRibbon) and embedded climbable boulders.
 * Shared across vehicle tyres, suspension contact, contact shadow, and walking driver feet.
 */
export function surfaceHeightAt(x: number, z: number): number {
  const baseH = groundHeightAt(x, z);
  const boulder = sampleBoulderLiftAt(x, z);
  const road = getRoadInfo(x, z);
  let ribbonLift = 0;
  const isMud = road.mudFactor > 0.35;
  const halfW = road.halfWidth + (isMud ? 0.62 : 0.25);
  if (road.distance <= halfW) {
    const uNorm = Math.min(1, road.distance / Math.max(0.5, halfW));
    const edgeDip = Math.pow(uNorm, 6) * -0.04;
    const baseLift = isMud ? 0.085 : 0.095;
    ribbonLift = Math.max(0, baseLift + edgeDip);
  }
  return baseH + ribbonLift + boulder;
}

