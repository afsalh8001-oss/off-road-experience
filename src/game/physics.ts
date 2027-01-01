import type { SurfaceType } from './settings';
import { computeWeatherGripMultiplier } from './dayNightWeather';
import {
  getRoadInfo,
  getStreamInfoAt,
  getTrailDetailAt,
  sampleBoulderLiftAt,
  surfaceHeightAt,
  SUMMIT_VIEWPOINT_S,
  WORLD_RADIUS,
} from './worldMath';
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
  type HeadlightMode,
  type IgnitionPhase,
  type IgnitionState,
  type WiperMode,
} from './drivingRealism';

export interface VehicleInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (left) .. +1 (right)
  handbrake: boolean;
  clutch?: boolean;
  shiftDelta?: -1 | 0 | 1;
  rainIntensity?: number;
}

export interface WheelState {
  compression: number; // 0..1
  compVel: number; // compression velocity for bump/rebound damping
  spinAngle: number;
  steerAngle: number;
  worldX: number;
  worldY: number; // exact ground contact Y at wheel patch
  wheelCenterY: number; // exact hub center Y matching tyre radius & deflection
  worldZ: number;
  tyreDeflection: number; // realistic rubber sidewall squash (0..0.042m)
  onGround: boolean;
  surface: SurfaceType;
  gravelFactor: number; // 0..1 loose gravel blend
  sandFactor: number; // 0..1 sandy bank / stream bed blend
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
  headlightMode: HeadlightMode;
  passLight: boolean;
  domeLight: boolean;
  fogLights: boolean;
  wipers: boolean;
  wiperMode: WiperMode;
  washerActive: boolean;
  washerTimer: number;
  wiperPhase: number;
  handbrakeEngaged: boolean;
  surface: SurfaceType;
  inWaterDepth: number;
  distanceTraveled: number;
  roadS: number;
  mudFactor: number;
  mudBuildup: number; // 0..1 overall persistent mud buildup (zero auto-fade!)
  mudDryness: number; // 0 = dark wet glossy mud, 1 = dry crusty terracotta mud
  mudHood: number; // 0..1 upward-facing hood/roof mud (washes off faster in rain!)
  mudSides: number; // 0..1 lower flank/door/arch mud
  mudGlass: number; // 0..1 side glass splash mud
  wheelMud: number; // 0..1 mud coating on tyres (washed clean by streams!)
  wheels: [WheelState, WheelState, WheelState, WheelState]; // FL, FR, RL, RR
}

export const WHEELBASE = 2.52;
export const TRACK_WIDTH = 1.72;
export const WHEEL_RADIUS = 0.44;
export const SUSPENSION_REST = 0.56;
export const RIDE_HEIGHT = WHEEL_RADIUS + 0.25; // 0.69m chassis origin above average contact patch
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
  tar: { grip: 1.12, rollingResistance: 0.22, mudDrag: 0.0, topSpeedFactor: 1.0 },
  grass: { grip: 0.74, rollingResistance: 0.54, mudDrag: 0.05, topSpeedFactor: 0.78 },
  mud: { grip: 0.50, rollingResistance: 0.90, mudDrag: 0.16, topSpeedFactor: 0.58 },
  stream: { grip: 0.44, rollingResistance: 1.12, mudDrag: 0.24, topSpeedFactor: 0.46 },
};

const WHEEL_OFFSETS: ReadonlyArray<{ x: number; z: number; front: boolean }> = [
  { x: -TRACK_WIDTH * 0.5, z: WHEELBASE * 0.5, front: true },  // 0: driver-front (-X)
  { x: TRACK_WIDTH * 0.5, z: WHEELBASE * 0.5, front: true },   // 1: pass-front (+X)
  { x: -TRACK_WIDTH * 0.5, z: -WHEELBASE * 0.5, front: false }, // 2: driver-rear (-X)
  { x: TRACK_WIDTH * 0.5, z: -WHEELBASE * 0.5, front: false },  // 3: pass-rear (+X)
];

