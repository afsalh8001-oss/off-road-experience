/**
 * Pure, decoupled driving realism systems:
 * - Gradual steering wheel physics (1.5 turns each side lock-to-lock, speed-dependent self-centering & sensitivity)
 * - Ignition key state machine (off / on / cranking / running, needle sweep, warning lamps)
 * - Manual 6-speed + R + N H-pattern gearbox & clutch/hand shift animation timeline
 * - Analytical 2-bone 3D IK solver + hand-over-hand steering wheel rim grip targets
 *
 * Intentionally free of Three.js imports so it can be unit-tested directly with node:test.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// 1. STEERING (1.5 turns lock-to-lock each side = ±540° = ±3π rad)
// ---------------------------------------------------------------------------

export const MAX_STEER_TURNS_EACH_SIDE = 1.5;
export const MAX_STEER_WHEEL_RAD = MAX_STEER_TURNS_EACH_SIDE * Math.PI * 2; // 3π rad (±540°)
export const MAX_ROAD_WHEEL_ANGLE = 0.56; // ~32° max road wheel angle
export const STEER_RATIO = MAX_STEER_WHEEL_RAD / MAX_ROAD_WHEEL_ANGLE; // ~16.83 : 1

export function steerWheelToRoadAngle(steeringWheelAngle: number): number {
  return clamp(steeringWheelAngle / STEER_RATIO, -MAX_ROAD_WHEEL_ANGLE, MAX_ROAD_WHEEL_ANGLE);
}

/**
 * Steps the interior steering wheel angle gradually with:
 * - Limited turn rate (wheel never snaps instantaneously)
 * - Speed-dependent heaviness / reduced sensitivity at highway speeds
 * - Speed-dependent self-centering torque when input is released
 *
 * Note on sign convention (matches physics.ts):
 * - `inputSteer = -1` (left)  -> positive steeringWheelAngle
 * - `inputSteer = +1` (right) -> negative steeringWheelAngle
 */
export function stepSteeringWheel(
  currentWheelRad: number,
  inputSteer: number,
  speedMps: number,
  dt: number
): number {
  const absSpeed = Math.abs(speedMps);
  // Sensitivity tapers smoothly from 1.0 at low speed down to 0.42 at high speed (~30 m/s)
  const highSpeedFactor = clamp(absSpeed / 28, 0, 1);
  const maxReachableRad = MAX_STEER_WHEEL_RAD * (1 - 0.58 * highSpeedFactor);

  // Steering becomes heavier (slower turn-in) as speed climbs
  const baseTurnRate = lerp(6.8, 3.6, highSpeedFactor); // rad/s (~1.08 turns/s stationary, ~0.57 at speed)

  if (Math.abs(inputSteer) > 0.02) {
    const desiredRad = clamp(-inputSteer * maxReachableRad, -MAX_STEER_WHEEL_RAD, MAX_STEER_WHEEL_RAD);
    const delta = desiredRad - currentWheelRad;
    const maxStep = baseTurnRate * Math.max(0.25, Math.abs(inputSteer)) * dt;
    // Slight soft ease near the lock stop or target so the wheel settles smoothly
    const smoothStep = Math.sign(delta) * Math.min(Math.abs(delta), maxStep);
    return clamp(currentWheelRad + smoothStep, -MAX_STEER_WHEEL_RAD, MAX_STEER_WHEEL_RAD);
  }

  // Self-centering depends strongly on vehicle speed (very weak when parked, firm when rolling fast)
  if (absSpeed < 0.35) {
    // Tiny tire-sidewall relax when nearly stationary — stays mostly where you left it
    const relax = Math.min(Math.abs(currentWheelRad), 0.18 * dt);
    return currentWheelRad - Math.sign(currentWheelRad) * relax;
  }

  const returnRate = clamp(0.9 + absSpeed * 0.42, 0.9, 10.5); // rad/s
  // Exponentially eased linear-capped return feels organic and never overshoots zero
  const springPull = Math.abs(currentWheelRad) * clamp(absSpeed * 0.24, 1.1, 5.2);
  const step = Math.min(Math.abs(currentWheelRad), Math.min(returnRate, springPull) * dt);
  return currentWheelRad - Math.sign(currentWheelRad) * step;
}

