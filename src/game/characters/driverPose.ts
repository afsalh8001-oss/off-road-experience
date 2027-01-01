/**
 * Pure humanoid skeleton pose & animation solver (zero Three.js imports).
 * Supports idle, walk, sit_drive, sit_bench, enter_vehicle, and exit_vehicle
 * plus per-finger proximal/distal curl kinematics for steering wheel and controls.
 */

export type DriverAnimMode =
  | 'idle'
  | 'walk'
  | 'run'
  | 'jump'
  | 'sit_drive'
  | 'sit_bench'
  | 'enter_vehicle'
  | 'exit_vehicle';

export type HandGripMode = 'wheel' | 'knob' | 'stalk' | 'touch' | 'relaxed';

export interface Vec3Angles {
  x: number;
  y: number;
  z: number;
}

export interface FingerCurlAngles {
  /** Base knuckle flexion (rad, positive curls inward toward palm). */
  mcp: number;
  /** Middle / distal joint flexion (rad, positive curls inward toward palm). */
  pip: number;
  /** Optional lateral spread (rad, thumb/index separation). */
  splay: number;
}

export interface HandFingerPose {
  thumb: FingerCurlAngles;
  index: FingerCurlAngles;
  middle: FingerCurlAngles;
  ring: FingerCurlAngles;
  pinky: FingerCurlAngles;
}

export interface HumanoidPose {
  pelvisOffsetY: number;
  pelvisOffsetX: number;
  pelvisOffsetZ: number;
  pelvis: Vec3Angles;
  spine: Vec3Angles;
  chest: Vec3Angles;
  neck: Vec3Angles;
  head: Vec3Angles;
  leftShoulder: Vec3Angles;
  leftElbow: Vec3Angles;
  leftWrist: Vec3Angles;
  rightShoulder: Vec3Angles;
  rightElbow: Vec3Angles;
  rightWrist: Vec3Angles;
  leftHip: Vec3Angles;
  leftKnee: Vec3Angles;
  leftAnkle: Vec3Angles;
  rightHip: Vec3Angles;
  rightKnee: Vec3Angles;
  rightAnkle: Vec3Angles;
  leftFingers: HandFingerPose;
  rightFingers: HandFingerPose;
  jawOpen: number;
  blinkWeight: number;
}

export interface DriverPoseOptions {
  /** Horizontal walking speed in m/s (0 when standing). */
  walkSpeed?: number;
  /** Steering angle in radians (-1..+1 approx) for subtle driving lean/look. */
  steerAngle?: number;
  /** Brake pedal depression 0..1 for subtle right foot ankle pitch. */
  brake?: number;
  /** Throttle pedal depression 0..1 for subtle right foot ankle pitch. */
  throttle?: number;
  /** Clutch pedal depression 0..1 for subtle left foot ankle pitch. */
  clutch?: number;
  /** Transition progress 0..1 for enter_vehicle / exit_vehicle. */
  transitionProgress?: number;
  /** Vertical jump phase (-1 falling .. 0 apex .. +1 launch) for jump mode. */
  jumpPhase?: number;
  /** Exterior door-handle hand reach weight 0..1 during enter/exit. */
  doorReach?: number;
  /** Finger curl grip preset per hand. */
  leftGrip?: HandGripMode;
  rightGrip?: HandGripMode;
  /** Blending speed lambda for smooth transitions (default 9.5). */
  blendLambda?: number;
}

export interface DriverPoseState {
  phaseTime: number;
  walkCycle: number;
  blinkTimer: number;
  current: HumanoidPose;
  activeMode: DriverAnimMode;
}

function zeroAngles(): Vec3Angles {
  return { x: 0, y: 0, z: 0 };
}

function createFinger(mcp: number, pip: number, splay = 0): FingerCurlAngles {
  return { mcp, pip, splay };
}

function cloneHandPose(h: HandFingerPose): HandFingerPose {
  return {
    thumb: { ...h.thumb },
    index: { ...h.index },
    middle: { ...h.middle },
    ring: { ...h.ring },
    pinky: { ...h.pinky },
  };
}

