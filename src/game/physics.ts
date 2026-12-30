import type { SurfaceType } from './settings';
import { groundHeightAt, getRoadInfo, getStreamInfoAt, WORLD_RADIUS } from './worldMath';
import {
  MAX_ROAD_WHEEL_ANGLE,
  MAX_STEER_WHEEL_RAD,
  STEER_RATIO,
  createInitialGearShiftState,
  createInitialIgnitionState,
  getGearHPatternSlot,
  pressIgnitionKey,
  releaseIgnitionKey,
  requestNextGear,
  startGearShift,
  stepGearShift,
  stepIgnition,
  stepSteeringWheel,
  steerWheelToRoadAngle,
  type GearShiftState,
  type IgnitionPhase,
  type IgnitionState,
} from './drivingRealism';

export interface VehicleInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (left) .. +1 (right)
  handbrake: boolean;
  clutch?: boolean;
  shiftDelta?: -1 | 0 | 1;
}

export interface WheelState {
  compression: number; // 0..1
  spinAngle: number;
  steerAngle: number;
  worldX: number;
  worldY: number;
  worldZ: number;
  onGround: boolean;
  surface: SurfaceType;
  slipRatio: number;
}

export interface VehicleState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  heading: number; // radians, 0 = +Z, +PI/2 = +X
  yawRate: number;
  pitch: number; // nose up = negative rotX in right-handed
  roll: number;
  pitchVel: number;
  rollVel: number;
  speed: number; // m/s signed along forward axis
  speedKmh: number;
  rpm: number; // 0 when off, ~230 cranking, 780..5150 running
  engineLoad: number; // 0..1 load estimate for diesel audio
  gear: number; // -1 = R, 0 = N, 1..6
  steerAngle: number; // road wheel angle rad (follows steeringWheelAngle / STEER_RATIO)
  steeringWheelAngle: number; // interior wheel rad (±3π = ±540° = 1.5 turns each side)
  throttleSmoothed: number;
  brakeSmoothed: number;
  clutchSmoothed: number;
  clutchHeld: boolean;
  handbrakeSmoothed: number;
  doorsOpen: boolean;
  doorAngle: number;
  gearLeverPitch: number;
  gearLeverRoll: number;
  shift: GearShiftState;
  shiftHandBlend: number;
  shiftActive: boolean;
  shiftCommittedPulse: boolean;
  ignition: IgnitionState;
  ignitionPhase: IgnitionPhase;
  ignitionKeyAngle: number;
  needleSweep: number;
  warningLampsOn: boolean;
  ignitionHandBlend: number;
  ignitionJustStarted: boolean;
  ignitionJustStopped: boolean;
  lowRange: boolean; // false = 4H, true = 4L
  diffLockFront: boolean;
  diffLockRear: boolean;
  headlights: boolean;
  wipers: boolean;
  wiperPhase: number;
  surface: SurfaceType;
  inWaterDepth: number;
  distanceTraveled: number;
  roadS: number;
  mudFactor: number;
  mudBuildup: number; // 0..1 visual off-road mud splash accumulation on lower body
  wheels: [WheelState, WheelState, WheelState, WheelState]; // FL, FR, RL, RR
}

export const WHEELBASE = 2.52;
export const TRACK_WIDTH = 1.72;
export const WHEEL_RADIUS = 0.44;
export const SUSPENSION_REST = 0.56;
export const MAX_STEER_ANGLE = MAX_ROAD_WHEEL_ANGLE; // ~32 deg
export { MAX_STEER_WHEEL_RAD, STEER_RATIO };

const GEAR_RATIOS: Record<number, number> = {
  [-1]: 3.65,
  0: 0,
  1: 3.55,
  2: 2.15,
  3: 1.48,
  4: 1.12,
  5: 0.90,
  6: 0.74,
};

export interface SurfacePhysics {
  grip: number;
  rollingResistance: number;
  mudDrag: number;
  topSpeedFactor: number;
}