// ---------------------------------------------------------------------------
// 2. IGNITION KEY STATE MACHINE (key I)
// ---------------------------------------------------------------------------

export type IgnitionPhase = 'off' | 'on' | 'cranking' | 'running';

export const IGNITION_CRANK_HOLD_DELAY = 0.18; // s held before starter engages (shorter tap = ignition ON only)
export const IGNITION_START_DURATION = 1.0;    // s of cranking needed for diesel engine to fire
export const NEEDLE_SWEEP_DURATION = 1.08;     // s for full 0 -> 1 -> 0 dial sweep on ignition ON

export interface IgnitionState {
  phase: IgnitionPhase;
  keyHeld: boolean;
  pressElapsed: number;
  crankTime: number;
  sweepTimer: number; // counts up from 0..NEEDLE_SWEEP_DURATION when active, <0 when idle
  warningLampsOn: boolean;
  keyAngle: number;   // 0 = OFF, 0.55 = ON/RUN, 1.0 = START/CRANK (rad around lock cylinder)
  needleSweep: number; // 0..1 overlay value during gauge self-test sweep
  handBlend: number;  // 0..1 right hand reaching to turn the key
  justStarted: boolean; // edge pulse for audio start sound
  justStopped: boolean; // edge pulse for audio shutdown sound
  startFlareTimer: number; // brief RPM flare right after ignition catches
  /** Internal latch so holding I after auto-start doesn't immediately stop the engine on the same press */
  startedThisHold: boolean;
}

export function createInitialIgnitionState(phase: IgnitionPhase = 'off'): IgnitionState {
  return {
    phase,
    keyHeld: false,
    pressElapsed: 0,
    crankTime: 0,
    sweepTimer: -1,
    warningLampsOn: phase === 'on' || phase === 'cranking',
    keyAngle: phase === 'running' || phase === 'on' ? 0.55 : 0,
    needleSweep: 0,
    handBlend: 0,
    justStarted: false,
    justStopped: false,
    startFlareTimer: 0,
    startedThisHold: false,
  };
}

export function pressIgnitionKey(state: IgnitionState): void {
  if (state.keyHeld) return;
  state.keyHeld = true;
  state.pressElapsed = 0;
  state.startedThisHold = false;

  if (state.phase === 'running') {
    // Tap when running: stop engine, everything off immediately
    state.phase = 'off';
    state.warningLampsOn = false;
    state.sweepTimer = -1;
    state.needleSweep = 0;
    state.crankTime = 0;
    state.startFlareTimer = 0;
    state.justStopped = true;
  } else if (state.phase === 'off') {
    // Initial turn to ON: warning lamps light + analog gauges sweep
    state.phase = 'on';
    state.warningLampsOn = true;
    state.sweepTimer = 0;
    state.crankTime = 0;
  }
}

export function releaseIgnitionKey(state: IgnitionState): void {
  if (!state.keyHeld) return;
  state.keyHeld = false;
  state.pressElapsed = 0;
  state.startedThisHold = false;

  // If starter was released before finishing crank, return key to ON position
  if (state.phase === 'cranking') {
    state.phase = 'on';
    state.crankTime = 0;
    state.warningLampsOn = true;
  }
}

