import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialDriverPoseState,
  getHandGripPreset,
  stepDriverPose,
  type DriverAnimMode,
} from './characters/driverPose';
import { evaluateAtmosphereBlend } from './atmosphere/realisticSky';
import {
  applyPreset,
  createDefaultSettings,
  sanitizeSettings,
} from './settings';
import {
  getAltitudeMeters,
  getBiomeAt,
  getCompassLabel,
  getMudPools,
  getRoadInfo,
  getSpawnTransform,
  getStreamCrossings,
  getTrailBoulders,
  getTrailDetailAt,
  groundHeightAt,
  surfaceHeightAt,
  sampleBoulderLiftAt,
  sampleRoadByS,
  TAR_END_S,
  MUD_FULL_S,
} from './worldMath';
import {
  createInitialVehicleState,
  requestGearChange,
  setVehicleRunningImmediate,
  stepVehiclePhysics,
  triggerIgnitionPress,
  triggerIgnitionRelease,
  MAX_STEER_WHEEL_RAD,
  STEER_RATIO,
  WHEEL_RADIUS,
} from './physics';
import {
  computeSteeringHandTargets,
  solveTwoBoneIK,
  stepSteeringWheel,
  createInitialGearShiftState,
  startGearShift,
  stepGearShift,
  getHandForAction,
  cycleHeadlightMode,
  cycleWiperMode,
  applyWiperPassToMud,
  getEffectiveHeadlightMode,
  createInitialHandActionState,
  startHandAction,
  releaseHandAction,
  stepHandAction,
  computeReverseGuideSample,
  computeReverseBeepInterval,
} from './drivingRealism';
import { isPointInsideWiperArc } from './vehicles/windscreenRain';

test('settings presets and sanitization clamp out-of-range values', () => {
  const base = createDefaultSettings();
  assert.equal(base.preset, 'medium');
  const high = applyPreset(base, 'high');
  assert.equal(high.effects.parallaxMud, true);
  assert.equal(high.effects.motionBlur, true);
  assert.equal(high.effects.godRays, true);
  const low = applyPreset(base, 'low');
  assert.equal(low.effects.shadows, true);
  assert.equal(low.effects.bloom, true);

  const sanitized = sanitizeSettings({
    preset: 'high',
    volume: 9,
    engineVolume: -2,
    effectsVolume: 0.42,
    environmentVolume: 5,
    cameraSensitivity: -5,
    controls: 'arrows',
    effects: { godRays: false, bloom: false },
  });
  assert.equal(sanitized.volume, 1);
  assert.equal(sanitized.engineVolume, 0);
  assert.equal(sanitized.effectsVolume, 0.42);
  assert.equal(sanitized.environmentVolume, 1);
  assert.equal(sanitized.cameraSensitivity, 0.3);
  assert.equal(sanitized.controls, 'arrows');
  assert.equal(sanitized.effects.godRays, true);
  assert.equal(sanitized.effects.bloom, true);
});

test('road transitions from tar road to muddy off-road trail with streams', () => {
  const spawn = getSpawnTransform();
  const startInfo = getRoadInfo(spawn.x, spawn.z);
  assert.equal(startInfo.surface, 'tar');
  assert.ok(startInfo.s < TAR_END_S);

  const mudNode = sampleRoadByS(MUD_FULL_S + 25);
  const mudInfo = getRoadInfo(mudNode.x, mudNode.z);
  assert.equal(mudInfo.surface, 'mud');
  assert.ok(mudInfo.mudFactor > 0.95);

  const crossings = getStreamCrossings();
  assert.ok(crossings.length >= 2);
  const c0 = crossings[0];
  const streamInfo = getRoadInfo(c0.x, c0.z);
  assert.equal(streamInfo.surface, 'stream');
});

test('terrain height is continuous and biome shifts from tea to banana', () => {
  const spawn = getSpawnTransform();
  assert.equal(getBiomeAt(spawn.x, spawn.z), 'tea');
  const valleyNode = sampleRoadByS(340);
  assert.equal(getBiomeAt(valleyNode.x, valleyNode.z), 'banana');

  const h1 = groundHeightAt(spawn.x, spawn.z);
  const h2 = groundHeightAt(spawn.x + 0.5, spawn.z + 0.5);
  assert.ok(Number.isFinite(h1) && Number.isFinite(h2));
  assert.ok(Math.abs(h1 - h2) < 1.5);
  assert.ok(getAltitudeMeters(h1) > 1400);
  assert.equal(getCompassLabel(0), 'N');
  assert.equal(getCompassLabel(Math.PI / 2), 'E');
});

test('vehicle accelerates faster on tar than mud, and 4L/diff locks improve mud traction', () => {
  const spawn = getSpawnTransform();
  const tarCar = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
  setVehicleRunningImmediate(tarCar, 1);
  for (let i = 0; i < 60; i++) {
    stepVehiclePhysics(tarCar, { throttle: 1, brake: 0, steer: 0, handbrake: false }, 1 / 60);
  }
  assert.ok(tarCar.speedKmh > 15, `expected tar speed > 15, got ${tarCar.speedKmh}`);
  assert.ok(tarCar.rpm > 1800);

  const mudNode = sampleRoadByS(290);
  const mudY = groundHeightAt(mudNode.x, mudNode.z);
  const mudOpen = createInitialVehicleState(mudNode.x, mudY, mudNode.z, Math.atan2(mudNode.tx, mudNode.tz));
  const mudLocked = createInitialVehicleState(mudNode.x, mudY, mudNode.z, Math.atan2(mudNode.tx, mudNode.tz));
  setVehicleRunningImmediate(mudOpen, 1);
  setVehicleRunningImmediate(mudLocked, 1);
  mudLocked.lowRange = true;
  mudLocked.diffLockFront = true;
  mudLocked.diffLockRear = true;

  for (let i = 0; i < 60; i++) {
    stepVehiclePhysics(mudOpen, { throttle: 1, brake: 0, steer: 0, handbrake: false }, 1 / 60);
    stepVehiclePhysics(mudLocked, { throttle: 1, brake: 0, steer: 0, handbrake: false }, 1 / 60);
  }
  assert.ok(tarCar.speed > mudOpen.speed, 'tar should allow faster acceleration than open-diff mud');
  assert.ok(mudLocked.speed > mudOpen.speed, '4L + diff locks should outperform open 4H in mud');
});