export const SURFACE_PHYSICS: Record<SurfaceType, SurfacePhysics> = {
  tar: { grip: 1.08, rollingResistance: 0.24, mudDrag: 0.0, topSpeedFactor: 1.0 },
  grass: { grip: 0.76, rollingResistance: 0.52, mudDrag: 0.04, topSpeedFactor: 0.78 },
  mud: { grip: 0.52, rollingResistance: 0.88, mudDrag: 0.14, topSpeedFactor: 0.58 },
  stream: { grip: 0.46, rollingResistance: 1.08, mudDrag: 0.22, topSpeedFactor: 0.46 },
};

const WHEEL_OFFSETS: ReadonlyArray<{ x: number; z: number; front: boolean }> = [
  { x: -TRACK_WIDTH * 0.5, z: WHEELBASE * 0.5, front: true },  // FL
  { x: TRACK_WIDTH * 0.5, z: WHEELBASE * 0.5, front: true },   // FR
  { x: -TRACK_WIDTH * 0.5, z: -WHEELBASE * 0.5, front: false }, // RL
  { x: TRACK_WIDTH * 0.5, z: -WHEELBASE * 0.5, front: false },  // RR
];

export function createInitialVehicleState(x: number, y: number, z: number, heading: number): VehicleState {
  const makeWheel = (): WheelState => ({
    compression: 0.35,
    spinAngle: 0,
    steerAngle: 0,
    worldX: x,
    worldY: y,
    worldZ: z,
    onGround: true,
    surface: 'tar',
    slipRatio: 0,
  });
  const ignition = createInitialIgnitionState('off');
  const shift = createInitialGearShiftState(0);
  const neutralSlot = getGearHPatternSlot(0);
  return {
    x,
    y: y + WHEEL_RADIUS + 0.25,
    z,
    vx: 0,
    vz: 0,
    heading,
    yawRate: 0,
    pitch: 0,
    roll: 0,
    pitchVel: 0,
    rollVel: 0,
    speed: 0,
    speedKmh: 0,
    rpm: 0,
    engineLoad: 0,
    gear: 0,
    steerAngle: 0,
    steeringWheelAngle: 0,
    throttleSmoothed: 0,
    brakeSmoothed: 0,
    clutchSmoothed: 0,
    clutchHeld: false,
    handbrakeSmoothed: 0,
    doorsOpen: false,
    doorAngle: 0,
    gearLeverPitch: neutralSlot.pitch,
    gearLeverRoll: neutralSlot.roll,
    shift,
    shiftHandBlend: 0,
    shiftActive: false,
    shiftCommittedPulse: false,
    ignition,
    ignitionPhase: ignition.phase,
    ignitionKeyAngle: ignition.keyAngle,
    needleSweep: 0,
    warningLampsOn: false,
    ignitionHandBlend: 0,
    ignitionJustStarted: false,
    ignitionJustStopped: false,
    lowRange: false,
    diffLockFront: false,
    diffLockRear: false,
    headlights: true,
    wipers: false,
    wiperPhase: 0,
    surface: 'tar',
    inWaterDepth: 0,
    distanceTraveled: 0,
    roadS: 14,
    mudFactor: 0,
    mudBuildup: 0,
    wheels: [makeWheel(), makeWheel(), makeWheel(), makeWheel()],
  };
}

export function triggerIgnitionPress(state: VehicleState): void {
  pressIgnitionKey(state.ignition);
  syncIgnitionFields(state);
}

export function triggerIgnitionRelease(state: VehicleState): void {
  releaseIgnitionKey(state.ignition);
  syncIgnitionFields(state);
}

export function requestGearChange(state: VehicleState, delta: -1 | 1): boolean {
  const baseGear = state.shift.active ? state.shift.toGear : state.gear;
  const target = requestNextGear(baseGear, delta);
  if (target === baseGear) return false;
  const started = startGearShift(state.shift, state.gear, target);
  state.shiftActive = state.shift.active;
  return started;
}