export function stepIgnition(state: IgnitionState, dt: number): void {
  state.justStarted = false;
  state.justStopped = false;

  if (state.keyHeld) {
    state.pressElapsed += dt;

    // While holding I from off/on (not yet started during this hold), engage starter after brief tap window
    if (
      !state.startedThisHold &&
      (state.phase === 'on' || state.phase === 'cranking') &&
      state.pressElapsed >= IGNITION_CRANK_HOLD_DELAY
    ) {
      state.phase = 'cranking';
      state.warningLampsOn = true;
      state.crankTime += dt;
      if (state.crankTime >= IGNITION_START_DURATION) {
        state.phase = 'running';
        state.warningLampsOn = false;
        state.crankTime = 0;
        state.startedThisHold = true;
        state.justStarted = true;
        state.startFlareTimer = 0.65;
        // Finish needle sweep cleanly when engine catches
        state.sweepTimer = -1;
        state.needleSweep = 0;
      }
    }
  }

  // Needle sweep self-test curve (0 -> 1 -> 0 over NEEDLE_SWEEP_DURATION)
  if (state.sweepTimer >= 0) {
    state.sweepTimer += dt;
    const p = state.sweepTimer / NEEDLE_SWEEP_DURATION;
    if (p >= 1) {
      state.sweepTimer = -1;
      state.needleSweep = 0;
    } else {
      // Smooth sine arch peaking sharply at 0.5 then returning cleanly to 0
      state.needleSweep = Math.sin(p * Math.PI);
    }
  } else {
    state.needleSweep = 0;
  }

  if (state.startFlareTimer > 0) {
    state.startFlareTimer = Math.max(0, state.startFlareTimer - dt);
  }

  // Key springs back from START (1.0) to ON/RUN (0.55) once started or released
  const targetKeyAngle =
    state.phase === 'cranking'
      ? 1.0
      : state.phase === 'on' || state.phase === 'running'
      ? 0.55
      : 0.0;
  const keySpeed = state.phase === 'running' && state.startedThisHold ? 16 : 12;
  state.keyAngle += (targetKeyAngle - state.keyAngle) * (1 - Math.exp(-keySpeed * dt));

  // Right hand reaches to the ignition lock while holding the key or finishing the turn
  const wantsHandOnKey =
    (state.keyHeld && !state.startedThisHold) ||
    Math.abs(state.keyAngle - targetKeyAngle) > 0.06;
  const targetHand = wantsHandOnKey ? 1 : 0;
  const handRate = targetHand > state.handBlend ? 11.5 : 8.5;
  state.handBlend += (targetHand - state.handBlend) * (1 - Math.exp(-handRate * dt));
  state.handBlend = clamp(state.handBlend, 0, 1);
}

// ---------------------------------------------------------------------------
// 3. MANUAL 6-SPEED + R + N H-PATTERN GEARBOX & SHIFT TIMELINE
// ---------------------------------------------------------------------------

export const MIN_GEAR = -1; // Reverse
export const MAX_GEAR = 6;  // 6th gear
export const SHIFT_DURATION = 0.62; // seconds: reach (0..0.24) -> H-pattern move (0.24..0.72) -> return (0.72..1.0)

export interface LeverOffsets {
  pitch: number; // + = forward (+Z), - = rear (-Z)
  roll: number;  // - = left (+X), + = right (-X)
}

export function getGearHPatternSlot(gear: number): LeverOffsets {
  switch (gear) {
    case 1:  return { pitch:  0.24, roll: -0.22 };
    case 2:  return { pitch: -0.24, roll: -0.22 };
    case 3:  return { pitch:  0.24, roll: -0.02 };
    case 4:  return { pitch: -0.24, roll: -0.02 };
    case 5:  return { pitch:  0.24, roll:  0.16 };
    case 6:  return { pitch: -0.24, roll:  0.16 };
    case -1: return { pitch:  0.24, roll:  0.30 }; // Reverse (top-right gate matching knob cap)
    default: return { pitch:  0.00, roll:  0.00 }; // Neutral center gate
  }
}

export interface GearShiftState {
  active: boolean;
  progress: number; // 0..1
  fromGear: number;
  toGear: number;
  leverPitch: number;
  leverRoll: number;
  handBlend: number;   // 0..1 (1 = left hand gripping gear knob)
  clutchBlend: number; // 0..1 (auto clutch actuation during shift animation)
  committed: boolean;
}