test('vehicle survives idle physics without NaN or drifting off road', () => {
  const spawn = getSpawnTransform();
  const car = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
  for (let i = 0; i < 120; i++) {
    stepVehiclePhysics(car, { throttle: 0, brake: 0, steer: 0, handbrake: false }, 1 / 60);
  }
  assert.ok(Number.isFinite(car.x) && Number.isFinite(car.y) && Number.isFinite(car.z));
  assert.ok(car.speedKmh < 1.5);
  assert.ok(car.wheels.every((w) => Number.isFinite(w.compression)));
});

test('paint colour options sanitize cleanly and manual 6-speed/door/handbrake states animate', () => {
  const valid = sanitizeSettings({ paintColor: 'terracotta' });
  assert.equal(valid.paintColor, 'terracotta');
  const invalid = sanitizeSettings({ paintColor: 'neon-pink' });
  assert.equal(invalid.paintColor, 'forest');

  const spawn = getSpawnTransform();
  const car = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
  assert.equal(car.doorsOpen, false);
  assert.equal(car.doorAngle, 0);
  car.doorsOpen = true;
  for (let i = 0; i < 60; i++) {
    stepVehiclePhysics(car, { throttle: 0, brake: 0, steer: 0, handbrake: true }, 1 / 60);
  }
  assert.ok(car.doorAngle > 0.5, `expected door to swing open, got ${car.doorAngle}`);
  assert.ok(car.handbrakeSmoothed > 0.5, `expected handbrake pulled, got ${car.handbrakeSmoothed}`);

  car.doorsOpen = false;
  setVehicleRunningImmediate(car, 1);
  // Shift manually up through 1 -> 2 -> 3 -> 4 -> 5 -> 6
  for (let step = 0; step < 5; step++) {
    assert.equal(requestGearChange(car, 1), true);
    for (let i = 0; i < 42; i++) {
      stepVehiclePhysics(car, { throttle: 1, brake: 0, steer: 0, handbrake: false }, 1 / 60);
    }
  }
  assert.equal(car.gear, 6, `expected manual 6th gear, got ${car.gear}`);
});

test('GLB loader classifies PBR roles, strips brands, detects animated parts, and computes fit transform', async () => {
  const glb = await import('./vehicles/glbVehicleLoader');
  assert.equal(glb.classifyVehicleNodeName('Body_Shell'), 'paint');
  assert.equal(glb.classifyVehicleNodeName('Front_Bumper_Plastic'), 'plastic');
  assert.equal(glb.classifyVehicleNodeName('Tyre_FL'), 'tyre');
  assert.equal(glb.classifyVehicleNodeName('Alloy_Rim_FL'), 'rim');
  assert.equal(glb.classifyVehicleNodeName('Windshield_Glass'), 'glass');
  assert.equal(glb.classifyVehicleNodeName('Front_Seat_Fabric'), 'seat');
  assert.equal(glb.classifyVehicleNodeName('Hardtop_Roof'), 'hardtop');
  assert.equal(glb.classifyVehicleNodeName('Hood_Emblem_Logo'), 'remove_brand');
  assert.equal(glb.classifyVehicleNodeName('Plate_Text_Rear'), 'remove_brand');
  assert.equal(glb.classifyVehicleNodeName('THAR_badge'), 'remove_brand');

  assert.equal(glb.detectWheelSlotFromName('wheel_front_left'), 'fl');
  assert.equal(glb.detectWheelSlotFromName('tyre_rr'), 'rr');
  assert.equal(glb.detectWheelSlotFromName('Spare_Wheel_Rear'), 'spare');
  assert.equal(glb.detectWheelSlotFromName('wheels_merged'), 'generic');
  assert.equal(glb.isSteeringWheelName('Steering_Wheel_Mesh'), true);
  assert.equal(glb.isSteeringWheelName('Steering_Column'), false);
  assert.equal(glb.isGearLeverName('Gear_Lever_Knob'), true);
  assert.equal(glb.isGearLeverName('Gearbox_Case'), false);

  const rotated = glb.computeFitTransform({ x: 8, y: 3, z: 4 });
  assert.equal(rotated.rotateY, Math.PI / 2);
  assert.ok(rotated.scale > 0.45 && rotated.scale < 0.55);
  const straight = glb.computeFitTransform({ x: 1.8, y: 1.8, z: 3.98 });
  assert.equal(straight.rotateY, 0);
  assert.ok(Math.abs(straight.scale - 1.0) < 0.05);
});

test('gradual steering has 1.5 turns each side, speed sensitivity, self-centering, and drives road wheels', () => {
  // Single frame turn is strictly rate-limited (never snaps to full lock)
  const oneTick = stepSteeringWheel(0, -1, 0, 1 / 60);
  assert.ok(oneTick > 0 && oneTick < 0.2, `expected gradual turn, got ${oneTick}`);

  // Holding full left stationary reaches ~1.5 turns (+3*PI rad)
  let wheelParked = 0;
  for (let i = 0; i < 180; i++) {
    wheelParked = stepSteeringWheel(wheelParked, -1, 0, 1 / 60);
  }
  assert.ok(Math.abs(wheelParked - MAX_STEER_WHEEL_RAD) < 0.05, `expected ~+3*PI rad, got ${wheelParked}`);

  // At high speed steering is heavier and max deflection is reduced
  let wheelFast = 0;
  for (let i = 0; i < 180; i++) {
    wheelFast = stepSteeringWheel(wheelFast, -1, 24, 1 / 60);
  }
  assert.ok(wheelFast < wheelParked * 0.65, `expected reduced high-speed steering (${wheelFast} vs ${wheelParked})`);

  // Self-centering returns much faster when rolling than when parked
  let parkedReturn = 4.0;
  let fastReturn = 4.0;
  for (let i = 0; i < 60; i++) {
    parkedReturn = stepSteeringWheel(parkedReturn, 0, 0, 1 / 60);
    fastReturn = stepSteeringWheel(fastReturn, 0, 16, 1 / 60);
  }
  assert.ok(parkedReturn > 3.5, `expected minimal self-centering when parked, got ${parkedReturn}`);
  assert.ok(fastReturn < 1.2, `expected strong self-centering at speed, got ${fastReturn}`);

  // Road wheels strictly follow steering wheel / STEER_RATIO in physics
  const spawn = getSpawnTransform();
  const car = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
  for (let i = 0; i < 40; i++) {
    stepVehiclePhysics(car, { throttle: 0, brake: 0, steer: 1, handbrake: false }, 1 / 60);
  }
  assert.ok(car.steeringWheelAngle < -1.0);
  assert.ok(Math.abs(car.steerAngle - car.steeringWheelAngle / STEER_RATIO) < 1e-6);
});

