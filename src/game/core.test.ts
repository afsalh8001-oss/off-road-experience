import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPreset,
  createDefaultSettings,
  sanitizeSettings,
} from './settings';
import {
  getAltitudeMeters,
  getBiomeAt,
  getCompassLabel,
  getRoadInfo,
  getSpawnTransform,
  getStreamCrossings,
  groundHeightAt,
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
} from './physics';
import {
  computeSteeringHandTargets,
  solveTwoBoneIK,
  stepSteeringWheel,
  createInitialGearShiftState,
  startGearShift,
  stepGearShift,
  getHandForAction,
  createInitialHandActionState,
  startHandAction,
  releaseHandAction,
  stepHandAction,
  computeReverseGuideSample,
  computeReverseBeepInterval,
} from './drivingRealism';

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

  // Now holding throttle drives the car forward in 1st gear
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