export function createInitialGearShiftState(initialGear = 0): GearShiftState {
  const slot = getGearHPatternSlot(initialGear);
  return {
    active: false,
    progress: 0,
    fromGear: initialGear,
    toGear: initialGear,
    leverPitch: slot.pitch,
    leverRoll: slot.roll,
    handBlend: 0,
    clutchBlend: 0,
    committed: true,
  };
}

export function requestNextGear(currentGear: number, delta: -1 | 1): number {
  return clamp(currentGear + delta, MIN_GEAR, MAX_GEAR);
}

export function startGearShift(shift: GearShiftState, currentGear: number, targetGear: number): boolean {
  const clamped = clamp(targetGear, MIN_GEAR, MAX_GEAR);
  if (clamped === currentGear && !shift.active) return false;
  if (shift.active && shift.toGear === clamped) return false;

  const wasActive = shift.active;
  shift.active = true;
  shift.progress = 0;
  shift.fromGear = wasActive && shift.committed ? shift.toGear : currentGear;
  shift.toGear = clamped;
  shift.committed = false;
  return true;
}

/**
 * Advances the H-pattern shift animation. Returns the gear that should be active now
 * (commits the new gear halfway through the gate travel).
 */
export function stepGearShift(
  shift: GearShiftState,
  currentGear: number,
  dt: number
): { gear: number; justCommitted: boolean } {
  if (!shift.active) {
    const slot = getGearHPatternSlot(currentGear);
    shift.leverPitch += (slot.pitch - shift.leverPitch) * (1 - Math.exp(-14 * dt));
    shift.leverRoll += (slot.roll - shift.leverRoll) * (1 - Math.exp(-14 * dt));
    shift.handBlend = Math.max(0, shift.handBlend - dt * 6);
    shift.clutchBlend = Math.max(0, shift.clutchBlend - dt * 5);
    return { gear: currentGear, justCommitted: false };
  }

  shift.progress = Math.min(1, shift.progress + dt / SHIFT_DURATION);
  const p = shift.progress;

  // Hand reach envelope: 0 -> 1 (0.00..0.24), hold on knob (0.24..0.72), return 1 -> 0 (0.72..1.00)
  if (p < 0.24) {
    shift.handBlend = smoothstep(0.0, 0.24, p);
  } else if (p < 0.72) {
    shift.handBlend = 1;
  } else {
    shift.handBlend = 1 - smoothstep(0.72, 1.0, p);
  }

  // Clutch pedal envelope: pressed firmly through the lever motion
  if (p < 0.20) {
    shift.clutchBlend = smoothstep(0.0, 0.20, p);
  } else if (p < 0.74) {
    shift.clutchBlend = 1;
  } else {
    shift.clutchBlend = 1 - smoothstep(0.74, 0.96, p);
  }

  // H-pattern lever path between 0.24 and 0.72
  const fromSlot = getGearHPatternSlot(shift.fromGear);
  const toSlot = getGearHPatternSlot(shift.toGear);

  if (p <= 0.24) {
    shift.leverPitch = fromSlot.pitch;
    shift.leverRoll = fromSlot.roll;
  } else if (p < 0.72) {
    const m = (p - 0.24) / (0.72 - 0.24); // 0..1 across H-gate
    if (shift.fromGear === 0) {
      // Neutral -> across rail -> into slot
      if (m < 0.45) {
        const t = smoothstep(0, 0.45, m);
        shift.leverPitch = 0;
        shift.leverRoll = lerp(fromSlot.roll, toSlot.roll, t);
      } else {
        const t = smoothstep(0.45, 1, m);
        shift.leverPitch = lerp(0, toSlot.pitch, t);
        shift.leverRoll = toSlot.roll;
      }
    } else if (shift.toGear === 0) {
      // Slot -> neutral pitch -> center rail
      if (m < 0.5) {
        const t = smoothstep(0, 0.5, m);
        shift.leverPitch = lerp(fromSlot.pitch, 0, t);
        shift.leverRoll = fromSlot.roll;
      } else {
        const t = smoothstep(0.5, 1, m);
        shift.leverPitch = 0;
        shift.leverRoll = lerp(fromSlot.roll, 0, t);
      }
    } else if (Math.abs(fromSlot.roll - toSlot.roll) < 0.03) {
      // Same vertical gate (e.g. 1 <-> 2, 3 <-> 4, 5 <-> 6): straight pull through neutral
      const t = smoothstep(0, 1, m);
      shift.leverPitch = lerp(fromSlot.pitch, toSlot.pitch, t);
      shift.leverRoll = lerp(fromSlot.roll, toSlot.roll, t);
    } else {
      // Cross-gate move (e.g. 2 -> 3, 4 -> 5, 1 -> N -> R): out to neutral -> slide rail -> push into gear
      if (m < 0.34) {
        const t = smoothstep(0, 0.34, m);
        shift.leverPitch = lerp(fromSlot.pitch, 0, t);
        shift.leverRoll = fromSlot.roll;
      } else if (m < 0.66) {
        const t = smoothstep(0.34, 0.66, m);
        shift.leverPitch = 0;
        shift.leverRoll = lerp(fromSlot.roll, toSlot.roll, t);
      } else {
        const t = smoothstep(0.66, 1.0, m);
        shift.leverPitch = lerp(0, toSlot.pitch, t);
        shift.leverRoll = toSlot.roll;
      }
    }
  } else {
    shift.leverPitch = toSlot.pitch;
    shift.leverRoll = toSlot.roll;
  }

  let justCommitted = false;
  let nextGear = currentGear;
  if (!shift.committed && p >= 0.56) {
    shift.committed = true;
    nextGear = shift.toGear;
    justCommitted = true;
  }

  if (p >= 1) {
    shift.active = false;
    shift.handBlend = 0;
    shift.clutchBlend = 0;
    nextGear = shift.toGear;
  }

  return { gear: nextGear, justCommitted };
}