test('ignition key tap/hold/stop state machine prevents driving with engine off', () => {
  const spawn = getSpawnTransform();
  const car = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
  assert.equal(car.ignitionPhase, 'off');
  assert.equal(car.gear, 0);

  // Cannot drive when engine is OFF even if placed in 1st gear
  car.gear = 1;
  for (let i = 0; i < 60; i++) {
    stepVehiclePhysics(car, { throttle: 1, brake: 0, steer: 0, handbrake: false }, 1 / 60);
  }
  assert.equal(car.speedKmh, 0);
  assert.equal(car.rpm, 0);

  // Short tap when OFF -> ignition ON, warning lamps ON, needle sweep active, engine still off
  triggerIgnitionPress(car);
  stepVehiclePhysics(car, { throttle: 0, brake: 0, steer: 0, handbrake: false }, 1 / 60);
  triggerIgnitionRelease(car);
  for (let i = 0; i < 20; i++) {
    stepVehiclePhysics(car, { throttle: 0, brake: 0, steer: 0, handbrake: false }, 1 / 60);
  }
  assert.equal(car.ignitionPhase, 'on');
  assert.equal(car.warningLampsOn, true);
  assert.ok(car.needleSweep > 0.4, `expected active needle sweep, got ${car.needleSweep}`);
  assert.equal(car.rpm, 0);

  // Hold I >= 1s -> cranks starter then starts diesel engine and springs key back
  triggerIgnitionPress(car);
  let sawCrank = false;
  let sawStartPulse = false;
  for (let i = 0; i < 100; i++) {
    stepVehiclePhysics(car, { throttle: 0, brake: 0, steer: 0, handbrake: false }, 1 / 60);
    if (car.ignitionPhase === 'cranking') sawCrank = true;
    if (car.ignitionJustStarted) sawStartPulse = true;
  }
  triggerIgnitionRelease(car);
  assert.equal(sawCrank, true);
  assert.equal(sawStartPulse, true);
  assert.equal(car.ignitionPhase, 'running');
  assert.equal(car.warningLampsOn, false);
  assert.ok(car.rpm >= 750);

  // Release handbrake and hold throttle to drive forward in 1st gear
  car.handbrakeEngaged = false;
  for (let i = 0; i < 50; i++) {
    stepVehiclePhysics(car, { throttle: 1, brake: 0, steer: 0, handbrake: false }, 1 / 60);
  }
  assert.ok(car.speedKmh > 12, `expected forward motion with engine running, got ${car.speedKmh}`);

  // Tap I when running -> stops engine immediately
  triggerIgnitionPress(car);
  triggerIgnitionRelease(car);
  assert.equal(car.ignitionPhase, 'off');
  assert.equal(car.ignitionJustStopped, true);
});

test('manual H-pattern gearbox moves through neutral cross-gate and animates left hand + clutch', () => {
  const shift = createInitialGearShiftState(2);
  assert.equal(startGearShift(shift, 2, 3), true);
  let passedNeutralCrossGate = false;
  let maxHandBlend = 0;
  let maxClutchBlend = 0;
  let gear = 2;
  for (let i = 0; i < 60; i++) {
    const out = stepGearShift(shift, gear, 1 / 60);
    gear = out.gear;
    if (Math.abs(shift.leverPitch) < 0.02 && shift.leverRoll > -0.2 && shift.leverRoll < 0.0) {
      passedNeutralCrossGate = true;
    }
    maxHandBlend = Math.max(maxHandBlend, shift.handBlend);
    maxClutchBlend = Math.max(maxClutchBlend, shift.clutchBlend);
  }
  assert.equal(gear, 3);
  assert.equal(passedNeutralCrossGate, true, 'expected lever to travel across neutral gate between 2nd and 3rd');
  assert.ok(maxHandBlend > 0.99);
  assert.ok(maxClutchBlend > 0.99);

  // Holding clutch disconnects drive force (throttle adds zero speed over coasting, while engine free-revs)
  const spawn = getSpawnTransform();
  const coast = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
  const revving = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
  setVehicleRunningImmediate(coast, 1);
  setVehicleRunningImmediate(revving, 1);
  for (let i = 0; i < 60; i++) {
    stepVehiclePhysics(coast, { throttle: 0, brake: 0, steer: 0, handbrake: false, clutch: true }, 1 / 60);
    stepVehiclePhysics(revving, { throttle: 1, brake: 0, steer: 0, handbrake: false, clutch: true }, 1 / 60);
  }
  assert.ok(Math.abs(revving.speedKmh - coast.speedKmh) < 0.05, `expected clutch held to disconnect throttle (${revving.speedKmh} vs ${coast.speedKmh})`);
  assert.ok(revving.rpm > 2000, `expected engine to free-rev with clutch held, got ${revving.rpm}`);
});

test('2-bone IK preserves bone lengths and steering hands cross hand-over-hand without NaN', () => {
  const shoulder = { x: -0.23, y: 1.02, z: -0.34 };
  const pole = { x: -0.02, y: 0.72, z: -0.10 };
  const upperLen = 0.34;
  const lowerLen = 0.31;
  const wheelCenter = { x: -0.44, y: 0.97, z: 0.14 };

  let sawLift = false;
  for (let deg = -540; deg <= 540; deg += 30) {
    const rad = (deg * Math.PI) / 180;
    const grips = computeSteeringHandTargets(rad, wheelCenter, 0.32, 0.195);
    if (grips.leftLifted > 0.25 || grips.rightLifted > 0.25) sawLift = true;
    const ik = solveTwoBoneIK(shoulder, grips.left, pole, upperLen, lowerLen);
    assert.ok(Number.isFinite(ik.elbow.x) && Number.isFinite(ik.elbow.y) && Number.isFinite(ik.elbow.z));
    assert.ok(Number.isFinite(ik.hand.x) && Number.isFinite(ik.hand.y) && Number.isFinite(ik.hand.z));
    const d1 = Math.hypot(ik.elbow.x - shoulder.x, ik.elbow.y - shoulder.y, ik.elbow.z - shoulder.z);
    const d2 = Math.hypot(ik.hand.x - ik.elbow.x, ik.hand.y - ik.elbow.y, ik.hand.z - ik.elbow.z);
    assert.ok(Math.abs(d1 - upperLen) < 0.002, `upper bone length drifted: ${d1}`);
    assert.ok(Math.abs(d2 - lowerLen) < 0.002, `lower bone length drifted: ${d2}`);
  }
  assert.equal(sawLift, true, 'expected hand-over-hand lift arc during large steering sweep');
});