export function getHandGripPreset(mode: HandGripMode): HandFingerPose {
  switch (mode) {
    case 'wheel':
      // Natural firm wrap around a 23mm steering rim radius
      return {
        thumb: createFinger(0.42, 0.56, 0.34),
        index: createFinger(1.06, 1.18, -0.04),
        middle: createFinger(1.14, 1.24, 0.0),
        ring: createFinger(1.18, 1.28, 0.03),
        pinky: createFinger(1.22, 1.30, 0.06),
      };
    case 'knob':
      // Rounded grasp for gear shifter / transfer / handbrake knob
      return {
        thumb: createFinger(0.55, 0.62, 0.42),
        index: createFinger(0.95, 1.05, -0.08),
        middle: createFinger(1.04, 1.12, -0.02),
        ring: createFinger(1.08, 1.15, 0.04),
        pinky: createFinger(1.12, 1.16, 0.08),
      };
    case 'stalk':
      // Delicate pinch/tap for light & wiper stalks or key bow
      return {
        thumb: createFinger(0.58, 0.42, 0.25),
        index: createFinger(0.72, 0.56, -0.06),
        middle: createFinger(0.84, 0.72, 0.0),
        ring: createFinger(0.96, 0.88, 0.04),
        pinky: createFinger(1.02, 0.92, 0.08),
      };
    case 'touch':
      // Extended index finger pressing touchscreen / dome switch
      return {
        thumb: createFinger(0.28, 0.25, 0.2),
        index: createFinger(0.08, 0.1, -0.04),
        middle: createFinger(0.78, 0.85, 0.0),
        ring: createFinger(0.92, 0.98, 0.04),
        pinky: createFinger(1.0, 1.04, 0.08),
      };
    case 'relaxed':
    default:
      // Natural slightly cascaded human idle hand curl
      return {
        thumb: createFinger(0.18, 0.14, 0.24),
        index: createFinger(0.24, 0.18, -0.04),
        middle: createFinger(0.32, 0.24, 0.0),
        ring: createFinger(0.4, 0.3, 0.03),
        pinky: createFinger(0.48, 0.36, 0.06),
      };
  }
}

export function createNeutralHumanoidPose(): HumanoidPose {
  return {
    pelvisOffsetY: 0,
    pelvisOffsetX: 0,
    pelvisOffsetZ: 0,
    pelvis: zeroAngles(),
    spine: zeroAngles(),
    chest: zeroAngles(),
    neck: zeroAngles(),
    head: zeroAngles(),
    leftShoulder: zeroAngles(),
    leftElbow: zeroAngles(),
    leftWrist: zeroAngles(),
    rightShoulder: zeroAngles(),
    rightElbow: zeroAngles(),
    rightWrist: zeroAngles(),
    leftHip: zeroAngles(),
    leftKnee: zeroAngles(),
    leftAnkle: zeroAngles(),
    rightHip: zeroAngles(),
    rightKnee: zeroAngles(),
    rightAnkle: zeroAngles(),
    leftFingers: getHandGripPreset('relaxed'),
    rightFingers: getHandGripPreset('relaxed'),
    jawOpen: 0.04,
    blinkWeight: 0,
  };
}

export function createInitialDriverPoseState(
  initialMode: DriverAnimMode = 'sit_drive'
): DriverPoseState {
  const pose = computeTargetPose(initialMode, 0, 0, {});
  return {
    phaseTime: 0,
    walkCycle: 0,
    blinkTimer: 2.8,
    current: pose,
    activeMode: initialMode,
  };
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngles(a: Vec3Angles, b: Vec3Angles, t: number): Vec3Angles {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
  };
}

function lerpFinger(a: FingerCurlAngles, b: FingerCurlAngles, t: number): FingerCurlAngles {
  return {
    mcp: lerp(a.mcp, b.mcp, t),
    pip: lerp(a.pip, b.pip, t),
    splay: lerp(a.splay, b.splay, t),
  };
}