// ---------------------------------------------------------------------------
// 4. ANALYTICAL 2-BONE 3D IK SOLVER & HAND-OVER-HAND STEERING WHEEL GRIPS
// ---------------------------------------------------------------------------

function vSub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function vAdd(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function vScale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

function vDot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function vCross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function vLen(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

function vNorm(a: Vec3, fallback: Vec3 = { x: 0, y: -1, z: 0 }): Vec3 {
  const l = vLen(a);
  if (l < 1e-6) return fallback;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}

export interface TwoBoneIKResult {
  elbow: Vec3;
  hand: Vec3;
}

/**
 * Exact 3D law-of-cosines 2-bone IK solver with safe reach clamping (no NaN ever).
 */
export function solveTwoBoneIK(
  shoulder: Vec3,
  target: Vec3,
  poleHint: Vec3,
  upperLen: number,
  lowerLen: number
): TwoBoneIKResult {
  const toTarget = vSub(target, shoulder);
  const rawDist = vLen(toTarget);
  const minDist = Math.abs(upperLen - lowerLen) + 0.015;
  const maxDist = (upperLen + lowerLen) * 0.992;
  const dist = clamp(rawDist, minDist, maxDist);

  const dir = vNorm(toTarget, { x: 0, y: 0, z: 1 });
  const clampedHand = vAdd(shoulder, vScale(dir, dist));

  // Law of cosines for shoulder-elbow projection along dir
  const cosAngle = clamp(
    (upperLen * upperLen + dist * dist - lowerLen * lowerLen) / (2 * upperLen * dist),
    -1,
    1
  );
  const along = upperLen * cosAngle;
  const perp = Math.sqrt(Math.max(0, upperLen * upperLen - along * along));

  // Build bend plane normal orthogonal to target direction using poleHint
  const toPole = vSub(poleHint, shoulder);
  const poleProj = vSub(toPole, vScale(dir, vDot(toPole, dir)));
  let bendDir = vNorm(poleProj, { x: 0, y: -1, z: 0 });
  if (vLen(poleProj) < 1e-5) {
    bendDir = vNorm(vCross(dir, { x: 0, y: 1, z: 0 }), { x: 1, y: 0, z: 0 });
  }

  const elbow = vAdd(shoulder, vAdd(vScale(dir, along), vScale(bendDir, perp)));
  return { elbow, hand: clampedHand };
}

/**
 * Projects a local point on the steering wheel rim into chassis/body coordinates.
 * Wheel sits at wheelCenter with X-tilt `wheelTiltX` and rotates around local Z by `rotZ = -wheelAngleRad`.
 */
function wheelRimToBody(
  wheelCenter: Vec3,
  wheelTiltX: number,
  rimRadius: number,
  rimAngle: number,
  zOffset: number
): Vec3 {
  const lx = Math.cos(rimAngle) * rimRadius;
  const ly = Math.sin(rimAngle) * rimRadius;
  const lz = zOffset;

  const cx = Math.cos(wheelTiltX);
  const sx = Math.sin(wheelTiltX);
  return {
    x: wheelCenter.x + lx,
    y: wheelCenter.y + ly * cx - lz * sx,
    z: wheelCenter.z + ly * sx + lz * cx,
  };
}

function wrapToRange(angle: number, center: number, halfSpan: number): { wrapped: number; liftFactor: number } {
  const period = halfSpan * 2;
  const diff = angle - center;
  const k = Math.floor((diff + halfSpan) / period);
  const wrapped = angle - k * period;
  // Local normalized phase within the current grip cycle (-1..+1)
  const norm = (wrapped - center) / halfSpan;
  // Lift off rim right around the wrap boundary so hand crosses cleanly over the wheel to re-grip
  const edge = Math.abs(norm);
  const liftFactor = smoothstep(0.76, 1.0, edge);
  return { wrapped, liftFactor };
}

export interface WheelGripTargets {
  left: Vec3;
  right: Vec3;
  leftRimAngle: number;
  rightRimAngle: number;
  leftLifted: number;
  rightLifted: number;
}

/**
 * Computes left (+X side) and right (-X side) hand grip positions on the steering wheel rim.
 * - For normal turns (|angle| <= ~1.25 rad): both hands stay firmly locked to the rim.
 * - For big turns (up to ±540° / ±3π rad): hands release, arc across in front of the wheel,
 *   and re-grip hand-over-hand with staggered phase so at least one hand grips at all times.
 */
export function computeSteeringHandTargets(
  wheelAngleRad: number,
  wheelCenter: Vec3,
  wheelTiltX: number,
  rimRadius: number
): WheelGripTargets {
  // Remember: in RHD body space looking forward (+Z), +X is LEFT (angle 0), -X is RIGHT (angle PI)
  const leftBase = 0.14;           // ~9:30 o'clock on the left side
  const rightBase = Math.PI - 0.14; // ~2:30 o'clock on the right side
  const rotZ = -wheelAngleRad;

  // Staggered half-spans let one hand stay planted while the other crosses over
  const leftCycle = wrapToRange(leftBase + rotZ, leftBase + 0.16, 1.52);
  const rightCycle = wrapToRange(rightBase + rotZ, rightBase - 0.16, 1.52);

  // Pull lifted crossing hand slightly closer to the driver (-Z) and slightly inward so arms cross cleanly without clipping
  const leftRadius = rimRadius * (1 - leftCycle.liftFactor * 0.14);
  const rightRadius = rimRadius * (1 - rightCycle.liftFactor * 0.14);
  const leftZOff = -0.025 - leftCycle.liftFactor * 0.085;
  const rightZOff = -0.025 - rightCycle.liftFactor * 0.045;

  return {
    left: wheelRimToBody(wheelCenter, wheelTiltX, leftRadius, leftCycle.wrapped, leftZOff),
    right: wheelRimToBody(wheelCenter, wheelTiltX, rightRadius, rightCycle.wrapped, rightZOff),
    leftRimAngle: leftCycle.wrapped,
    rightRimAngle: rightCycle.wrapped,
    leftLifted: leftCycle.liftFactor,
    rightLifted: rightCycle.liftFactor,
  };
}

// ---------------------------------------------------------------------------
// 5. GENERALIZED COCKPIT HAND ACTIONS (one hand acts, opposite hand steers)
// ---------------------------------------------------------------------------

export type HeadlightMode = 'off' | 'low' | 'high';

export function cycleHeadlightMode(current: HeadlightMode): HeadlightMode {
  if (current === 'off') return 'low';
  if (current === 'low') return 'high';
  return 'off';
}

export function getEffectiveHeadlightMode(mode: HeadlightMode, passLight: boolean): HeadlightMode {
  return passLight ? 'high' : mode;
}

export type WiperMode = 'off' | 'slow' | 'fast';

/** Cycles windscreen wipers: OFF -> SLOW -> FAST -> OFF. */
export function cycleWiperMode(current: WiperMode): WiperMode {
  if (current === 'off') return 'slow';
  if (current === 'slow') return 'fast';
  return 'off';
}

export interface WiperMudPassResult {
  nextAlpha: number;
  nextSmear: number;
  cleared: boolean;
}

/**
 * Pure wetness-aware wiper pass model for windshield mud splats:
 * - Dry wiping (!washerActive && rainIntensity < 0.08): DOES NOT remove mud; only SMEARS it.
 * - Wet wiping (washerActive || rainIntensity >= 0.08): smears on the first passes, then clears.
 */
export function applyWiperPassToMud(
  alpha: number,
  smear: number,
  washerActive: boolean,
  rainIntensity: number,
  stepDt: number
): WiperMudPassResult {
  const isWet = washerActive || rainIntensity >= 0.08;
  if (!isWet) {
    const nextSmear = clamp(smear + (0.35 + stepDt * 1.4), 0, 1);
    return { nextAlpha: Math.max(0.28, alpha), nextSmear, cleared: false };
  }
  const wetStrength = washerActive ? 1.0 : clamp(0.28 + rainIntensity * 0.72, 0.25, 0.95);
  // First wet pass builds smear streak before subsequent passes dissolve it clean
  const nextSmear = alpha > 0.35 ? clamp(smear + 0.32 * wetStrength, 0, 1) : Math.max(0, smear - (0.55 + stepDt * 2.8) * wetStrength);
  const removal = (washerActive ? 0.56 : 0.24 + rainIntensity * 0.42) * (0.4 + stepDt * 3.0);
  const nextAlpha = Math.max(0, alpha - removal);
  return {
    nextAlpha,
    nextSmear: nextAlpha <= 0.05 ? 0 : nextSmear,
    cleared: nextAlpha <= 0.05,
  };
}

export type HandActionType =
  | 'gear'
  | 'ignition'
  | 'horn'
  | 'lights'
  | 'wipers'
  | 'washer'
  | 'door'
  | 'transfer'
  | 'diff'
  | 'dome'
  | 'handbrake'
  | 'touchscreen';

export type HandSide = 'left' | 'right';

export interface HandActionState {
  type: HandActionType | null;
  hand: HandSide;
  progress: number;
  duration: number;
  blend: number;
  active: boolean;
  held: boolean;
}

const HAND_ACTION_SIDE: Record<HandActionType, HandSide> = {
  gear: 'left',
  wipers: 'left',
  washer: 'left',
  transfer: 'left',
  diff: 'left',
  handbrake: 'left',
  touchscreen: 'left',
  ignition: 'right',
  horn: 'right',
  lights: 'right',
  door: 'right',
  dome: 'right',
};

const HAND_ACTION_DURATION: Record<HandActionType, number> = {
  gear: SHIFT_DURATION,
  ignition: 0.52,
  horn: 0.36,
  lights: 0.44,
  wipers: 0.44,
  washer: 0.46,
  door: 0.54,
  transfer: 0.56,
  diff: 0.46,
  dome: 0.5,
  handbrake: 0.52,
  touchscreen: 0.48,
};

export function getHandForAction(type: HandActionType): HandSide {
  return HAND_ACTION_SIDE[type];
}

export function createInitialHandActionState(): HandActionState {
  return {
    type: null,
    hand: 'left',
    progress: 0,
    duration: 0.45,
    blend: 0,
    active: false,
    held: false,
  };
}

export function startHandAction(state: HandActionState, type: HandActionType, held = false): void {
  state.type = type;
  state.hand = HAND_ACTION_SIDE[type];
  state.duration = HAND_ACTION_DURATION[type];
  state.progress = 0;
  state.active = true;
  state.held = held;
}

export function releaseHandAction(state: HandActionState, type?: HandActionType): void {
  if (type && state.type !== type) return;
  state.held = false;
}

/**
 * Advances a cockpit hand action envelope:
 * reach (0..0.28) -> dwell/press (0.28..0.64) -> return to steering wheel (0.64..1.0).
 * If `held` is true, holds cleanly at blend=1 until released (e.g. holding horn pad on V).
 */
export function stepHandAction(state: HandActionState, dt: number): number {
  if (!state.active) {
    state.blend = Math.max(0, state.blend - dt * 6.5);
    if (state.blend <= 0.001) {
      state.blend = 0;
      state.type = null;
    }
    return state.blend;
  }

  const next = state.progress + dt / Math.max(0.12, state.duration);
  if (state.held && next >= 0.48) {
    state.progress = 0.48;
    state.blend = 1;
    return 1;
  }

  state.progress = Math.min(1, next);
  const p = state.progress;
  if (p < 0.28) {
    state.blend = smoothstep(0.0, 0.28, p);
  } else if (p < 0.64) {
    state.blend = 1;
  } else {
    state.blend = 1 - smoothstep(0.64, 1.0, p);
  }

  if (p >= 1) {
    state.active = false;
    state.held = false;
    state.blend = 0;
    state.type = null;
  }
  return state.blend;
}

// ---------------------------------------------------------------------------
// 6. REVERSE CAMERA DYNAMIC STEERING GUIDE CURVE & PROXIMITY BEEP CADENCE
// ---------------------------------------------------------------------------

export interface ReverseGuideSample {
  /** Normalized horizontal center shift (-1..+1) caused by steering angle */
  centerShift: number;
  /** Half-width of corridor in normalized screen units (0..0.5) */
  halfWidth: number;
  /** Vertical normalized position from bottom (0 = bumper edge, 1 = far) */
  v: number;
}

/**
 * Computes perspective-foreshortened guide corridor point at distance `distM` (0..4.5m)
 * bending smoothly with front road wheel steer angle (rad).
 */
export function computeReverseGuideSample(steerAngleRad: number, distM: number): ReverseGuideSample {
  const d = clamp(distM, 0, 4.5);
  const t = d / 4.5;
  // Perspective curve: near bumper fills lower width, narrows smoothly toward horizon
  const v = Math.pow(t, 0.78);
  const halfWidth = lerp(0.36, 0.14, v);
  // Kinematic curvature offset proportional to steer angle and distance squared
  const centerShift = clamp(-Math.sin(steerAngleRad) * (0.28 * t + 0.56 * t * t), -0.34, 0.34) || 0;
  return { centerShift, halfWidth, v };
}

/**
 * Returns seconds between reverse proximity sensor beeps (0 = silent when clear > 4.6m).
 */
export function computeReverseBeepInterval(distanceM: number): number {
  if (!Number.isFinite(distanceM) || distanceM > 4.6) return 0;
  if (distanceM <= 0.75) return 0.12;
  const t = (distanceM - 0.75) / (4.6 - 0.75);
  return lerp(0.14, 0.92, t * t);
}