test('mud splash buildup accumulates off-road on mud and stays bounded 0..1', () => {
  const mudNode = sampleRoadByS(MUD_FULL_S + 25);
  const mudY = groundHeightAt(mudNode.x, mudNode.z);
  const car = createInitialVehicleState(mudNode.x, mudY, mudNode.z, Math.atan2(mudNode.tx, mudNode.tz));
  assert.equal(car.mudBuildup, 0);
  setVehicleRunningImmediate(car, 2);
  for (let i = 0; i < 180; i++) {
    stepVehiclePhysics(car, { throttle: 1, brake: 0, steer: 0, handbrake: false }, 1 / 60);
  }
  assert.ok(car.mudBuildup > 0.08, `expected mud buildup > 0.08 on mud trail, got ${car.mudBuildup}`);
  assert.ok(car.mudBuildup <= 1.0, `expected mud buildup <= 1.0, got ${car.mudBuildup}`);
});

test('cockpit hand actions route to the correct hand and support hold/release envelope', () => {
  assert.equal(getHandForAction('gear'), 'left');
  assert.equal(getHandForAction('wipers'), 'left');
  assert.equal(getHandForAction('transfer'), 'left');
  assert.equal(getHandForAction('diff'), 'left');
  assert.equal(getHandForAction('touchscreen'), 'left');
  assert.equal(getHandForAction('ignition'), 'right');
  assert.equal(getHandForAction('horn'), 'right');
  assert.equal(getHandForAction('lights'), 'right');
  assert.equal(getHandForAction('door'), 'right');

  // Held horn pad presses right hand to blend=1 and stays there until released
  const state = createInitialHandActionState();
  startHandAction(state, 'horn', true);
  for (let i = 0; i < 40; i++) {
    stepHandAction(state, 1 / 60);
  }
  assert.equal(state.hand, 'right');
  assert.equal(state.type, 'horn');
  assert.equal(state.blend, 1);
  assert.equal(state.active, true);

  // Release returns hand smoothly back to the wheel and clears state
  releaseHandAction(state, 'horn');
  for (let i = 0; i < 30; i++) {
    stepHandAction(state, 1 / 60);
  }
  assert.equal(state.active, false);
  assert.equal(state.blend, 0);
  assert.equal(state.type, null);

  // One-shot action (lights stalk) reaches 1 and returns automatically
  startHandAction(state, 'lights', false);
  let peak = 0;
  for (let i = 0; i < 40; i++) {
    peak = Math.max(peak, stepHandAction(state, 1 / 60));
  }
  assert.ok(peak > 0.99);
  assert.equal(state.active, false);
  assert.equal(state.blend, 0);
});

test('reverse guide lines bend opposite left/right steer angles and taper with distance', () => {
  const near = computeReverseGuideSample(0, 0.5);
  const far = computeReverseGuideSample(0, 4.0);
  assert.equal(near.centerShift, 0);
  assert.ok(far.halfWidth < near.halfWidth, 'corridor should narrow with perspective distance');
  assert.ok(far.v > near.v);

  const leftTurn = computeReverseGuideSample(0.4, 3.5);
  const rightTurn = computeReverseGuideSample(-0.4, 3.5);
  assert.ok(leftTurn.centerShift < -0.05);
  assert.ok(rightTurn.centerShift > 0.05);
  assert.ok(Math.abs(leftTurn.centerShift + rightTurn.centerShift) < 1e-6);
});

test('reverse proximity beep cadence is silent far away and tightens near obstacles', () => {
  assert.equal(computeReverseBeepInterval(5.5), 0);
  assert.equal(computeReverseBeepInterval(Number.POSITIVE_INFINITY), 0);
  const far = computeReverseBeepInterval(4.0);
  const mid = computeReverseBeepInterval(2.0);
  const close = computeReverseBeepInterval(0.6);
  assert.ok(far > mid && mid > close && close > 0);
  assert.equal(close, 0.12);
});

test('UAZ GLB pipeline strips UAZ badges, detects plates/doors/wipers/gauge photos, and simplifies proxy geometry', async () => {
  const THREE = await import('three');
  const glb = await import('./vehicles/glbVehicleLoader');

  // Remove LOGO UAZ and UAZ-2924 50 year badges without hiding structural body nodes
  assert.equal(glb.classifyVehicleNodeName('LOGO UAZ'), 'remove_brand');
  assert.equal(glb.classifyVehicleNodeName('UAZ-2924 50 year'), 'remove_brand');
  assert.equal(glb.classifyVehicleNodeName('UAZ_50_year_badge'), 'remove_brand');
  assert.equal(glb.classifyVehicleNodeName('UAZ_2924_Body'), 'paint');
  assert.equal(glb.classifyVehicleNodeName('Chrome_Bumper_Trim'), 'chrome');

  // Detect license plate & static Russian gauge cluster photo
  assert.equal(glb.isLicensePlateName('Number_10_Plate', ''), true);
  assert.equal(glb.isLicensePlateName('Object_42', 'Number_10'), true);
  assert.equal(glb.isLicensePlateName('Front_Skid_Plate', ''), false);
  assert.equal(glb.isGaugeClusterTextureName('Screenshot_2026-10-15_121230_9'), true);
  assert.equal(glb.isGaugeClusterTextureName('Paint_body_BaseColor'), false);

  // Detect front doors (not door cards/handles/tailgate) & wipers
  assert.equal(glb.detectDoorSideFromName('Door_Front_Left'), 'left');
  assert.equal(glb.detectDoorSideFromName('Door_Right'), 'right');
  assert.equal(glb.detectDoorSideFromName('Door_Card_Left'), null);
  assert.equal(glb.detectDoorSideFromName('Rear_Door_Left'), null);
  assert.equal(glb.isWiperName('Wiper_Left_Arm'), true);
  assert.equal(glb.isWiperName('Wiper_Switch_Stalk'), false);

  // Spatial-grid proxy decimator cuts high-poly sphere triangles dramatically without NaN
  const hi = new THREE.SphereGeometry(1, 32, 24);
  const lo = glb.simplifyGeometryGrid(hi, 10);
  const hiTris = hi.index ? hi.index.count / 3 : hi.getAttribute('position').count / 3;
  const loTris = lo.index ? lo.index.count / 3 : lo.getAttribute('position').count / 3;
  assert.ok(loTris > 10 && loTris < hiTris * 0.5, `expected proxy decimation (${loTris} vs ${hiTris})`);
  const pos = lo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    assert.ok(Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)));
  }
  hi.dispose();
  lo.dispose();
});