export function setVehicleRunningImmediate(state: VehicleState, gear = 1): void {
  state.ignition = createInitialIgnitionState('running');
  state.gear = clamp(gear, -1, 6);
  state.shift = createInitialGearShiftState(state.gear);
  const slot = getGearHPatternSlot(state.gear);
  state.gearLeverPitch = slot.pitch;
  state.gearLeverRoll = slot.roll;
  state.rpm = 780;
  syncIgnitionFields(state);
}

function syncIgnitionFields(state: VehicleState): void {
  state.ignitionPhase = state.ignition.phase;
  state.ignitionKeyAngle = state.ignition.keyAngle;
  state.needleSweep = state.ignition.needleSweep;
  state.warningLampsOn = state.ignition.warningLampsOn;
  state.ignitionHandBlend = state.ignition.handBlend;
  state.ignitionJustStarted = state.ignition.justStarted;
  state.ignitionJustStopped = state.ignition.justStopped;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

export function stepVehiclePhysics(
  state: VehicleState,
  input: VehicleInput,
  dtRaw: number
): void {
  const dt = Math.min(0.05, Math.max(0.001, dtRaw));
  const road = getRoadInfo(state.x, state.z);
  const stream = getStreamInfoAt(state.x, state.z);
  state.roadS = road.s;
  state.mudFactor = road.mudFactor;
  state.surface = stream.depth > 0.08 ? 'stream' : road.surface;
  state.inWaterDepth = stream.depth;

  const surf = SURFACE_PHYSICS[state.surface];

  // 1. Ignition state machine (key I)
  stepIgnition(state.ignition, dt);
  syncIgnitionFields(state);
  const engineRunning = state.ignitionPhase === 'running';

  // 2. Manual 6-speed + R + N H-pattern gearbox shift request & animation
  if (input.shiftDelta === -1 || input.shiftDelta === 1) {
    requestGearChange(state, input.shiftDelta);
  }
  const shiftResult = stepGearShift(state.shift, state.gear, dt);
  state.gear = shiftResult.gear;
  state.shiftCommittedPulse = shiftResult.justCommitted;
  state.gearLeverPitch = state.shift.leverPitch;
  state.gearLeverRoll = state.shift.leverRoll;
  state.shiftHandBlend = state.shift.handBlend;
  state.shiftActive = state.shift.active;

  // Transfer case (4L boosts torque & grip in mud/steep slopes, lowers top speed)
  const rangeTorque = state.lowRange ? 1.85 : 1.0;
  const rangeSpeedCap = state.lowRange ? 11.5 : 27.5; // m/s (~41 km/h in 4L, ~99 km/h in 4H)

  // Diff locks substantially recover traction on mud/grass/stream
  const lockBonus =
    (state.diffLockRear ? 0.22 : 0) + (state.diffLockFront ? 0.16 : 0);
  const effectiveGrip =
    state.surface === 'tar'
      ? surf.grip
      : Math.min(0.95, surf.grip + lockBonus * (state.surface === 'mud' || state.surface === 'stream' ? 1.1 : 0.7));

  // Forward and right unit vectors
  const fx = Math.sin(state.heading);
  const fz = Math.cos(state.heading);
  const rx = Math.cos(state.heading);
  const rz = -Math.sin(state.heading);

  let forwardVel = state.vx * fx + state.vz * fz;
  let lateralVel = state.vx * rx + state.vz * rz;

  // 3. Gradual steering wheel (±1.5 turns each side, speed-dependent self-centering & heaviness)
  // Road wheels strictly follow the steering wheel angle.
  state.steeringWheelAngle = stepSteeringWheel(state.steeringWheelAngle, input.steer, forwardVel, dt);
  state.steerAngle = steerWheelToRoadAngle(state.steeringWheelAngle);

  // Smooth pedal animation values
  const clutchInput = Boolean(input.clutch);
  state.clutchHeld = clutchInput;
  const targetClutch = Math.max(clutchInput ? 1 : 0, state.shift.clutchBlend);
  state.throttleSmoothed = damp(state.throttleSmoothed, input.throttle, 12, dt);
  state.brakeSmoothed = damp(state.brakeSmoothed, input.handbrake ? 1 : input.brake, 12, dt);
  state.clutchSmoothed = damp(state.clutchSmoothed, targetClutch, clutchInput ? 30 : 16, dt);

  // 4. Manual drivetrain drive force (ZERO drive force when engine is off, in Neutral, or clutch depressed)
  const clutchEngagement = clutchInput ? 0 : clamp(1 - state.clutchSmoothed * 1.18, 0, 1);
  const gearRatio = GEAR_RATIOS[state.gear] ?? 0;
  let driveForce = 0;
  let targetLoad = 0;

  // Gear-dependent comfortable speed envelope (per-gear top speed prevents running 1st at 99 km/h)
  const speedScale = state.lowRange ? 0.72 : 1.0;
  const gearMaxSpeedMap: Record<number, number> = {
    [-1]: 8.5 * speedScale,
    0: 0,
    1: 10.5 * speedScale,
    2: 14.8 * speedScale,
    3: 19.2 * speedScale,
    4: 23.0 * speedScale,
    5: 26.0 * speedScale,
    6: 29.0 * speedScale,
  };
  const maxEngineForce = 10.6 * rangeTorque;

  if (engineRunning && state.gear !== 0 && clutchEngagement > 0.02) {
    const absGearMax = Math.min(rangeSpeedCap * surf.topSpeedFactor, gearMaxSpeedMap[state.gear] ?? rangeSpeedCap);
    if (state.gear === -1) {
      // Reverse gear: W (throttle) moves backward, S (brake) slows down
      const revLimiter = clamp(1 - (Math.max(0, -forwardVel) / Math.max(1, absGearMax)) ** 3, 0, 1);
      if (input.throttle > 0.02) {
        driveForce = -input.throttle * 6.8 * rangeTorque * effectiveGrip * revLimiter * clutchEngagement;
        targetLoad = input.throttle * clutchEngagement;
      } else if (forwardVel < -0.15) {
        // Gentle reverse engine braking
        driveForce += 1.2 * clutchEngagement;
      }
    } else {
      // Forward gears 1..6: torque multiplies with lower gear, tapers near gear top speed
      const speedLimiter = clamp(1 - (Math.max(0, forwardVel) / Math.max(1, absGearMax)) ** 3, 0, 1);
      if (forwardVel < -0.25 && input.throttle > 0.05) {
        // Rolling backwards in a forward gear: throttle pushes forward strongly
        driveForce = input.throttle * 11.5 * effectiveGrip * clutchEngagement;
        targetLoad = input.throttle * 0.9;
      } else {
        // High gears lug slightly at very low speed, low gears surge crisply
        const lowSpeedTorque = state.gear <= 2 ? 1.0 : clamp(0.45 + Math.abs(forwardVel) / (state.gear * 2.4), 0.45, 1.0);
        driveForce =
          input.throttle *
          maxEngineForce *
          (0.56 + gearRatio * 0.21) *
          lowSpeedTorque *
          effectiveGrip *
          speedLimiter *
          clutchEngagement;
        targetLoad = input.throttle * clutchEngagement * (0.65 + (1 - speedLimiter) * 0.25 + (state.gear >= 4 ? 0.15 : 0));

        // Mild diesel compression braking when off throttle in gear
        if (input.throttle < 0.04 && forwardVel > 0.4) {
          driveForce -= Math.min(2.6, 0.38 * gearRatio) * clutchEngagement;
        }
      }
    }
  }

  // Service brakes work regardless of engine state
  if (input.brake > 0.05 && Math.abs(forwardVel) > 0.08) {
    driveForce -= Math.sign(forwardVel) * input.brake * 15.5 * Math.min(1.1, effectiveGrip + 0.15);
  }

  // Handbrake drag
  if (input.handbrake) {
    const hbSign = Math.sign(forwardVel);
    if (Math.abs(forwardVel) > 0.08) {
      driveForce -= hbSign * 14.0 * Math.min(1.0, effectiveGrip + 0.1);
    } else {
      forwardVel = 0;
    }
  }

  // Terrain slope gravity component along vehicle forward direction
  const hFront = groundHeightAt(state.x + fx * 1.6, state.z + fz * 1.6);
  const hBack = groundHeightAt(state.x - fx * 1.6, state.z - fz * 1.6);
  const slopeSin = clamp((hFront - hBack) / 3.2, -0.55, 0.55);
  // Keep parked car firmly stationary on slight hills when engine is off and no throttle/brake? No, handbrake or gentle roll hold below threshold
  const gravityForce = -slopeSin * 9.81 * 0.85;

  // Rolling resistance + mud viscosity + aerodynamic drag
  const aeroDrag = 0.016 * forwardVel * Math.abs(forwardVel);
  const rolling = surf.rollingResistance * Math.sign(forwardVel) * Math.min(1, Math.abs(forwardVel) * 1.8);
  const mudVisc = surf.mudDrag * forwardVel * Math.abs(forwardVel) * 0.35;

  // Integrate forward velocity
  const accel = driveForce + gravityForce - aeroDrag - rolling - mudVisc;
  if (!engineRunning && Math.abs(forwardVel) < 0.08 && Math.abs(gravityForce) < 0.55) {
    // Static tyre friction holds vehicle still when engine is off on gentle grades
    forwardVel = 0;
  } else {
    forwardVel += accel * dt;
  }
  if (Math.abs(forwardVel) < 0.04 && (input.throttle < 0.02 || !engineRunning || state.gear === 0 || clutchInput)) {
    if (Math.abs(gravityForce) < 0.65) {
      forwardVel = 0;
    }
  }
  forwardVel = clamp(forwardVel, -10.5, rangeSpeedCap);

  // Cornering yaw dynamics (slipperier on mud, sharper on tar)
  const handbrakeTurnBoost = input.handbrake ? 1.45 : 1.0;
  const targetYawRate =
    Math.abs(forwardVel) > 0.08
      ? (forwardVel / WHEELBASE) * Math.tan(state.steerAngle) * (0.76 + effectiveGrip * 0.28) * handbrakeTurnBoost
      : 0;
  state.yawRate = damp(state.yawRate, targetYawRate, 7.2 * effectiveGrip + 2.5, dt);
  state.heading += state.yawRate * dt;
  // Keep heading bounded for crisp trig precision over long sessions
  if (state.heading > Math.PI) state.heading -= Math.PI * 2;
  else if (state.heading < -Math.PI) state.heading += Math.PI * 2;

  // Lateral grip cancels side slip (allows controlled tail slide in mud / handbrake)
  const latGripLambda = input.handbrake ? 1.6 : 6.8 * effectiveGrip;
  lateralVel = damp(lateralVel, 0, latGripLambda, dt);

  // Recombine world velocity
  const nfx = Math.sin(state.heading);
  const nfz = Math.cos(state.heading);
  const nrx = Math.cos(state.heading);
  const nrz = -Math.sin(state.heading);

  state.vx = nfx * forwardVel + nrx * lateralVel;
  state.vz = nfz * forwardVel + nrz * lateralVel;

  const prevX = state.x;
  const prevZ = state.z;
  state.x += state.vx * dt;
  state.z += state.vz * dt;

  // Soft natural mountain perimeter clamp (never hit an invisible box edge close to roads)
  const radial = Math.hypot(state.x, state.z - 220);
  if (radial > WORLD_RADIUS - 70) {
    const pushBack = (radial - (WORLD_RADIUS - 70)) / radial;
    state.x -= state.x * pushBack * 0.25;
    state.z -= (state.z - 220) * pushBack * 0.25;
    state.vx *= 0.72;
    state.vz *= 0.72;
  }

  state.distanceTraveled += Math.hypot(state.x - prevX, state.z - prevZ);
  state.speed = forwardVel;
  state.speedKmh = Math.abs(forwardVel) * 3.6;

  // Visual off-road mud splash buildup on lower body panels & fenders
  const speedNormMud = Math.min(1.5, Math.abs(forwardVel) / 8.0);
  if (speedNormMud > 0.05) {
    if (state.surface === 'mud') {
      state.mudBuildup = clamp(state.mudBuildup + 0.095 * speedNormMud * dt, 0, 1);
    } else if (state.surface === 'grass') {
      state.mudBuildup = clamp(state.mudBuildup + 0.022 * speedNormMud * dt, 0, 1);
    } else if (state.surface === 'stream') {
      // Stream splashes rinse heavy mud down toward a light wet coat
      state.mudBuildup = clamp(state.mudBuildup - 0.055 * speedNormMud * dt, Math.min(state.mudBuildup, 0.16), 1);
    }
  }

  // Compute wheel heights & suspension compression
  let avgGroundY = 0;
  const frontYAvg = { sum: 0, count: 0 };
  const backYAvg = { sum: 0, count: 0 };
  const leftYAvg = { sum: 0, count: 0 };
  const rightYAvg = { sum: 0, count: 0 };

  for (let i = 0; i < 4; i++) {
    const off = WHEEL_OFFSETS[i];
    const wx = state.x + nrx * off.x + nfx * off.z;
    const wz = state.z + nrz * off.x + nfz * off.z;
    const gy = groundHeightAt(wx, wz);
    const wStream = getStreamInfoAt(wx, wz);
    const wRoad = getRoadInfo(wx, wz);
    const wSurf: SurfaceType = wStream.depth > 0.08 ? 'stream' : wRoad.surface;

    const w = state.wheels[i];
    w.worldX = wx;
    w.worldY = gy;
    w.worldZ = wz;
    w.surface = wSurf;
    w.steerAngle = off.front ? state.steerAngle : 0;
    w.spinAngle = (w.spinAngle + (forwardVel / WHEEL_RADIUS) * dt) % (Math.PI * 2);
    w.slipRatio =
      state.surface === 'tar'
        ? (engineRunning && state.gear !== 0 ? input.throttle * 0.08 * clutchEngagement : 0)
        : clamp(engineRunning && state.gear !== 0 ? input.throttle * (1.15 - effectiveGrip) * 0.85 * clutchEngagement : 0, 0, 1);

    avgGroundY += gy;
    if (off.front) {
      frontYAvg.sum += gy;
      frontYAvg.count++;
    } else {
      backYAvg.sum += gy;
      backYAvg.count++;
    }
    if (off.x < 0) {
      leftYAvg.sum += gy;
      leftYAvg.count++;
    } else {
      rightYAvg.sum += gy;
      rightYAvg.count++;
    }
  }
  avgGroundY *= 0.25;

  // Spring-damper chassis height, pitch & roll (blending terrain angle + dynamic accel squat & corner roll)
  const terrainPitch = -Math.atan2(frontYAvg.sum / frontYAvg.count - backYAvg.sum / backYAvg.count, WHEELBASE);
  const terrainRoll = Math.atan2(leftYAvg.sum / leftYAvg.count - rightYAvg.sum / rightYAvg.count, TRACK_WIDTH);

  const dynamicPitch = clamp(-accel * 0.011, -0.09, 0.09);
  const dynamicRoll = clamp(state.yawRate * forwardVel * 0.012, -0.14, 0.14);

  const targetPitch = terrainPitch + dynamicPitch;
  const targetRoll = terrainRoll + dynamicRoll;

  // 2nd order damped spring for weighty boxy 4x4 suspension feel (clamped to prevent flipping)
  const springK = 38;
  const springD = 7.4;
  state.pitchVel = clamp(state.pitchVel + ((targetPitch - state.pitch) * springK - state.pitchVel * springD) * dt, -4.0, 4.0);
  state.rollVel = clamp(state.rollVel + ((targetRoll - state.roll) * springK - state.rollVel * springD) * dt, -4.0, 4.0);
  state.pitch = clamp(state.pitch + state.pitchVel * dt, -0.55, 0.55);
  state.roll = clamp(state.roll + state.rollVel * dt, -0.55, 0.55);

  // Chassis center height follows ground smoothly and never drops beneath terrain
  const chassisTargetY = avgGroundY + WHEEL_RADIUS + 0.25;
  state.y = Math.max(avgGroundY + WHEEL_RADIUS * 0.65, damp(state.y, chassisTargetY, 16, dt));

  // Per-wheel suspension compression relative to body plane
  for (let i = 0; i < 4; i++) {
    const off = WHEEL_OFFSETS[i];
    const bodyAtWheelY = state.y - off.z * Math.sin(state.pitch) + off.x * Math.sin(state.roll);
    const dist = bodyAtWheelY - state.wheels[i].worldY;
    const rawComp = 1 - (dist - WHEEL_RADIUS * 0.55) / SUSPENSION_REST;
    state.wheels[i].compression = clamp(rawComp, 0.08, 0.96);
    state.wheels[i].onGround = dist < WHEEL_RADIUS + SUSPENSION_REST + 0.25;
  }

  // 5. Realistic diesel RPM & load calculation
  let targetRpm = 0;
  if (state.ignitionPhase === 'cranking') {
    // Starter cranks with rhythmic 4-cylinder compression wobble
    targetRpm = 235 + Math.sin(state.ignition.crankTime * 38) * 52;
    state.rpm = damp(state.rpm, targetRpm, 16, dt);
    state.engineLoad = 0.25;
  } else if (engineRunning) {
    const startFlare = state.ignition.startFlareTimer > 0
      ? Math.sin((state.ignition.startFlareTimer / 0.65) * Math.PI) * 540
      : 0;
    const rangeRpmMult = state.lowRange ? 1.85 : 1.0;
    if (state.gear === 0 || clutchEngagement < 0.15) {
      // Free-rev when in Neutral or clutch fully pressed
      targetRpm = clamp(780 + startFlare + input.throttle * 3850, 780, 4850);
      state.engineLoad = damp(state.engineLoad, input.throttle * 0.35, 10, dt);
    } else {
      const wheelRpm = Math.abs(forwardVel) * 95 * gearRatio * rangeRpmMult;
      const engagedRpm = Math.max(780 + startFlare, wheelRpm + input.throttle * 650);
      const revRpm = 780 + startFlare + input.throttle * 3400;
      targetRpm = clamp(
        engagedRpm * clutchEngagement + revRpm * (1 - clutchEngagement),
        780,
        5150
      );
      state.engineLoad = damp(state.engineLoad, clamp(targetLoad + Math.max(0, slopeSin) * 0.6, 0, 1), 8, dt);
    }
    state.rpm = damp(state.rpm, targetRpm, 10.5, dt);
  } else {
    // Off / Ignition ON without starter: engine spins down smoothly to zero
    state.rpm = damp(state.rpm, 0, 7.5, dt);
    if (state.rpm < 15) state.rpm = 0;
    state.engineLoad = damp(state.engineLoad, 0, 10, dt);
  }

  // Handbrake lever animation
  state.handbrakeSmoothed = damp(state.handbrakeSmoothed, input.handbrake ? 1 : 0, 12, dt);

  // Smooth door hinge animation (0 = closed, 1.05 rad = ~60° open)
  state.doorAngle = damp(state.doorAngle, state.doorsOpen ? 1.02 : 0, 6.2, dt);

  // Wipers oscillation
  if (state.wipers) {
    state.wiperPhase = (state.wiperPhase + dt * 2.55) % (Math.PI * 2);
  } else {
    state.wiperPhase = damp(state.wiperPhase, 0, 6.5, dt);
  }
}