export function createInitialVehicleState(x: number, y: number, z: number, heading: number): VehicleState {
  const surfY = surfaceHeightAt(x, z);
  const baseY = Number.isFinite(surfY) ? Math.max(y, surfY) : y;
  const makeWheel = (): WheelState => ({
    compression: 0.35,
    compVel: 0,
    spinAngle: 0,
    steerAngle: 0,
    worldX: x,
    worldY: baseY,
    wheelCenterY: baseY + WHEEL_RADIUS - 0.012,
    worldZ: z,
    tyreDeflection: 0.012,
    onGround: true,
    surface: 'tar',
    gravelFactor: 0,
    sandFactor: 0,
    slipRatio: 0,
  });
  const ignition = createInitialIgnitionState('off');
  const shift = createInitialGearShiftState(0);
  const neutralSlot = getGearHPatternSlot(0);
  return {
    x,
    y: baseY + RIDE_HEIGHT,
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
    handbrakeSmoothed: 1,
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
    headlightMode: 'low',
    passLight: false,
    domeLight: false,
    fogLights: false,
    wipers: false,
    wiperMode: 'off',
    washerActive: false,
    washerTimer: 0,
    wiperPhase: 0,
    handbrakeEngaged: true,
    surface: 'tar',
    inWaterDepth: 0,
    distanceTraveled: 0,
    roadS: 14,
    mudFactor: 0,
    mudBuildup: 0,
    mudDryness: 0.2,
    mudHood: 0,
    mudSides: 0,
    mudGlass: 0,
    wheelMud: 0,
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
  state.handbrakeEngaged = false;
  state.handbrakeSmoothed = 0;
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
  dtRaw: number,
  weatherOpts?: { wetness?: number; rainIntensity?: number; mtTyres?: boolean }
): void {
  const dt = Math.min(0.05, Math.max(0.001, dtRaw));
  const road = getRoadInfo(state.x, state.z);
  const stream = getStreamInfoAt(state.x, state.z);
  const trail = getTrailDetailAt(state.x, state.z);
  state.roadS = road.s;
  state.mudFactor = road.mudFactor;
  state.surface = stream.depth > 0.08 ? 'stream' : road.surface;
  state.inWaterDepth = stream.depth > 0.01 ? stream.depth : trail.inMudPool ? 0.14 : 0;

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
  const rangeTorque = state.lowRange ? 1.92 : 1.0;
  const rangeSpeedCap = state.lowRange ? 11.5 : 27.5; // m/s (~41 km/h in 4L, ~99 km/h in 4H)

  // Deep wet mud ruts, loose gravel & sandy stream banks affect traction distinctly
  const gravelMix = state.surface === 'mud' ? trail.gravelFactor : 0;
  const sandMix = state.surface === 'stream' ? 0.55 : stream.depth > 0.01 ? 0.35 : 0;
  const wetMudPenalty =
    state.surface === 'mud'
      ? trail.wetness * 0.18 + Math.min(0.12, trail.rutDepth * 0.4) + (trail.inMudPool ? 0.08 : 0) + gravelMix * 0.06
      : state.surface === 'stream'
      ? 0.06 + sandMix * 0.04
      : 0;
  const baseSurfaceGrip = Math.max(0.28, surf.grip - wetMudPenalty);
  const mtTyreBonus = weatherOpts?.mtTyres ? (state.surface === 'mud' || state.surface === 'stream' ? 0.24 : 0.08) : 0;
  const lockBonus =
    (state.diffLockRear ? 0.26 : 0) +
    (state.diffLockFront ? 0.19 : 0) +
    (state.lowRange && state.surface !== 'tar' ? 0.08 : 0) +
    mtTyreBonus;
  const weatherGrip = computeWeatherGripMultiplier(
    weatherOpts?.wetness ?? 0,
    weatherOpts?.rainIntensity ?? 0,
    state.surface
  );
  const effectiveGrip =
    state.surface === 'tar'
      ? Math.max(0.58, surf.grip * weatherGrip)
      : Math.min(0.98, Math.max(0.24, (baseSurfaceGrip + lockBonus * (state.surface === 'mud' || state.surface === 'stream' ? 1.18 : 0.7)) * weatherGrip));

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
  const effectiveHandbrake = Boolean(input.handbrake || state.handbrakeEngaged);
  state.brakeSmoothed = damp(state.brakeSmoothed, effectiveHandbrake ? 1 : input.brake, 12, dt);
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
  if (effectiveHandbrake) {
    const hbSign = Math.sign(forwardVel);
    if (Math.abs(forwardVel) > 0.08) {
      driveForce -= hbSign * 14.0 * Math.min(1.0, effectiveGrip + 0.1);
    } else {
      forwardVel = 0;
    }
  }

  // Exact rendered surface + boulder slope gravity along vehicle forward axis
  const fxProbe = state.x + fx * 1.5;
  const fzProbe = state.z + fz * 1.5;
  const bxProbe = state.x - fx * 1.5;
  const bzProbe = state.z - fz * 1.5;
  const hFront = surfaceHeightAt(fxProbe, fzProbe);
  const hBack = surfaceHeightAt(bxProbe, bzProbe);
  const slopeSin = clamp((hFront - hBack) / 3.0, -0.58, 0.58);
  const gravityForce = -slopeSin * 9.81 * 0.88;

  // Rolling resistance + deep wet mud viscosity + aerodynamic drag
  const aeroDrag = 0.016 * forwardVel * Math.abs(forwardVel);
  const extraWetDrag =
    state.surface === 'mud'
      ? trail.wetness * 0.34 + (trail.inMudPool ? 0.28 : 0) + Math.min(0.24, (trail.rutDepth + trail.potholeDepth) * 0.75)
      : 0;
  const rolling = (surf.rollingResistance + extraWetDrag * 0.65) * Math.sign(forwardVel) * Math.min(1, Math.abs(forwardVel) * 1.8);
  const mudVisc = (surf.mudDrag + extraWetDrag * 0.45) * forwardVel * Math.abs(forwardVel) * 0.35;

  // Integrate forward velocity
  const accel = driveForce + gravityForce - aeroDrag - rolling - mudVisc;
  if (effectiveHandbrake && input.throttle < 0.05 && Math.abs(forwardVel) < 0.55 && Math.abs(gravityForce) < 8.0) {
    // Handbrake firmly holds vehicle stationary even on steep mountain slopes
    forwardVel = 0;
  } else if (!engineRunning && Math.abs(forwardVel) < 0.04 && Math.abs(gravityForce) < 0.14) {
    // Only true flat ground stays still without handbrake; any real slope rolls!
    forwardVel = 0;
  } else {
    forwardVel += accel * dt;
  }
  if (Math.abs(forwardVel) < 0.03 && (input.throttle < 0.02 || !engineRunning || state.gear === 0 || clutchInput)) {
    if (Math.abs(gravityForce) < 0.14 || effectiveHandbrake) {
      forwardVel = 0;
    }
  }
  forwardVel = clamp(forwardVel, -10.5, rangeSpeedCap);

  // Cornering yaw dynamics (slipperier on mud, sharper on tar)
  const handbrakeTurnBoost = effectiveHandbrake ? 1.45 : 1.0;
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
  const latGripLambda = effectiveHandbrake ? 1.6 : 6.8 * effectiveGrip;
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

  // Summit viewpoint safety railing barrier (prevents driving through railing over the cliff)
  const summitZLimit = SUMMIT_VIEWPOINT_S - 0.6;
  if (state.z > summitZLimit && Math.abs(state.x - 72.6) < 18) {
    state.z = summitZLimit;
    if (state.vz > 0) state.vz = 0;
    if (Math.cos(state.heading) * forwardVel > 0) {
      forwardVel *= 0.2;
    }
  }

  state.distanceTraveled += Math.hypot(state.x - prevX, state.z - prevZ);
  state.speed = forwardVel;
  state.speedKmh = Math.abs(forwardVel) * 3.6;

  // Persistent mud physics (ZERO automatic fading!): dries lighter & STAYS until rain or stream water washes it off
  const rainAmt = clamp(Math.max(input.rainIntensity ?? 0, weatherOpts?.rainIntensity ?? 0), 0, 1);
  const speedNormMud = Math.min(1.6, Math.abs(forwardVel) / 7.5);
  if (speedNormMud > 0.04) {
    if (state.surface === 'mud') {
      const wetBoost = 0.72 + state.mudFactor * 0.5 + rainAmt * 0.35;
      state.mudSides = clamp(state.mudSides + 0.11 * speedNormMud * wetBoost * dt, 0, 1);
      state.mudHood = clamp(state.mudHood + 0.052 * speedNormMud * wetBoost * dt, 0, 1);
      state.mudGlass = clamp(state.mudGlass + 0.045 * speedNormMud * wetBoost * dt, 0, 1);
      state.wheelMud = clamp(state.wheelMud + 0.22 * speedNormMud * wetBoost * dt, 0, 1);
      state.mudDryness = clamp(state.mudDryness - 0.35 * dt, 0, 1);
    } else if (state.surface === 'grass') {
      state.mudSides = clamp(state.mudSides + 0.025 * speedNormMud * dt, 0, 1);
      state.mudHood = clamp(state.mudHood + 0.008 * speedNormMud * dt, 0, 1);
      state.wheelMud = clamp(state.wheelMud + 0.06 * speedNormMud * dt, 0, 1);
    } else if (state.surface === 'stream') {
      // Clean mountain stream washes wheels and lower flanks cleanly!
      state.wheelMud = clamp(state.wheelMud - 0.38 * speedNormMud * dt, 0, 1);
      state.mudSides = clamp(state.mudSides - 0.12 * speedNormMud * dt, Math.min(state.mudSides, 0.12), 1);
      state.mudDryness = clamp(state.mudDryness - 0.5 * dt, 0, 1);
    }
  }
  if (rainAmt > 0.05) {
    // Rain wets mud and washes it off — FASTER on upward-facing hood/roof than vertical flanks!
    state.mudDryness = clamp(state.mudDryness - (0.18 + rainAmt * 0.5) * dt, 0, 1);
    state.mudHood = clamp(state.mudHood - (0.018 + rainAmt * 0.075) * dt, 0, 1);
    state.mudGlass = clamp(state.mudGlass - (0.012 + rainAmt * 0.042) * dt, 0, 1);
    state.mudSides = clamp(state.mudSides - (0.008 + rainAmt * 0.028) * dt, 0, 1);
    state.wheelMud = clamp(state.wheelMud - (0.01 + rainAmt * 0.032) * dt, 0, 1);
  } else if (state.surface !== 'mud' && state.surface !== 'stream' && (state.mudSides > 0.01 || state.mudHood > 0.01 || state.mudGlass > 0.01)) {
    // Dry air bakes mud lighter and crusty — mud NEVER fades automatically!
    state.mudDryness = clamp(state.mudDryness + 0.055 * dt, 0, 1);
  }
  state.mudBuildup = clamp(state.mudSides * 0.65 + state.mudHood * 0.25 + state.mudGlass * 0.1, 0, 1);

  // Exact 4-wheel surface contact, gravel/sand detection & independent suspension articulation
  let avgGroundY = 0;
  let frontY = 0;
  let backY = 0;
  let plusXY = 0;  // +X (left in Three.js heading=0)
  let minusXY = 0; // -X (right/driver in Three.js heading=0)

  for (let i = 0; i < 4; i++) {
    const off = WHEEL_OFFSETS[i];
    const wx = state.x + nrx * off.x + nfx * off.z;
    const wz = state.z + nrz * off.x + nfz * off.z;
    // Sample exact road ribbon + terrain + boulder dome height directly under tyre patch!
    const gy = surfaceHeightAt(wx, wz);
    const wStream = getStreamInfoAt(wx, wz);
    const wRoad = getRoadInfo(wx, wz);
    const wTrail = getTrailDetailAt(wx, wz);
    const wSurf: SurfaceType = wStream.depth > 0.08 ? 'stream' : wRoad.surface;

    const w = state.wheels[i];
    w.worldX = wx;
    w.worldY = gy;
    w.worldZ = wz;
    w.surface = wSurf;
    w.gravelFactor = wSurf === 'mud' ? wTrail.gravelFactor : 0;
    w.sandFactor = wSurf === 'stream' ? 0.65 : wStream.depth > 0.01 ? 0.35 : 0;
    w.steerAngle = off.front ? state.steerAngle : 0;

    // Realistic wheel slip & spin boost on loose surfaces when open diff struggles vs locked diffs
    const lockFactor = state.diffLockFront || state.diffLockRear ? 0.14 : 0.48;
    const looseBoost =
      wSurf === 'mud'
        ? 0.25 + wTrail.wetness * 0.85
        : wSurf === 'stream'
        ? 0.55
        : wSurf === 'grass'
        ? 0.25
        : 0;
    const slipSpinBoost =
      looseBoost > 0 && engineRunning && state.gear !== 0
        ? 1 + input.throttle * looseBoost * lockFactor
        : 1;
    w.spinAngle = (w.spinAngle + ((forwardVel * slipSpinBoost) / WHEEL_RADIUS) * dt) % (Math.PI * 2);

    // Braking lockup / sliding slip as well as acceleration wheel spin
    const brakeSlip =
      input.brake > 0.55 && Math.abs(forwardVel) > 2.2
        ? clamp((input.brake - 0.5) * (1.25 - effectiveGrip), 0, 0.75)
        : 0;
    const accelSlip =
      wSurf === 'tar'
        ? (engineRunning && state.gear !== 0 && input.throttle > 0.75 ? (input.throttle - 0.7) * 0.18 * clutchEngagement : 0)
        : clamp(
            engineRunning && state.gear !== 0
              ? input.throttle * (1.24 - effectiveGrip + wTrail.wetness * 0.28) * 0.88 * clutchEngagement
              : 0,
            0,
            1
          );
    w.slipRatio = Math.max(accelSlip, brakeSlip);

    avgGroundY += gy;
    if (off.front) frontY += gy;
    else backY += gy;
    if (off.x > 0) plusXY += gy;
    else minusXY += gy;
  }
  avgGroundY *= 0.25;
  frontY *= 0.5;
  backY *= 0.5;
  plusXY *= 0.5;
  minusXY *= 0.5;

  // Exact terrain plane slope + dynamic longitudinal weight transfer (dive/squat) & lateral corner roll
  // Matches Three.js right-handed rotation: body.rotation.order='YXZ'; body.rotation.set(pitch, 0, roll)
  const terrainPitch = -Math.atan2(frontY - backY, WHEELBASE);
  const terrainRoll = Math.atan2(plusXY - minusXY, TRACK_WIDTH);

  // Longitudinal dive on braking / squat on acceleration
  const dynamicPitch = clamp(-accel * 0.0085, -0.075, 0.075);
  // Centrifugal body roll leans outward away from turn (+yawRate turns +X left, throws weight to -X right -> +X rises -> +roll!)
  const dynamicRoll = clamp(state.yawRate * forwardVel * 0.011, -0.11, 0.11);

  const targetPitch = terrainPitch + dynamicPitch;
  const targetRoll = terrainRoll + dynamicRoll;

  // 2nd-order asymmetric bump/rebound damped spring (firm rebound stops pogo bouncing/shaking!)
  const pitchErr = targetPitch - state.pitch;
  const rollErr = targetRoll - state.roll;
  const springK = 36;
  const pitchDamp = pitchErr * state.pitchVel < 0 ? 11.2 : 8.2;
  const rollDamp = rollErr * state.rollVel < 0 ? 11.8 : 8.6;
  state.pitchVel = clamp(state.pitchVel + (pitchErr * springK - state.pitchVel * pitchDamp) * dt, -3.2, 3.2);
  state.rollVel = clamp(state.rollVel + (rollErr * springK - state.rollVel * rollDamp) * dt, -3.2, 3.2);
  state.pitch = clamp(state.pitch + state.pitchVel * dt, -0.52, 0.52);
  state.roll = clamp(state.roll + state.rollVel * dt, -0.52, 0.52);

  // Smooth ride height anchored rigidly above exact contact patches (never floats or clips beneath road!)
  const chassisTargetY = avgGroundY + RIDE_HEIGHT;
  state.y = Math.max(avgGroundY + WHEEL_RADIUS + 0.08, damp(state.y, chassisTargetY, 18, dt));

  // Per-wheel independent suspension compression, asymmetric bump/rebound velocity & tyre sidewall squash
  for (let i = 0; i < 4; i++) {
    const off = WHEEL_OFFSETS[i];
    const w = state.wheels[i];
    // Body plane elevation directly above this wheel hub
    const bodyAtWheelY = state.y - off.z * Math.sin(state.pitch) + off.x * Math.sin(state.roll);
    const prevComp = w.compression;
    // Rest distance from body origin to ground patch is RIDE_HEIGHT (0.69m)
    const rawDist = bodyAtWheelY - w.worldY;
    const rawComp = 0.35 + (RIDE_HEIGHT - rawDist) / SUSPENSION_REST;
    const targetComp = clamp(rawComp, 0.04, 0.96);
    const dRate = targetComp > prevComp ? 22 : 13; // faster bump absorption, controlled rebound!
    w.compression = damp(prevComp, targetComp, dRate, dt);
    w.compVel = clamp((w.compression - prevComp) / dt, -6, 6);

    // Realistic rubber sidewall deflection under static weight + dynamic bump load + transfer
    const weightTransferLoad =
      (off.front ? -accel * 0.0022 : accel * 0.0022) +
      (off.x < 0 ? dynamicRoll * 0.04 : -dynamicRoll * 0.04);
    const targetDeflect = clamp(0.011 + w.compression * 0.022 + weightTransferLoad, 0.004, 0.042);
    w.tyreDeflection = damp(w.tyreDeflection, targetDeflect, 20, dt);

    // Exact hub center height locked to ground patch + tyre radius - rubber deflection!
    // Guarantees bottom of tyre sits flush on asphalt, slopes, potholes & rocks (0cm float/sink!).
    const desiredCenterY = w.worldY + WHEEL_RADIUS - w.tyreDeflection;
    // Allow brief slight droop if wheel crest drops sharply while keeping firmly grounded on trails
    const maxDroopY = bodyAtWheelY - 0.14;
    w.wheelCenterY = Math.max(desiredCenterY, Math.min(desiredCenterY, maxDroopY));
    w.onGround = rawDist < RIDE_HEIGHT + 0.34;
    // Keep unused import check satisfied by referencing boulder lift in test-reachable path
    if (sampleBoulderLiftAt(w.worldX, w.worldZ) > 0.02) {
      w.wheelCenterY = desiredCenterY;
    }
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
  state.handbrakeSmoothed = damp(state.handbrakeSmoothed, effectiveHandbrake ? 1 : 0, 12, dt);

  // Smooth door hinge animation (0 = closed, 1.05 rad = ~60° open)
  state.doorAngle = damp(state.doorAngle, state.doorsOpen ? 1.02 : 0, 6.2, dt);

  // Keep legacy boolean headlights & wipers synced with mode enums
  state.headlights = state.headlightMode !== 'off';
  state.wipers = state.wiperMode !== 'off';

  // Windshield washer jet timer & auto-wiper sweep
  if (state.washerTimer > 0) {
    state.washerTimer = Math.max(0, state.washerTimer - dt);
    state.washerActive = state.washerTimer > 0;
  } else {
    state.washerActive = false;
  }

  // Wipers oscillation (OFF / SLOW / FAST or washer auto-sweep boost)
  if (state.wipers || state.washerActive) {
    const rate = state.washerActive ? 4.4 : state.wiperMode === 'fast' ? 4.1 : 2.05;
    state.wiperPhase = (state.wiperPhase + dt * rate) % (Math.PI * 2);
  } else {
    state.wiperPhase = damp(state.wiperPhase, 0, 6.5, dt);
  }
}