test('Kerala mud trail is narrow with twin ruts, raised centre ridge, muddy water pools, and climbable boulders', () => {
  const tarNode = sampleRoadByS(40);
  const mudNode = sampleRoadByS(276);
  assert.ok(mudNode.halfWidth < tarNode.halfWidth - 1.0, `expected narrow mud trail (${mudNode.halfWidth} vs ${tarNode.halfWidth})`);

  const rx = mudNode.tz;
  const rz = -mudNode.tx;
  const centreDetail = getTrailDetailAt(mudNode.x, mudNode.z);
  const leftRutDetail = getTrailDetailAt(mudNode.x - rx * 0.86, mudNode.z - rz * 0.86);
  assert.ok(centreDetail.ridgeHeight > 0.08, `expected raised centre ridge, got ${centreDetail.ridgeHeight}`);
  assert.ok(leftRutDetail.rutDepth > 0.14, `expected deep twin rut, got ${leftRutDetail.rutDepth}`);
  const centreY = groundHeightAt(mudNode.x, mudNode.z);
  const rutY = groundHeightAt(mudNode.x - rx * 0.86, mudNode.z - rz * 0.86);
  assert.ok(centreY > rutY + 0.18, `expected centre ridge (${centreY}) higher than tyre rut (${rutY})`);

  const pools = getMudPools();
  assert.ok(pools.length >= 10, `expected >= 10 muddy water pools, got ${pools.length}`);
  const poolDetail = getTrailDetailAt(pools[0].x, pools[0].z);
  assert.equal(poolDetail.inMudPool, true);
  assert.equal(poolDetail.wetness, 1);

  const boulders = getTrailBoulders();
  const climbable = boulders.find((b) => b.climbable && b.height >= 0.16);
  assert.ok(climbable, 'expected at least one climbable embedded trail boulder');
  const liftCenter = sampleBoulderLiftAt(climbable.x, climbable.z);
  const liftFar = sampleBoulderLiftAt(climbable.x + 12, climbable.z + 12);
  assert.ok(liftCenter > 0.14, `expected positive boulder lift at center, got ${liftCenter}`);
  assert.equal(liftFar, 0);

  // Confirm physics wheels actually climb the boulder (worldY sits above plain groundHeightAt)
  const bGround = groundHeightAt(climbable.x, climbable.z);
  const car = createInitialVehicleState(climbable.x - 0.86, bGround, climbable.z - 1.26, 0);
  stepVehiclePhysics(car, { throttle: 0, brake: 0, steer: 0, handbrake: true }, 1 / 60);
  const fr = car.wheels[1];
  const plainGround = groundHeightAt(fr.worldX, fr.worldZ);
  assert.ok(fr.worldY > plainGround + 0.12, `expected FR wheel (${fr.worldY}) to climb boulder above plain terrain (${plainGround})`);
});

test('day-night IST clock, lighting palette, monsoon weather cycle, rainbow, lightning and wet grip behave accurately', async () => {
  const dn = await import('./dayNightWeather');

  // 2026-12-31T00:00:00Z is exactly 05:30 IST (+05:30) regardless of machine timezone
  const ist = dn.getIndiaDateTime(new Date('2026-12-31T00:00:00Z'));
  assert.equal(ist.hour, 5);
  assert.equal(ist.minute, 30);
  assert.equal(ist.timeLabel, '05:30');
  assert.ok(ist.dateLabel.includes('2026') && ist.dateLabel.includes('Dec'));

  // Midnight vs Noon vs Sunset vs Lightning
  const night = dn.evaluateDayNightLighting(23.5, 0, 0.1, 0, 0);
  const noon = dn.evaluateDayNightLighting(12.5, 0, 0.1, 0, 0);
  const dusk = dn.evaluateDayNightLighting(18.1, 0, 0.1, 0, 0);
  const bolt = dn.evaluateDayNightLighting(23.5, 1.0, 1.0, 0.9, 0);
  assert.equal(night.phaseLabel, 'Night');
  assert.ok(night.starOpacity > 0.8 && night.moonOpacity > 0.8);
  assert.ok(night.moonIntensity > 0.5 && night.exposure > 0.9, 'night must stay dark yet readable');
  assert.equal(noon.phaseLabel, 'Day');
  assert.ok(noon.sunIntensity > 3.0 && noon.starOpacity === 0);
  assert.equal(dusk.phaseLabel, 'Golden');
  assert.ok(dusk.duskFactor > 0.8);
  assert.ok(bolt.sunIntensity > night.sunIntensity + 2.0, 'lightning flash must briefly boost lighting');

  // Weather transitions clear -> gathering -> drizzle -> heavy_rain -> clearing
  const ws = dn.createInitialWeatherState('heavy_rain');
  ws.autoCycle = true;
  let sawThunder = false;
  for (let i = 0; i < 80; i++) {
    dn.stepWeatherState(ws, 0.25, 14.0, () => 0.4);
    if (ws.thunderEventPower > 0) sawThunder = true;
  }
  assert.equal(sawThunder, true, 'heavy monsoon rain should emit delayed thunder event');
  assert.ok(ws.wetness > 0.9 && ws.puddleFill > 0.9 && ws.waterfallBoost > 0.85);

  // Rainbow rises after rain when sun is up
  const clearAfter = dn.createInitialWeatherState('clearing');
  for (let i = 0; i < 30; i++) {
    dn.stepWeatherState(clearAfter, 0.2, 15.0, () => 0.5);
  }
  assert.ok(clearAfter.rainbowIntensity > 0.5, `expected post-rain rainbow during daylight, got ${clearAfter.rainbowIntensity}`);

  // Wet road grip drops cleanly below dry grip
  const dryTar = dn.computeWeatherGripMultiplier(0, 0, 'tar');
  const wetTar = dn.computeWeatherGripMultiplier(1, 1, 'tar');
  const wetMud = dn.computeWeatherGripMultiplier(1, 1, 'mud');
  assert.equal(dryTar, 1.0);
  assert.ok(wetTar < 0.85 && wetTar > 0.65);
  assert.ok(wetMud < wetTar);
});