function lerpHand(a: HandFingerPose, b: HandFingerPose, t: number): HandFingerPose {
  return {
    thumb: lerpFinger(a.thumb, b.thumb, t),
    index: lerpFinger(a.index, b.index, t),
    middle: lerpFinger(a.middle, b.middle, t),
    ring: lerpFinger(a.ring, b.ring, t),
    pinky: lerpFinger(a.pinky, b.pinky, t),
  };
}

function computeTargetPose(
  mode: DriverAnimMode,
  phaseTime: number,
  walkCycle: number,
  opts: DriverPoseOptions
): HumanoidPose {
  const p = createNeutralHumanoidPose();
  const breath = Math.sin(phaseTime * 1.85);
  const breathSlow = Math.sin(phaseTime * 0.72);
  const leftGrip = opts.leftGrip ?? (mode === 'sit_drive' ? 'wheel' : 'relaxed');
  const rightGrip = opts.rightGrip ?? (mode === 'sit_drive' ? 'wheel' : 'relaxed');
  p.leftFingers = cloneHandPose(getHandGripPreset(leftGrip));
  p.rightFingers = cloneHandPose(getHandGripPreset(rightGrip));

  if (mode === 'idle') {
    p.pelvisOffsetY = breathSlow * 0.008;
    p.pelvis.z = breathSlow * 0.015;
    p.spine.x = 0.02 + breath * 0.01;
    p.chest.x = -0.02 + breath * 0.018;
    p.chest.z = -breathSlow * 0.015;
    p.neck.x = 0.02;
    p.head.y = Math.sin(phaseTime * 0.48) * 0.09;
    p.head.x = Math.sin(phaseTime * 0.65) * 0.025;
    // Arms hanging naturally at sides with slight relaxed outward flare
    p.leftShoulder = { x: 0.06 + breath * 0.01, y: 0, z: 0.16 };
    p.leftElbow = { x: -0.22, y: 0, z: 0 };
    p.rightShoulder = { x: 0.06 + breath * 0.01, y: 0, z: -0.16 };
    p.rightElbow = { x: -0.22, y: 0, z: 0 };
    // Subtle athletic stance
    p.leftHip = { x: -0.02, y: 0.04, z: 0.045 };
    p.leftKnee = { x: 0.04, y: 0, z: 0 };
    p.rightHip = { x: -0.02, y: -0.04, z: -0.045 };
    p.rightKnee = { x: 0.04, y: 0, z: 0 };
    p.jawOpen = 0.04 + Math.max(0, breath) * 0.015;
    return p;
  }

  if (mode === 'walk') {
    const speedFactor = Math.max(0.2, Math.min(1.4, (opts.walkSpeed ?? 3.8) / 3.8));
    const s = Math.sin(walkCycle);
    const c = Math.cos(walkCycle);
    const bob = Math.abs(Math.sin(walkCycle)) * 0.036 * speedFactor;

    p.pelvisOffsetY = bob - 0.015 * speedFactor;
    p.pelvisOffsetX = c * 0.018 * speedFactor;
    p.pelvis = { x: 0.04 * speedFactor, y: s * 0.11 * speedFactor, z: c * 0.04 * speedFactor };
    p.spine = { x: 0.05 * speedFactor, y: -s * 0.07 * speedFactor, z: -c * 0.02 * speedFactor };
    p.chest = { x: 0.03 * speedFactor, y: -s * 0.11 * speedFactor, z: -c * 0.025 * speedFactor };
    p.neck = { x: -0.03 * speedFactor, y: s * 0.05 * speedFactor, z: 0 };
    p.head = { x: -0.02 * speedFactor, y: s * 0.04 * speedFactor, z: 0 };

    // Opposite leg & arm swing (natural human gait)
    const hipSwing = 0.52 * speedFactor;
    p.leftHip = { x: -s * hipSwing, y: 0, z: 0.03 };
    p.rightHip = { x: s * hipSwing, y: 0, z: -0.03 };
    p.leftKnee = { x: Math.max(0.04, Math.sin(walkCycle - 0.7) * 0.68 * speedFactor + 0.18 * speedFactor), y: 0, z: 0 };
    p.rightKnee = { x: Math.max(0.04, Math.sin(walkCycle + Math.PI - 0.7) * 0.68 * speedFactor + 0.18 * speedFactor), y: 0, z: 0 };
    p.leftAnkle = { x: Math.sin(walkCycle + 0.6) * 0.22 * speedFactor, y: 0, z: 0 };
    p.rightAnkle = { x: Math.sin(walkCycle + Math.PI + 0.6) * 0.22 * speedFactor, y: 0, z: 0 };

    const armSwing = 0.44 * speedFactor;
    p.leftShoulder = { x: s * armSwing, y: 0, z: 0.14 };
    p.leftElbow = { x: -0.32 - Math.max(0, -s) * 0.34 * speedFactor, y: 0, z: 0 };
    p.rightShoulder = { x: -s * armSwing, y: 0, z: -0.14 };
    p.rightElbow = { x: -0.32 - Math.max(0, s) * 0.34 * speedFactor, y: 0, z: 0 };
    p.jawOpen = 0.04;
    return p;
  }

  if (mode === 'run') {
    const speedFactor = Math.max(0.5, Math.min(1.45, (opts.walkSpeed ?? 6.8) / 6.8));
    const s = Math.sin(walkCycle);
    const c = Math.cos(walkCycle);
    const flightBob = Math.abs(Math.sin(walkCycle)) * 0.072 * speedFactor;

    p.pelvisOffsetY = flightBob - 0.048 * speedFactor;
    p.pelvisOffsetX = c * 0.022 * speedFactor;
    p.pelvis = { x: 0.14 * speedFactor, y: s * 0.16 * speedFactor, z: c * 0.055 * speedFactor };
    p.spine = { x: 0.14 * speedFactor, y: -s * 0.11 * speedFactor, z: -c * 0.03 * speedFactor };
    p.chest = { x: 0.10 * speedFactor, y: -s * 0.16 * speedFactor, z: -c * 0.035 * speedFactor };
    p.neck = { x: -0.10 * speedFactor, y: s * 0.07 * speedFactor, z: 0 };
    p.head = { x: -0.10 * speedFactor, y: s * 0.06 * speedFactor, z: 0 };

    const hipSwing = 0.86 * speedFactor;
    p.leftHip = { x: -s * hipSwing - 0.12, y: 0, z: 0.025 };
    p.rightHip = { x: s * hipSwing - 0.12, y: 0, z: -0.025 };
    p.leftKnee = { x: Math.max(0.14, Math.sin(walkCycle - 0.85) * 1.15 * speedFactor + 0.56 * speedFactor), y: 0, z: 0 };
    p.rightKnee = { x: Math.max(0.14, Math.sin(walkCycle + Math.PI - 0.85) * 1.15 * speedFactor + 0.56 * speedFactor), y: 0, z: 0 };
    p.leftAnkle = { x: Math.sin(walkCycle + 0.5) * 0.34 * speedFactor, y: 0, z: 0 };
    p.rightAnkle = { x: Math.sin(walkCycle + Math.PI + 0.5) * 0.34 * speedFactor, y: 0, z: 0 };

    const armSwing = 0.82 * speedFactor;
    p.leftShoulder = { x: s * armSwing - 0.08, y: 0, z: 0.18 };
    p.leftElbow = { x: -1.32 - Math.max(0, -s) * 0.28 * speedFactor, y: 0, z: 0 };
    p.rightShoulder = { x: -s * armSwing - 0.08, y: 0, z: -0.18 };
    p.rightElbow = { x: -1.32 - Math.max(0, s) * 0.28 * speedFactor, y: 0, z: 0 };
    p.leftFingers = cloneHandPose(getHandGripPreset('knob'));
    p.rightFingers = cloneHandPose(getHandGripPreset('knob'));
    p.jawOpen = 0.08;
    return p;
  }

  if (mode === 'jump') {
    const jp = Math.max(-1, Math.min(1, opts.jumpPhase ?? 0));
    const lift = Math.max(0, jp);
    const fall = Math.max(0, -jp);
    const apex = 1 - Math.abs(jp);

    p.pelvisOffsetY = 0.04 * lift - 0.03 * fall;
    p.spine = { x: 0.06 * lift + 0.14 * fall + 0.08 * apex, y: 0, z: 0 };
    p.chest = { x: -0.04 * lift + 0.10 * fall, y: 0, z: 0 };
    p.neck = { x: -0.04 * lift - 0.08 * fall, y: 0, z: 0 };
    p.head = { x: -0.06 * lift - 0.04 * fall, y: 0, z: 0 };

    // Athletic split tuck during launch & apex, extending legs down before landing
    p.leftHip = { x: -0.48 * lift - 0.68 * apex - 0.34 * fall, y: 0.06, z: 0.08 };
    p.leftKnee = { x: 0.85 * lift + 1.08 * apex + 0.44 * fall, y: 0, z: 0 };
    p.leftAnkle = { x: 0.28 * lift + 0.08 * apex - 0.22 * fall, y: 0, z: 0 };

    p.rightHip = { x: -0.22 * lift - 0.44 * apex - 0.26 * fall, y: -0.06, z: -0.08 };
    p.rightKnee = { x: 0.48 * lift + 0.88 * apex + 0.36 * fall, y: 0, z: 0 };
    p.rightAnkle = { x: 0.36 * lift + 0.12 * apex - 0.18 * fall, y: 0, z: 0 };

    // Arms sweep up on takeoff and widen for air balance
    p.leftShoulder = { x: -0.68 * lift - 0.34 * apex - 0.24 * fall, y: 0.12, z: 0.38 + 0.24 * fall };
    p.leftElbow = { x: -0.78 + 0.22 * fall, y: 0, z: 0 };
    p.rightShoulder = { x: -0.78 * lift - 0.30 * apex - 0.22 * fall, y: -0.12, z: -0.38 - 0.24 * fall };
    p.rightElbow = { x: -0.74 + 0.22 * fall, y: 0, z: 0 };
    p.jawOpen = 0.06;
    return p;
  }

  if (mode === 'sit_bench') {
    p.pelvisOffsetY = -0.38;
    p.spine.x = -0.04 + breath * 0.01;
    p.chest.x = -0.05 + breath * 0.016;
    p.head.y = Math.sin(phaseTime * 0.35) * 0.14;
    p.head.x = 0.03;
    // Relaxed seated thighs & knees (~90 degrees) with hands resting lightly on knees
    p.leftHip = { x: -1.48, y: 0.12, z: 0.08 };
    p.leftKnee = { x: 1.56, y: 0, z: 0 };
    p.leftAnkle = { x: -0.08, y: 0, z: 0 };
    p.rightHip = { x: -1.48, y: -0.12, z: -0.08 };
    p.rightKnee = { x: 1.56, y: 0, z: 0 };
    p.rightAnkle = { x: -0.08, y: 0, z: 0 };

    p.leftShoulder = { x: -0.52, y: 0.18, z: 0.22 };
    p.leftElbow = { x: -0.78, y: 0, z: 0 };
    p.rightShoulder = { x: -0.52, y: -0.18, z: -0.22 };
    p.rightElbow = { x: -0.78, y: 0, z: 0 };
    p.jawOpen = 0.04;
    return p;
  }

  if (mode === 'sit_drive') {
    const steer = Math.max(-1, Math.min(1, opts.steerAngle ?? 0));
    const throttle = Math.max(0, Math.min(1, opts.throttle ?? 0));
    const brake = Math.max(0, Math.min(1, opts.brake ?? 0));
    const clutch = Math.max(0, Math.min(1, opts.clutch ?? 0));

    p.pelvisOffsetY = 0;
    // Slightly reclined upright off-road driving posture fitting bolstered seat
    p.pelvis.x = -0.08;
    p.spine.x = -0.09 + breath * 0.008;
    p.spine.z = -steer * 0.03;
    p.chest.x = -0.05 + breath * 0.012;
    p.chest.y = steer * 0.045;
    p.neck.x = 0.08;
    p.head.x = 0.06;
    p.head.y = steer * 0.12;
    // Feet positioned toward pedals: left = clutch, right = brake/throttle
    p.leftHip = { x: -1.34 + clutch * 0.08, y: 0.10, z: 0.06 };
    p.leftKnee = { x: 1.02 - clutch * 0.14, y: 0, z: 0 };
    p.leftAnkle = { x: -0.18 + clutch * 0.24, y: 0, z: 0 };

    const rightPedalPush = Math.max(throttle, brake);
    p.rightHip = { x: -1.36 + rightPedalPush * 0.06, y: -0.08 - brake * 0.05, z: -0.06 };
    p.rightKnee = { x: 1.04 - rightPedalPush * 0.12, y: 0, z: 0 };
    p.rightAnkle = { x: -0.20 + rightPedalPush * 0.28, y: 0, z: 0 };

    // Default forward reach angles (overridden smoothly by 2-bone IK inside compact4x4!)
    p.leftShoulder = { x: -0.82, y: 0.16, z: 0.24 };
    p.leftElbow = { x: -0.78, y: 0, z: 0 };
    p.rightShoulder = { x: -0.82, y: -0.16, z: -0.24 };
    p.rightElbow = { x: -0.78, y: 0, z: 0 };
    p.jawOpen = 0.045;
    return p;
  }

  // Multi-phase enter_vehicle / exit_vehicle animation (0..1)
  const rawU = Math.max(0, Math.min(1, opts.transitionProgress ?? 0.5));
  const u = mode === 'exit_vehicle' ? 1 - rawU : rawU; // 0 = standing outside, 1 = seated inside
  const duck = Math.sin(u * Math.PI); // peaks mid-transition under roof doorframe
  const crouchEase = smoothstep(u);
  const legIn = smoothstep(Math.min(1, u * 1.45));
  const legFollow = smoothstep(Math.max(0, (u - 0.35) / 0.65));

  p.pelvisOffsetY = lerp(0, -0.34, crouchEase) - duck * 0.08;
  p.pelvisOffsetX = lerp(0, 0.18, smoothstep(Math.min(1, u * 1.2)));
  p.pelvis.y = lerp(0.55, 0, crouchEase);
  p.spine.x = 0.08 + duck * 0.34;
  p.chest.x = 0.04 + duck * 0.26;
  p.neck.x = duck * 0.18;
  p.head.x = duck * 0.14;

  // Step one leg inside first, then follow with the second leg
  p.leftHip = { x: lerp(-0.25, -1.34, legIn), y: lerp(0.15, 0.10, legIn), z: 0.08 };
  p.leftKnee = { x: lerp(0.42, 1.04, legIn), y: 0, z: 0 };
  p.leftAnkle = { x: lerp(-0.1, -0.18, legIn), y: 0, z: 0 };

  p.rightHip = { x: lerp(-0.08, -1.36, legFollow), y: lerp(-0.1, -0.08, legFollow), z: -0.08 };
  p.rightKnee = { x: lerp(0.16, 1.04, legFollow), y: 0, z: 0 };
  p.rightAnkle = { x: lerp(-0.04, -0.20, legFollow), y: 0, z: 0 };

  // Left hand reaches onto steering wheel / door pillar; right hand grips exterior door handle early then pulls edge
  const doorReach = opts.doorReach ?? Math.sin(Math.min(1, u / 0.42) * Math.PI);
  p.leftShoulder = { x: lerp(-0.22, -0.82, u), y: 0.22, z: 0.26 };
  p.leftElbow = { x: lerp(-0.35, -0.78, u), y: 0, z: 0 };
  p.rightShoulder = {
    x: lerp(-0.48, -0.82, u) - doorReach * 0.42,
    y: -0.26 + doorReach * 0.18,
    z: -0.28 - doorReach * 0.12,
  };
  p.rightElbow = { x: lerp(-0.62, -0.78, u) + doorReach * 0.26, y: 0, z: 0 };
  p.leftFingers = lerpHand(getHandGripPreset('relaxed'), getHandGripPreset('wheel'), crouchEase);
  p.rightFingers = lerpHand(getHandGripPreset('knob'), getHandGripPreset('wheel'), Math.max(0, crouchEase - doorReach * 0.35));
  p.jawOpen = 0.04;
  return p;
}