test('summit layout plateau, cliff drop-off, tea shop, delivery missions, upgrades and timer work accurately', async () => {
  const wm = await import('./worldMath');
  const pr = await import('./progression');

  const layout = wm.getSummitLayout();
  assert.ok(layout.summitY > 14, `expected elevated summit plateau, got ${layout.summitY}`);
  const parkH = groundHeightAt(layout.parking.x, layout.parking.z);
  const shopH = groundHeightAt(layout.teaShop.x, layout.teaShop.z);
  assert.ok(Math.abs(parkH - shopH) < 1.2, 'parking and tea shop must share flat summit plateau');

  // Dramatic drop-off past the viewpoint railing
  const cliffH = groundHeightAt(layout.parking.x, layout.viewpointEdge.z + 18);
  assert.ok(cliffH < parkH - 12, `expected cliff drop past railing (${cliffH} vs ${parkH})`);

  // Progression lifecycle (starts with 80 starter coins)
  const prog = pr.createInitialProgress();
  assert.equal(prog.coins, 80);

  // First cup is paid cleanly when player has coins
  const paid1 = pr.buyTeaSnack(prog);
  assert.equal(paid1.ok, true);
  assert.equal(paid1.freeFirst, false);
  assert.equal(prog.coins, 60);
  assert.equal(prog.cupsBought, 1);

  // Free first cup works when arriving broke
  const brokeProg = pr.createInitialProgress();
  brokeProg.coins = 0;
  const freeCup = pr.buyTeaSnack(brokeProg);
  assert.equal(freeCup.ok, true);
  assert.equal(freeCup.freeFirst, true);
  assert.equal(pr.buyTeaSnack(brokeProg).ok, false);

  // First summit arrival awards bonus coins & records best time/score
  const run1 = pr.recordSummitRun(prog, 142.4, 92);
  assert.equal(run1.isFirstSummit, true);
  assert.equal(run1.bonusCoins, 120);
  assert.equal(prog.coins, 180);
  assert.equal(prog.bestSummitTimeS, 142.4);
  assert.equal(prog.bestDamageScore, 92);
  assert.equal(pr.formatTrailTime(142.4), '02:22');

  // Buy Munnar Tea Gold paint (100c) -> 80c left
  const buyPaint = pr.buyUpgrade(prog, 'goldPaint');
  assert.equal(buyPaint.ok, true);
  assert.equal(prog.upgrades.goldPaint, true);
  assert.equal(prog.coins, 80);

  // Delivery mission accepts, takes damage on rough hits, and pays scaled reward
  const mission = pr.acceptMission(prog, 'milk');
  assert.ok(mission && mission.cargoHealth === 100);
  pr.damageMissionCargo(prog, 0.5);
  assert.ok(prog.activeMission!.cargoHealth < 100 && prog.activeMission!.cargoHealth > 50);
  const done = pr.completeActiveMission(prog);
  assert.ok(done && done.reward > 0 && prog.activeMission === null && prog.coins === 80 + done.reward);
});

test('headlight beam cycle, pass flash, dome light hand action, washer auto-sweep and wiper arc mask', () => {
  // H cycles off -> low -> high -> off cleanly
  assert.equal(cycleHeadlightMode('off'), 'low');
  assert.equal(cycleHeadlightMode('low'), 'high');
  assert.equal(cycleHeadlightMode('high'), 'off');

  // Pass light (N held) momentarily overrides off/low to high beam
  assert.equal(getEffectiveHeadlightMode('off', true), 'high');
  assert.equal(getEffectiveHeadlightMode('low', true), 'high');
  assert.equal(getEffectiveHeadlightMode('low', false), 'low');
  assert.equal(getEffectiveHeadlightMode('off', false), 'off');

  // Dedicated IK hand routing: dome switch (K) -> right hand, washer stalk (J) -> left hand
  assert.equal(getHandForAction('dome'), 'right');
  assert.equal(getHandForAction('washer'), 'left');

  // Initial vehicle lighting & dome state (dome OFF by default!)
  const spawn = getSpawnTransform();
  const car = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
  assert.equal(car.headlightMode, 'low');
  assert.equal(car.headlights, true);
  assert.equal(car.passLight, false);
  assert.equal(car.domeLight, false);
  assert.equal(car.washerActive, false);

  // Triggering washer runs timer down & sweeps wipers automatically even when wipers toggle is OFF
  car.wipers = false;
  car.washerTimer = 0.8;
  car.washerActive = true;
  const startPhase = car.wiperPhase;
  stepVehiclePhysics(car, { throttle: 0, brake: 0, steer: 0, handbrake: false }, 0.25);
  assert.equal(car.washerActive, true);
  assert.ok(car.washerTimer < 0.8 && car.washerTimer > 0.4);
  assert.ok(car.wiperPhase > startPhase, 'expected washer to auto-sweep wipers');
  for (let i = 0; i < 40; i++) {
    stepVehiclePhysics(car, { throttle: 0, brake: 0, steer: 0, handbrake: false }, 0.05);
  }
  assert.equal(car.washerActive, false);
  assert.equal(car.washerTimer, 0);

  // Wiper arc math clears center sweep zone while leaving far top corner mud intact
  assert.equal(isPointInsideWiperArc(210, 120), true, 'expected mid-left swept zone inside left wiper arc');
  assert.equal(isPointInsideWiperArc(400, 120), true, 'expected mid-right swept zone inside right wiper arc');
  assert.equal(isPointInsideWiperArc(20, 18), false, 'expected far top-left corner outside wiper arc');
  assert.equal(isPointInsideWiperArc(498, 20), false, 'expected far top-right corner outside wiper arc');
});

test('persistent mud drying/wash-off, dry vs wet wiper smear, wiper speed modes, and handbrake slope hold vs roll', () => {
  // F cycles OFF -> SLOW -> FAST -> OFF
  assert.equal(cycleWiperMode('off'), 'slow');
  assert.equal(cycleWiperMode('slow'), 'fast');
  assert.equal(cycleWiperMode('fast'), 'off');

  // Handbrake lever IK uses LEFT hand so right hand keeps steering
  assert.equal(getHandForAction('handbrake'), 'left');

  // Dry wiping NEVER removes mud — only increases smear!
  const dryRes = applyWiperPassToMud(0.85, 0.0, false, 0.0, 0.1);
  assert.equal(dryRes.cleared, false);
  assert.ok(dryRes.nextAlpha >= 0.84, 'dry wipe must not remove mud');
  assert.ok(dryRes.nextSmear > 0.3, 'dry wipe must build smear');

  // Wet wiping (washer or rain) smears on initial pass, then clears after repeated passes
  let wetAlpha = 0.85;
  let wetSmear = 0;
  let sawSmear = false;
  let cleared = false;
  for (let i = 0; i < 16; i++) {
    const r = applyWiperPassToMud(wetAlpha, wetSmear, true, 0.0, 0.08);
    wetAlpha = r.nextAlpha;
    wetSmear = r.nextSmear;
    if (wetSmear > 0.15) sawSmear = true;
    if (r.cleared) { cleared = true; break; }
  }
  assert.equal(sawSmear, true, 'expected wet wiping to smear on initial pass');
  assert.equal(cleared, true, 'expected wet wiping to dissolve mud clean');

  // Mud persists with zero automatic fading on dry tar and dries over time (mudDryness rises)
  const spawn = getSpawnTransform();
  const dryCar = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
  dryCar.mudSides = 0.72;
  dryCar.mudHood = 0.56;
  dryCar.mudGlass = 0.44;
  dryCar.mudBuildup = 0.65;
  dryCar.mudDryness = 0.1;
  dryCar.handbrakeEngaged = true;
  for (let i = 0; i < 120; i++) {
    stepVehiclePhysics(dryCar, { throttle: 0, brake: 0, steer: 0, handbrake: false, rainIntensity: 0 }, 0.05);
  }
  assert.equal(dryCar.mudSides, 0.72, 'side mud must NEVER auto-fade without water');
  assert.equal(dryCar.mudHood, 0.56, 'hood mud must NEVER auto-fade without water');
  assert.equal(dryCar.mudGlass, 0.44, 'glass mud must NEVER auto-fade without water');
  assert.ok(dryCar.mudDryness > 0.35, 'mud should dry over time on dry air');

  // Heavy rain washes mud off FASTER on upward-facing hood than vertical side flanks
  const rainCar = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
  rainCar.mudSides = 0.8;
  rainCar.mudHood = 0.8;
  rainCar.mudGlass = 0.8;
  rainCar.mudDryness = 0.9;
  rainCar.handbrakeEngaged = true;
  for (let i = 0; i < 80; i++) {
    stepVehiclePhysics(rainCar, { throttle: 0, brake: 0, steer: 0, handbrake: false }, 0.05, { rainIntensity: 1.0 });
  }
  assert.ok(rainCar.mudHood < rainCar.mudSides, `expected hood mud (${rainCar.mudHood}) to wash faster than side mud (${rainCar.mudSides}) in rain`);
  assert.ok(rainCar.mudDryness < 0.2, 'rain should re-wet dried mud');

  // Handbrake holds on steep slope; without handbrake vehicle rolls downhill
  const slopeNode = sampleRoadByS(420);
  const slopeY = groundHeightAt(slopeNode.x, slopeNode.z);
  const heading = Math.atan2(slopeNode.tx, slopeNode.tz);
  const heldCar = createInitialVehicleState(slopeNode.x, slopeY, slopeNode.z, heading);
  heldCar.handbrakeEngaged = true;
  const rollCar = createInitialVehicleState(slopeNode.x, slopeY, slopeNode.z, heading);
  rollCar.handbrakeEngaged = false;
  for (let i = 0; i < 90; i++) {
    stepVehiclePhysics(heldCar, { throttle: 0, brake: 0, steer: 0, handbrake: false }, 1 / 60);
    stepVehiclePhysics(rollCar, { throttle: 0, brake: 0, steer: 0, handbrake: false }, 1 / 60);
  }
  const heldMove = Math.hypot(heldCar.x - slopeNode.x, heldCar.z - slopeNode.z);
  const rollMove = Math.hypot(rollCar.x - slopeNode.x, rollCar.z - slopeNode.z);
  assert.ok(heldMove < 0.05, `expected handbrake to hold on slope, moved ${heldMove}m`);
  assert.ok(rollMove > 0.25, `expected vehicle to roll on slope without handbrake, moved ${rollMove}m`);
});

test('driver skeletal pose solver supports all 6 animation modes, natural gait, and articulated finger curls', () => {
  const modes: DriverAnimMode[] = ['idle', 'walk', 'sit_drive', 'sit_bench', 'enter_vehicle', 'exit_vehicle'];
  const state = createInitialDriverPoseState('idle');

  for (const mode of modes) {
    for (let i = 0; i < 30; i++) {
      const p = stepDriverPose(state, mode, 1 / 60, {
        walkSpeed: 3.8,
        steerAngle: 0.35,
        transitionProgress: i / 29,
        leftGrip: mode === 'sit_drive' ? 'wheel' : 'relaxed',
        rightGrip: mode === 'sit_drive' ? 'knob' : 'relaxed',
      });
      const vals = [
        p.pelvisOffsetY,
        p.pelvis.x, p.pelvis.y, p.pelvis.z,
        p.spine.x, p.chest.x, p.head.x, p.head.y,
        p.leftHip.x, p.leftKnee.x, p.rightHip.x, p.rightKnee.x,
        p.leftShoulder.x, p.leftElbow.x, p.rightShoulder.x, p.rightElbow.x,
        p.leftFingers.index.mcp, p.leftFingers.middle.pip, p.leftFingers.thumb.mcp,
        p.rightFingers.pinky.pip,
      ];
      for (const v of vals) {
        assert.ok(Number.isFinite(v), `non-finite joint angle in mode ${mode}`);
      }
    }
  }

  // Walking gait swings left and right legs in opposite phase
  const walkState = createInitialDriverPoseState('walk');
  let sawOppositeSwing = false;
  for (let i = 0; i < 60; i++) {
    const p = stepDriverPose(walkState, 'walk', 1 / 60, { walkSpeed: 3.8 });
    if (p.leftHip.x * p.rightHip.x < -0.02) {
      sawOppositeSwing = true;
    }
  }
  assert.equal(sawOppositeSwing, true, 'expected walking animation to swing legs in opposite phase');

  // Wheel grip curls fingers firmly more than relaxed open palm
  const wheelGrip = getHandGripPreset('wheel');
  const relaxed = getHandGripPreset('relaxed');
  const touch = getHandGripPreset('touch');
  assert.ok(wheelGrip.index.mcp > relaxed.index.mcp + 0.5, 'wheel grip should curl index finger');
  assert.ok(wheelGrip.middle.pip > relaxed.middle.pip + 0.6, 'wheel grip should curl middle PIP');
  assert.ok(touch.index.mcp < touch.middle.mcp - 0.5, 'touch pose should extend index finger');

  // Enter & exit transitions progress smoothly from standing (hip~0) to crouched/seated
  const enterState = createInitialDriverPoseState('idle');
  const pStart = stepDriverPose(enterState, 'enter_vehicle', 0.05, { transitionProgress: 0, blendLambda: 40 });
  const startPelvisY = pStart.pelvisOffsetY;
  const startHipX = pStart.leftHip.x;
  const pEnd = stepDriverPose(enterState, 'enter_vehicle', 0.05, { transitionProgress: 1, blendLambda: 40 });
  assert.ok(pEnd.pelvisOffsetY < startPelvisY - 0.15, 'entering vehicle should lower pelvis onto seat');
  assert.ok(pEnd.leftHip.x < startHipX - 0.5, 'entering vehicle should flex hips into seated position');
});