export function stepDriverPose(
  state: DriverPoseState,
  mode: DriverAnimMode,
  dt: number,
  opts: DriverPoseOptions = {}
): HumanoidPose {
  const safeDt = Math.max(0.001, Math.min(0.1, dt));
  state.phaseTime += safeDt;
  state.activeMode = mode;

  if (mode === 'walk') {
    const speed = Math.max(0.4, opts.walkSpeed ?? 3.8);
    state.walkCycle += safeDt * speed * 1.95;
  } else if (mode === 'run') {
    const speed = Math.max(2.0, opts.walkSpeed ?? 6.8);
    state.walkCycle += safeDt * speed * 1.85;
  }

  // Natural subtle eye blink cycle every ~3.2..4.6s
  state.blinkTimer -= safeDt;
  let blinkWeight = 0;
  if (state.blinkTimer <= 0) {
    const bt = -state.blinkTimer;
    if (bt < 0.075) {
      blinkWeight = bt / 0.075;
    } else if (bt < 0.16) {
      blinkWeight = 1 - (bt - 0.075) / 0.085;
    } else {
      state.blinkTimer = 3.1 + Math.sin(state.phaseTime * 2.13) * 0.7;
    }
  }

  const target = computeTargetPose(mode, state.phaseTime, state.walkCycle, opts);
  target.blinkWeight = blinkWeight;

  const k = 1 - Math.exp(-(opts.blendLambda ?? 9.5) * safeDt);
  const c = state.current;
  c.pelvisOffsetY = lerp(c.pelvisOffsetY, target.pelvisOffsetY, k);
  c.pelvisOffsetX = lerp(c.pelvisOffsetX, target.pelvisOffsetX, k);
  c.pelvisOffsetZ = lerp(c.pelvisOffsetZ, target.pelvisOffsetZ, k);
  c.pelvis = lerpAngles(c.pelvis, target.pelvis, k);
  c.spine = lerpAngles(c.spine, target.spine, k);
  c.chest = lerpAngles(c.chest, target.chest, k);
  c.neck = lerpAngles(c.neck, target.neck, k);
  c.head = lerpAngles(c.head, target.head, k);
  c.leftShoulder = lerpAngles(c.leftShoulder, target.leftShoulder, k);
  c.leftElbow = lerpAngles(c.leftElbow, target.leftElbow, k);
  c.leftWrist = lerpAngles(c.leftWrist, target.leftWrist, k);
  c.rightShoulder = lerpAngles(c.rightShoulder, target.rightShoulder, k);
  c.rightElbow = lerpAngles(c.rightElbow, target.rightElbow, k);
  c.rightWrist = lerpAngles(c.rightWrist, target.rightWrist, k);
  c.leftHip = lerpAngles(c.leftHip, target.leftHip, k);
  c.leftKnee = lerpAngles(c.leftKnee, target.leftKnee, k);
  c.leftAnkle = lerpAngles(c.leftAnkle, target.leftAnkle, k);
  c.rightHip = lerpAngles(c.rightHip, target.rightHip, k);
  c.rightKnee = lerpAngles(c.rightKnee, target.rightKnee, k);
  c.rightAnkle = lerpAngles(c.rightAnkle, target.rightAnkle, k);
  c.leftFingers = lerpHand(c.leftFingers, target.leftFingers, Math.min(1, k * 1.4));
  c.rightFingers = lerpHand(c.rightFingers, target.rightFingers, Math.min(1, k * 1.4));
  c.jawOpen = lerp(c.jawOpen, target.jawOpen, k);
  c.blinkWeight = blinkWeight;
  return c;
}