test('atmosphere blend drives Rayleigh/Mie scattering, monsoon darkening, valley mist, and night Milky Way', () => {
  const clearNoon = evaluateAtmosphereBlend(0.85, 0.0, 0.14, 0.0, 0.0, 0.0, 0.0, 0.0);
  const sunset = evaluateAtmosphereBlend(0.12, 0.0, 0.22, 0.0, 0.0, 0.9, 0.0, 0.25);
  const heavyMonsoon = evaluateAtmosphereBlend(0.6, 0.95, 0.92, 0.0, 0.0, 0.0, 0.65, 0.5);
  const clearNight = evaluateAtmosphereBlend(-0.5, 0.0, 0.1, 1.0, 0.0, 0.0, 0.0, 0.0);
  const cloudyNight = evaluateAtmosphereBlend(-0.5, 0.8, 0.9, 1.0, 0.0, 0.0, 0.0, 0.0);

  assert.ok(clearNoon.rayleighStrength > 0.8, 'clear noon should have strong Rayleigh blue sky');
  assert.ok(sunset.mieStrength > clearNoon.mieStrength * 2.0, 'sunset should boost warm Mie scattering');
  assert.ok(sunset.beltOfVenusStrength > 0.4, 'dusk should reveal subtle anti-solar Belt of Venus');
  assert.ok(heavyMonsoon.cloudDarkness > clearNoon.cloudDarkness + 0.5, 'monsoon rain must darken cloud deck');
  assert.ok(heavyMonsoon.fogFar < clearNoon.fogFar - 200, 'monsoon rain should draw distant aerial haze closer');
  assert.ok(heavyMonsoon.lightningGlow > 0.5, 'storm flash should pass lightning glow to volumetric clouds');
  assert.ok(clearNight.milkyWayOpacity > 0.5, 'clear dark night should show Milky Way band');
  assert.equal(cloudyNight.milkyWayOpacity, 0, 'heavy monsoon clouds must hide the Milky Way');
});

test('surfaceHeightAt matches rendered road ribbons, tyres sit flush on ground, roll tilts downhill, and driver run/jump modes work', () => {
  // 1. Road ribbon lift check (tar +0.095m, mud +0.085m)
  const tarNode = sampleRoadByS(40);
  const tarBase = groundHeightAt(tarNode.x, tarNode.z);
  const tarSurf = surfaceHeightAt(tarNode.x, tarNode.z);
  assert.ok(Math.abs((tarSurf - tarBase) - 0.095) < 0.01, `expected tar lift ~0.095m, got ${tarSurf - tarBase}`);

  const mudNode = sampleRoadByS(MUD_FULL_S + 25);
  const mudBase = groundHeightAt(mudNode.x, mudNode.z);
  const mudSurf = surfaceHeightAt(mudNode.x, mudNode.z);
  assert.ok(Math.abs((mudSurf - mudBase) - 0.085) < 0.01, `expected mud lift ~0.085m, got ${mudSurf - mudBase}`);

  // 2. Tyre contact alignment & realistic deflection on road
  const spawn = getSpawnTransform();
  const car = createInitialVehicleState(spawn.x, surfaceHeightAt(spawn.x, spawn.z), spawn.z, spawn.heading);
  for (let i = 0; i < 60; i++) {
    stepVehiclePhysics(car, { throttle: 0, brake: 0, steer: 0, handbrake: true }, 1 / 60);
  }
  for (const w of car.wheels) {
    assert.ok(w.tyreDeflection >= 0.004 && w.tyreDeflection <= 0.045, `unexpected tyre deflection ${w.tyreDeflection}`);
    const expectedCenter = w.worldY + WHEEL_RADIUS - w.tyreDeflection;
    assert.ok(
      Math.abs(w.wheelCenterY - expectedCenter) < 0.003,
      `wheel center ${w.wheelCenterY} misaligned with ground contact ${expectedCenter}`
    );
  }

  // 3. Cross-slope roll sign: find a trail boulder placed on one side and confirm vehicle rolls downhill
  const boulders = getTrailBoulders();
  const sideRock = boulders.find((b) => b.climbable && b.height >= 0.16);
  assert.ok(sideRock);
  // Put vehicle heading +Z with rock under +X (left wheels) -> plusXY > minusXY -> roll > 0
  const rockGround = surfaceHeightAt(sideRock.x, sideRock.z);
  const tiltCar = createInitialVehicleState(sideRock.x - 0.86, rockGround, sideRock.z - 1.26, 0);
  for (let i = 0; i < 90; i++) {
    stepVehiclePhysics(tiltCar, { throttle: 0, brake: 0, steer: 0, handbrake: true }, 1 / 60);
  }
  assert.ok(tiltCar.roll > 0.02, `expected positive roll when +X wheels climb boulder, got ${tiltCar.roll}`);

  // 4. Driver pose solver supports run & jump cleanly
  const runState = createInitialDriverPoseState('run');
  let maxRunElbow = 0;
  let maxRunHip = 0;
  for (let i = 0; i < 60; i++) {
    const p = stepDriverPose(runState, 'run', 1 / 60, { walkSpeed: 6.8 });
    maxRunElbow = Math.max(maxRunElbow, Math.abs(p.leftElbow.x));
    maxRunHip = Math.max(maxRunHip, Math.abs(p.leftHip.x));
    assert.ok(Number.isFinite(p.leftHip.x) && Number.isFinite(p.pelvisOffsetY));
  }
  assert.ok(maxRunElbow > 1.0, `expected deep running elbow bend, got ${maxRunElbow}`);
  assert.ok(maxRunHip > 0.55, `expected athletic running hip swing, got ${maxRunHip}`);

  const jumpState = createInitialDriverPoseState('jump');
  const launchKnee = stepDriverPose(jumpState, 'jump', 0.1, { jumpPhase: 0.9, blendLambda: 30 }).leftKnee.x;
  const fallKnee = stepDriverPose(jumpState, 'jump', 0.1, { jumpPhase: -0.9, blendLambda: 30 }).leftKnee.x;
  assert.ok(launchKnee > fallKnee + 0.15, `jump launch (${launchKnee}) should tuck knees more than landing descent (${fallKnee})`);
});


