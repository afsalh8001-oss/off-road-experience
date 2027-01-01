import * as THREE from 'three';
import { createDynamicSkyEnvMap, type DynamicSkyEnvMap } from './atmosphere/realisticSky';
import {
  createInitialVehicleState,
  requestGearChange,
  stepVehiclePhysics,
  triggerIgnitionPress,
  triggerIgnitionRelease,
  type VehicleInput,
  type VehicleState,
} from './physics';
import {
  computeReverseBeepInterval,
  createInitialHandActionState,
  cycleHeadlightMode,
  cycleWiperMode,
  releaseHandAction,
  startHandAction,
  stepHandAction,
  type HandActionType,
  type HeadlightMode,
  type IgnitionPhase,
  type WiperMode,
} from './drivingRealism';
import { createDriverCharacter, type DriverCharacterRig } from './characters/driverCharacter';
import {
  getAltitudeMeters,
  getBiomeAt,
  getCompassDegrees,
  getCompassLabel,
  getRoadInfo,
  getSpawnTransform,
  getSummitLayout,
  getTrailDetailAt,
  groundHeightAt,
  surfaceHeightAt,
  sampleRoadByS,
  SUMMIT_PARKING_S,
  TAR_END_S,
  WORLD_RADIUS,
} from './worldMath';
import {
  acceptMission as acceptProgressMission,
  buyTeaSnack,
  buyUpgrade as buyProgressUpgrade,
  completeActiveMission,
  damageMissionCargo,
  loadProgress,
  MISSION_DEFS,
  recordSummitRun,
  saveProgress,
  type ActiveMissionState,
  type GameProgress,
  type MissionId,
  type UpgradeId,
} from './progression';
import { createProceduralTextureLibrary, loadExternalTextureSets } from './textures';
import { createVehicleRig } from './vehicleModel';
import { loadGlbVehicleRig } from './vehicles/glbVehicleLoader';
import { createMunnarWorld } from './worldBuilder';
import { createParticleSystem } from './particles';
import { createPostProcessingRig, type PostProcessingRig } from './postProcessing';
import { OffroadAudioEngine } from './audio';
import {
  createInitialWeatherState,
  evaluateDayNightLighting,
  getIndiaDateTime,
  getWeatherLabel,
  stepWeatherState,
  wrapHour,
  type IndiaClockInfo,
  type LightingPalette,
  type WeatherPhase,
  type WeatherState,
} from './dayNightWeather';
import type { CameraMode, GameSettings, PaintColorId, SurfaceType } from './settings';

export type GamePhase = 'loading' | 'title' | 'showroom' | 'playing' | 'paused';
export type ShowroomMode = 'exterior' | 'interior';
export type PhotoFilterId = 'natural' | 'golden' | 'monsoon' | 'vintage' | 'bw';

export interface HudSnapshot {
  speedKmh: number;
  rpm: number;
  gear: number;
  altitudeM: number;
  compassDir: string;
  compassDeg: number;
  surface: SurfaceType;
  lowRange: boolean;
  diffLock: boolean;
  headlights: boolean;
  headlightMode: HeadlightMode;
  passLight: boolean;
  domeLight: boolean;
  washerActive: boolean;
  wipers: boolean;
  wiperMode: WiperMode;
  handbrakeEngaged: boolean;
  doorsOpen: boolean;
  cameraMode: CameraMode;
  fps: number;
  distanceM: number;
  vehicleX: number;
  vehicleZ: number;
  heading: number;
  roadS: number;
  inBananaTrail: boolean;
  ignitionPhase: IgnitionPhase;
  clutchActive: boolean;
  shiftActive: boolean;
  indicatorDir: -1 | 0 | 1;
  notice: string | null;
  clockTime: string;
  clockDate: string;
  skyPhaseLabel: string;
  weatherPhase: WeatherPhase;
  weatherLabel: string;
  fogLights: boolean;
  // Hilltop Destination & Gameplay
  coins: number;
  isWalking: boolean;
  isSittingBench: boolean;
  interactionPrompt: string | null;
  nearSummitShop: boolean;
  shopOpen: boolean;
  cinematicTitle: string | null;
  photoMode: boolean;
  photoHour: number;
  photoFilter: PhotoFilterId;
  activeMission: ActiveMissionState | null;
  activeMissionLabel: string | null;
  trailTimeS: number;
  bestSummitTimeS: number | null;
  damageScore: number;
  winchOwned: boolean;
  winchActive: boolean;
  progress: GameProgress;
}

export interface EngineCallbacks {
  onLoadProgress: (progress: number, label: string) => void;
  onFirstFrameRendered?: () => void;
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onPhaseRequestPause: () => void;
  onQuickToggleSetting?: (key: 'muted') => void;
}

export class OffroadGameEngine {
  private container: HTMLElement;
  private callbacks: EngineCallbacks;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private isSoftwareGl: boolean;
  private textures: ReturnType<typeof createProceduralTextureLibrary>;
  private world: ReturnType<typeof createMunnarWorld>;
  private vehicleRig: ReturnType<typeof createVehicleRig>;
  private particles: ReturnType<typeof createParticleSystem>;
  private postProc: PostProcessingRig | null = null;
  private audio = new OffroadAudioEngine();
  private sunLight: THREE.DirectionalLight;
  private farShadowLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private ambientLight: THREE.AmbientLight;
  private dynamicSkyEnv: DynamicSkyEnvMap;
  private cubeCamera: THREE.CubeCamera | null = null;
  private cubeRT: THREE.WebGLCubeRenderTarget | null = null;
  private _envSunDir = new THREE.Vector3(0.74, 0.58, -0.34);
  private vehicleState: VehicleState;
  private weatherState: WeatherState = createInitialWeatherState('clear');
  private skyHourOffset = 0;
  private skyHourOverride: number | null = null;
  private clockCache: IndiaClockInfo = getIndiaDateTime();
  private clockTimer = 0;
  private lastPalette: LightingPalette = evaluateDayNightLighting(8.5, 0, 0.14, 0, 0);
  private shownElephantNotice = false;
  private elephantActive = false;
  private rainRippleTimer = 0;
  private skyBgColor = new THREE.Color('#c6d6da');
  private targetFogColor = new THREE.Color('#c6d6da');
  private targetHemiSky = new THREE.Color('#dcebff');
  private targetHemiGround = new THREE.Color('#828862');
  private targetAmbientColor = new THREE.Color('#eef2f5');
  private targetSunColor = new THREE.Color('#ffdf9e');
  private settings: GameSettings;
  private phase: GamePhase = 'loading';
  private showroomMode: ShowroomMode = 'exterior';
  private showroomOrbitYaw = 0.66;
  private showroomOrbitPitch = 0.16;
  private showroomOrbitDist = 6.8;
  private showroomInteriorYaw = 0;
  private showroomInteriorPitch = -0.14;
  private cameraMode: CameraMode = 'chase';
  private frameId = 0;
  private lastTime = 0;
  private elapsed = 0;
  private hudTimer = 0;
  private probeTimer = 0;
  private probeInitialized = false;
  private lastProbePos = new THREE.Vector3(1e9, 1e9, 1e9);
  private lastProbeHour = -999;
  private lastProbeRain = -1;
  private lastProbeCloud = -1;
  private exhaustTimer = 0;
  private rippleTimer = 0;
  private wheelParticleTimer = 0;
  private gravelCrunchTimer = 0;
  private lastTrackX = 1e9;
  private lastTrackZ = 1e9;
  private fpsFrames = 0;
  private fpsTimer = 0;
  private currentFps = 60;
  private lastFrameMs = 16.7;
  private noticeText: string | null = null;
  private noticeTimer = 0;
  private shownMudNotice = false;
  private shownStreamNotice = false;
  private firstFrameRendered = false;
  private firstFrameTimer = 0;
  private renderedFrames = 0;
  private disposed = false;
  private showroomSavedState: { doorsOpen: boolean; wipers: boolean; wiperMode: WiperMode; headlights: boolean } | null = null;
  private mudSaveAccum = 0;
  private lastSavedMudSig = '';
  private indicatorDir: -1 | 0 | 1 = 0;
  private prevWheelComp: [number, number, number, number] = [0.35, 0.35, 0.35, 0.35];
  private thudCooldown = 0;
  private hitCooldown = 0;
  private prevSpeedForHit = 0;
  private handAction = createInitialHandActionState();
  private hornHeld = false;
  private indicatorBlinkTimer = 0;
  private indicatorBlinkOn = false;
  private engineTempPct = 0.22;
  private lastShadowX = 1e9;
  private lastShadowZ = 1e9;
  private lastShadowYaw = 1e9;
  private shadowFrameCounter = 0;
  private shadowForceUpdate = true;
  private reverseBeepTimer = 0;
  private reverseDistanceM = 10;

  // Hilltop destination, walking, cinematic, photo mode, missions, upgrades & winch
  private progress: GameProgress = loadProgress();
  private isWalking = false;
  private isSittingBench = false;
  private walkPos = new THREE.Vector3();
  private prevWalkPos = new THREE.Vector3();
  private walkYaw = 0;
  private walkPitch = -0.05;
  private walkFacingYaw = 0;
  private walkVelY = 0;
  private walkAirY = 0;
  private walkGrounded = true;
  private walkCamYaw = 0;
  private walkCamPitch = 0.22;
  private walkCamPos = new THREE.Vector3();
  private walkCamLook = new THREE.Vector3();
  private walkCamInit = false;
  private _walkCamDesired = new THREE.Vector3();
  private _walkCamTarget = new THREE.Vector3();
  private _walkVehLocal = new THREE.Vector3();
  private worldDriver: DriverCharacterRig;
  private driverTransition: 'none' | 'enter' | 'exit' = 'none';
  private driverTransitionT = 0;
  private interactionPrompt: string | null = null;
  private nearSummitShop = false;
  private shopOpen = false;
  private cinematicActive = false;
  private cinematicTimer = 0;
  private summitVisitedThisRun = false;
  private photoMode = false;
  private photoPos = new THREE.Vector3();
  private photoYaw = 0;
  private photoPitch = -0.1;
  private photoHour = 9.0;
  private photoFilter: PhotoFilterId = 'natural';
  private winchActive = false;
  private winchAnchor = new THREE.Vector3();
  private winchLine: THREE.Line;
  private winchLineGeo: THREE.BufferGeometry;
  private winchTickTimer = 0;
  private trailTimeS = 0;
  private trailRunning = false;
  private trailDamageScore = 0;

  // Live low-res render targets & cameras (round-robin 1 mirror/frame; reverse cam only in R gear!)
  private mirrorRearRT: THREE.WebGLRenderTarget;
  private mirrorLeftRT: THREE.WebGLRenderTarget;
  private mirrorRightRT: THREE.WebGLRenderTarget;
  private mirrorRearCam: THREE.PerspectiveCamera;
  private mirrorLeftCam: THREE.PerspectiveCamera;
  private mirrorRightCam: THREE.PerspectiveCamera;
  private reverseCamRT: THREE.WebGLRenderTarget;
  private reverseCam: THREE.PerspectiveCamera;
  private mirrorSlot = 0;
  private mirrorFrameCounter = 0;
  private mirrorForceNext = true;
  private lastMirrorX = 1e9;
  private lastMirrorZ = 1e9;
  private lastMirrorYaw = 1e9;
  private lastInternalW = 0;
  private lastInternalH = 0;

  // Input state
  private keys = new Set<string>();
  private touchInput: VehicleInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, clutch: false };
  private cameraYawOffset = 0;
  private cameraPitchOffset = 0;
  private pointerDown = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private readonly _raycaster = new THREE.Raycaster();
  private readonly _ndc = new THREE.Vector2();
  private readonly _auxLocal = new THREE.Vector3();
  private readonly _auxLook = new THREE.Vector3();

  // Reusable scratch math (zero GC per frame)
  private readonly _camPos = new THREE.Vector3();
  private readonly _camTarget = new THREE.Vector3();
  private readonly _camFwd = new THREE.Vector3();
  private readonly _camUp = new THREE.Vector3();
  private readonly _desiredCamPos = new THREE.Vector3();
  private readonly _desiredLook = new THREE.Vector3();
  private readonly _exhaustWorld = new THREE.Vector3();
  private readonly _sunWorld = new THREE.Vector3();
  private readonly _proj = new THREE.Vector3();
  private readonly _tmpMat = new THREE.Quaternion();
  private readonly _shadowUp = new THREE.Vector3(0, 1, 0);
  private readonly _shadowRight = new THREE.Vector3();
  private readonly _shadowOrthoUp = new THREE.Vector3();
  private readonly _shadowFwd = new THREE.Vector3();
  private readonly _shadowTarget = new THREE.Vector3();
  private readonly _bufSize = new THREE.Vector2();

  constructor(
    container: HTMLElement,
    initialSettings: GameSettings,
    callbacks: EngineCallbacks
  ) {
    this.container = container;
    this.settings = initialSettings;
    this.callbacks = callbacks;

    // 1. Probe for software WebGL (SwiftShader/llvmpipe) to scale cost cleanly
    this.isSoftwareGl = detectSoftwareGl();

    const width = Math.max(320, container.clientWidth || window.innerWidth);
    const height = Math.max(240, container.clientHeight || window.innerHeight);

    this.callbacks.onLoadProgress(12, 'Initializing WebGL2 renderer');

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    const { width: internalW, height: internalH } = this.computeInternalRenderSize(width, height);
    this.lastInternalW = internalW;
    this.lastInternalH = internalH;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(internalW, internalH, false);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    // Thin distant atmospheric fog — ZERO washout anywhere in the near/mid driving view (<165m)!
    this.scene.background = new THREE.Color('#c6d6da');
    this.scene.fog = new THREE.Fog('#c6d6da', 165, 740);

    this.camera = new THREE.PerspectiveCamera(62, width / height, 0.25, 1050);

    // 2. Dynamic procedural sky reflection envMap (strictly for glossy vehicle paint, glass, mirrors, water & wet roads)
    this.dynamicSkyEnv = createDynamicSkyEnvMap();
    this.scene.environment = null;

    // 3. Natural outdoor lighting dynamically modulated by IST time-of-day & monsoon weather
    this.hemiLight = new THREE.HemisphereLight(0xdcebff, 0x828862, 1.45);
    this.scene.add(this.hemiLight);

    this.ambientLight = new THREE.AmbientLight(0xeef2f5, 0.28);
    this.scene.add(this.ambientLight);

    // Single primary sun / moonlight key light
    this.sunLight = new THREE.DirectionalLight(0xffdf9e, 3.25);
    this.sunLight.castShadow = !this.isSoftwareGl && initialSettings.effects.shadows;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 145;
    const dNear = 28;
    this.sunLight.shadow.camera.left = -dNear;
    this.sunLight.shadow.camera.right = dNear;
    this.sunLight.shadow.camera.top = dNear;
    this.sunLight.shadow.camera.bottom = -dNear;
    this.sunLight.shadow.bias = -0.00035;
    this.sunLight.shadow.normalBias = 0.055;
    this.sunLight.shadow.radius = 2.8;
    this.scene.add(this.sunLight, this.sunLight.target);

    // Secondary far shadow cascade light with matched frustum & bias (prevents acne/shimmer on High preset)
    this.farShadowLight = new THREE.DirectionalLight(0xffe0aa, 0.0);
    this.farShadowLight.castShadow = false;
    this.farShadowLight.shadow.mapSize.set(2048, 2048);
    this.farShadowLight.shadow.camera.near = 1;
    this.farShadowLight.shadow.camera.far = 260;
    const dFar = 95;
    this.farShadowLight.shadow.camera.left = -dFar;
    this.farShadowLight.shadow.camera.right = dFar;
    this.farShadowLight.shadow.camera.top = dFar;
    this.farShadowLight.shadow.camera.bottom = -dFar;
    this.farShadowLight.shadow.bias = -0.0005;
    this.farShadowLight.shadow.normalBias = 0.08;
    this.farShadowLight.shadow.radius = 2;
    this.scene.add(this.farShadowLight, this.farShadowLight.target);

    // 4. Procedural 1K PBR Textures (+ optional user-dropped 1K-2K overrides from public/textures/manifest.json)
    this.callbacks.onLoadProgress(36, 'Generating PBR surfaces');
    const maxAniso = this.isSoftwareGl ? 1 : this.renderer.capabilities.getMaxAnisotropy();
    this.textures = createProceduralTextureLibrary(maxAniso, this.isSoftwareGl);
    void loadExternalTextureSets(this.textures, maxAniso);

    // 5. Munnar Hills Open World
    this.callbacks.onLoadProgress(60, 'Sculpting Munnar hills & plantations');
    this.world = createMunnarWorld(this.textures, this.isSoftwareGl);
    this.world.setEnvMap(this.dynamicSkyEnv.texture);
    this.scene.add(this.world.group);

    // 6. Hero Boxy 4x4 Vehicle + Cockpit Interior (optional ?startS=<m> query param lets users jump straight to trail sections)
    this.callbacks.onLoadProgress(78, 'Assembling 4x4 expedition rig');
    let spawn = getSpawnTransform();
    try {
      const params = new URLSearchParams(window.location.search);
      const qs = params.get('startS');
      if (qs) {
        const parsed = Number(qs);
        if (Number.isFinite(parsed)) {
          const clampedS = Math.max(14, Math.min(755, parsed));
          const rn = sampleRoadByS(clampedS);
          spawn = { x: rn.x, y: groundHeightAt(rn.x, rn.z), z: rn.z, heading: Math.atan2(rn.tx, rn.tz) };
        }
      }
      const qHour = params.get('skyHour');
      if (qHour !== null && qHour !== '') {
        const h = Number(qHour);
        if (Number.isFinite(h)) {
          this.skyHourOverride = wrapHour(h);
        }
      }
      const qWeather = params.get('weather') as WeatherPhase | null;
      const validWeathers: WeatherPhase[] = ['clear', 'gathering', 'drizzle', 'heavy_rain', 'clearing', 'mist'];
      if (qWeather && validWeathers.includes(qWeather)) {
        this.weatherState = createInitialWeatherState(qWeather);
      }
      if (params.get('camera') === 'cockpit') {
        this.cameraMode = 'cockpit';
      }
    } catch {
      // ignore query parse errors
    }
    // Apply initial sky & lighting palette immediately so frame 1 matches requested IST time/weather
    const initSkyHour = this.skyHourOverride !== null ? this.skyHourOverride : this.clockCache.hourFloat;
    this.lastPalette = evaluateDayNightLighting(
      initSkyHour,
      this.weatherState.rainIntensity,
      this.weatherState.cloudCover,
      0,
      this.weatherState.phase === 'mist' ? 1 : 0
    );
    this.applyLightingPaletteImmediate(this.lastPalette);
    this._envSunDir.set(this.lastPalette.sunDir[0], this.lastPalette.sunDir[1], this.lastPalette.sunDir[2]).normalize();
    this.dynamicSkyEnv.update({
      skyHour: initSkyHour,
      palette: this.lastPalette,
      sunDir: this._envSunDir,
      rainIntensity: this.weatherState.rainIntensity,
      cloudCover: this.weatherState.cloudCover,
      lightningFlash: 0,
      force: true,
    });
    this.vehicleState = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
    const spawnRoad = getRoadInfo(spawn.x, spawn.z);
    this.vehicleState.surface = spawnRoad.surface;
    if (spawnRoad.s > TAR_END_S + 8) {
      this.shownMudNotice = true;
    }
    if (spawnRoad.s >= SUMMIT_PARKING_S - 18) {
      this.vehicleState.vx = 0;
      this.vehicleState.vz = 0;
      this.vehicleState.speed = 0;
      this.vehicleState.speedKmh = 0;
      this.vehicleState.handbrakeSmoothed = 1;
    }
    this.vehicleRig = createVehicleRig(this.textures, this.isSoftwareGl, initialSettings.paintColor);
    this.vehicleRig.setEnvMap(this.dynamicSkyEnv.texture);
    this.vehicleRig.setRoofLightsEnabled?.(this.progress.upgrades.roofLights);
    this.loadPersistentMudState();
    this.scene.add(this.vehicleRig.root);

    // Full-body world driver character for walking, idle, bench sitting & entering/exiting vehicle
    this.worldDriver = createDriverCharacter(this.isSoftwareGl);
    this.worldDriver.root.visible = false;
    this.scene.add(this.worldDriver.root);

    // Steel electric winch cable line (hidden until winch upgrade is engaged with [K])
    this.winchLineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const winchMat = new THREE.LineBasicMaterial({ color: 0xc8d0d6, linewidth: 2 });
    this.winchLine = new THREE.Line(this.winchLineGeo, winchMat);
    this.winchLine.visible = false;
    this.winchLine.frustumCulled = false;
    this.scene.add(this.winchLine);

    // Low-resolution live reflection targets for Rear-View, Left/Right Wing Mirrors, and Reverse Camera
    const mkRT = (w: number, h: number) =>
      new THREE.WebGLRenderTarget(w, h, {
        type: THREE.UnsignedByteType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
        depthBuffer: true,
        stencilBuffer: false,
      });
    this.mirrorRearRT = mkRT(160, 96);
    this.mirrorLeftRT = mkRT(128, 160);
    this.mirrorRightRT = mkRT(128, 160);
    this.reverseCamRT = mkRT(256, 160);

    this.mirrorRearCam = new THREE.PerspectiveCamera(48, 160 / 96, 0.35, 320);
    this.mirrorLeftCam = new THREE.PerspectiveCamera(44, 128 / 160, 0.35, 280);
    this.mirrorRightCam = new THREE.PerspectiveCamera(44, 128 / 160, 0.35, 280);
    this.reverseCam = new THREE.PerspectiveCamera(104, 256 / 160, 0.25, 160);

    this.vehicleRig.setMirrorTexture('rear', this.mirrorRearRT.texture);
    this.vehicleRig.setMirrorTexture('left', this.mirrorLeftRT.texture);
    this.vehicleRig.setMirrorTexture('right', this.mirrorRightRT.texture);

    // Dynamic CubeCamera reflection probe (GPU Medium/High) — far plane 1200 captures the full 950m volumetric sky dome!
    if (!this.isSoftwareGl) {
      this.cubeRT = new THREE.WebGLCubeRenderTarget(128, {
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
      });
      this.cubeCamera = new THREE.CubeCamera(0.6, 1200, this.cubeRT);
      this.scene.add(this.cubeCamera);
    }

    // 7. Particles & Mist
    this.particles = createParticleSystem(this.textures);
    this.scene.add(this.particles.group);

    // 8. Post-processing (EffectComposer at full internal 4K on GPU; skipped on CPU software WebGL)
    if (!this.isSoftwareGl) {
      this.postProc = createPostProcessingRig(this.renderer, this.scene, this.camera, internalW, internalH);
    }

    // Set initial camera for cinematic hills shot
    this.vehicleRig.updateFromState(this.vehicleState, true);
    this.positionTitleCamera(0, true);
    this.callbacks.onLoadProgress(92, 'Warming shaders');

    if (!this.isSoftwareGl) {
      try {
        this.renderer.compile(this.scene, this.camera);
      } catch {
        // ignore harmless compile hints
      }
    }

    this.audio.setMix({
      master: initialSettings.volume,
      engine: initialSettings.engineVolume,
      effects: initialSettings.effectsVolume,
      environment: initialSettings.environmentVolume,
      muted: initialSettings.muted,
    });
    this.bindEvents();
    this.applySettings(initialSettings);

    this.callbacks.onLoadProgress(96, 'Rendering first frame');
    this.lastTime = performance.now();
    this.emitHud();
    (window as unknown as { __oreStats?: () => Record<string, number | string | boolean> }).__oreStats = () => this.getRenderStats();
    void this.tryAutoLoadVehicleModel();
    this.loop();
  }

  private async tryAutoLoadVehicleModel(): Promise<void> {
    try {
      const res = await fetch('/models/manifest.json', { cache: 'no-store' });
      if (!res.ok) return;
      const manifest = (await res.json()) as { playerVehicle?: string | null };
      if (!manifest || typeof manifest.playerVehicle !== 'string' || !manifest.playerVehicle.trim()) {
        return;
      }
      await this.loadVehicleGlb(manifest.playerVehicle.trim());
    } catch {
      // Manifest missing or network unavailable; stay cleanly on procedural 4x4 rig
    }
  }

  private computeInternalRenderSize(viewportW: number, viewportH: number): { width: number; height: number } {
    const dpr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    let targetW = Math.max(320, Math.round(viewportW * dpr));
    let targetH = Math.max(240, Math.round(viewportH * dpr));
    const scale = Math.min(1, 1920 / targetW, 1080 / targetH);
    targetW = Math.max(320, Math.round(targetW * scale));
    targetH = Math.max(240, Math.round(targetH * scale));
    return { width: targetW, height: targetH };
  }

  public getRenderStats(): Record<string, number | string | boolean> {
    this.renderer.getDrawingBufferSize(this._bufSize);
    return {
      fps: this.currentFps,
      frameMs: Math.round(this.lastFrameMs),
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      frames: this.renderedFrames,
      gear: this.vehicleState.gear,
      handBlend: Math.round(this.handAction.blend * 100) / 100,
      reverseDistM: Math.round(this.reverseDistanceM * 100) / 100,
      mirrorSlot: this.mirrorSlot,
      skyHour: Math.round(this.lastPalette.skyHour * 100) / 100,
      weatherPhase: this.weatherState.phase,
      rainIntensity: Math.round(this.weatherState.rainIntensity * 100) / 100,
      fogLights: this.vehicleState.fogLights,
      headlightMode: this.vehicleState.headlightMode,
      passLight: this.vehicleState.passLight,
      domeLight: this.vehicleState.domeLight,
      washerActive: this.vehicleState.washerActive,
      wipers: this.vehicleState.wipers,
      wiperMode: this.vehicleState.wiperMode,
      handbrakeEngaged: this.vehicleState.handbrakeEngaged,
      mudBuildup: Math.round(this.vehicleState.mudBuildup * 100) / 100,
      mudDryness: Math.round(this.vehicleState.mudDryness * 100) / 100,
      mudHood: Math.round(this.vehicleState.mudHood * 100) / 100,
      mudSides: Math.round(this.vehicleState.mudSides * 100) / 100,
      mudGlass: Math.round(this.vehicleState.mudGlass * 100) / 100,
      wheelMud: Math.round(this.vehicleState.wheelMud * 100) / 100,
      ...(this.vehicleRig.getMudTelemetry?.() ?? {}),
      elephantActive: this.elephantActive,
      clockIST: this.clockCache.timeLabel,
      summitReached: this.progress.seenSummitCinematic,
      isWalking: this.isWalking,
      coins: this.progress.coins,
      activeMissionId: this.progress.activeMission?.id ?? '',
      photoMode: this.photoMode,
      internalWidth: Math.round(this._bufSize.x),
      internalHeight: Math.round(this._bufSize.y),
      targetInternalRes: `${this.lastInternalW}x${this.lastInternalH}`,
      clusterRes: '2048x768',
      screenRes: '2048x1024',
      anisotropy: this.isSoftwareGl ? 1 : Math.min(16, this.renderer.capabilities.getMaxAnisotropy()),
    };
  }

  public setPhase(phase: GamePhase): void {
    const prevPhase = this.phase;
    if (prevPhase === 'showroom' && phase !== 'showroom' && this.showroomSavedState) {
      this.vehicleState.doorsOpen = this.showroomSavedState.doorsOpen;
      this.vehicleState.doorAngle = this.showroomSavedState.doorsOpen ? 1.02 : 0;
      this.vehicleState.wipers = this.showroomSavedState.wipers;
      this.vehicleState.wiperMode = this.showroomSavedState.wiperMode;
      if (!this.showroomSavedState.wipers) {
        this.vehicleState.wiperPhase = 0;
      }
      this.vehicleState.headlights = this.showroomSavedState.headlights;
      this.showroomSavedState = null;
    }
    this.phase = phase;
    triggerIgnitionRelease(this.vehicleState);
    if (phase === 'playing') {
      this.audio.unlock();
      this.keys.clear();
      this.pointerDown = false;
      this.cameraYawOffset = 0;
      this.cameraPitchOffset = 0;
      this.vehicleRig.setShowHands(true);
      this.positionChaseOrCockpitCamera(1, true);
      if (this.vehicleState.ignitionPhase === 'off') {
        this.showNotice('Hold [I] 1s to start · [Space] Handbrake · Q/E Gears · Shift Clutch', 4.5);
      }
    } else if (phase === 'showroom') {
      if (prevPhase !== 'showroom') {
        this.showroomSavedState = {
          doorsOpen: this.vehicleState.doorsOpen,
          wipers: this.vehicleState.wipers,
          wiperMode: this.vehicleState.wiperMode,
          headlights: this.vehicleState.headlights,
        };
      }
      this.keys.clear();
      this.pointerDown = false;
      this.showroomMode = 'exterior';
      this.showroomOrbitYaw = 0.66;
      this.showroomOrbitPitch = 0.16;
      this.showroomOrbitDist = 6.8;
      this.showroomInteriorYaw = 0;
      this.showroomInteriorPitch = -0.14;
      this.vehicleRig.setShowHands(true);
      this.positionShowroomCamera(1, true);
    } else if (phase === 'title') {
      this.keys.clear();
      this.pointerDown = false;
      this.vehicleRig.setShowHands(true);
      this.positionTitleCamera(this.elapsed, true);
    }
    this.emitHud();
  }

  public setShowroomMode(mode: ShowroomMode): void {
    this.showroomMode = mode;
    this.pointerDown = false;
    this.showroomInteriorYaw = 0;
    this.showroomInteriorPitch = -0.14;
    this.vehicleRig.setShowHands(mode !== 'interior');
    if (this.phase === 'showroom') {
      this.positionShowroomCamera(1, true);
    }
    this.audio.playClick(mode === 'interior' ? 640 : 540);
    this.emitHud();
  }

  public setPaintColor(id: PaintColorId): void {
    this.settings = { ...this.settings, paintColor: id };
    this.vehicleRig.setPaintColor(id);
    this.audio.playClick(620);
  }

  public async loadVehicleGlb(source: string | File): Promise<string> {
    const result = await loadGlbVehicleRig(
      source,
      this.textures,
      this.isSoftwareGl,
      this.settings.paintColor
    );
    if (this.disposed) {
      result.rig.dispose();
      return '';
    }
    const oldRig = this.vehicleRig;
    this.scene.remove(oldRig.root);
    oldRig.dispose();

    this.vehicleRig = result.rig;
    this.vehicleRig.setEnvMap(
      !this.isSoftwareGl && this.cubeRT && this.probeInitialized
        ? this.cubeRT.texture
        : this.dynamicSkyEnv.texture
    );
    this.vehicleRig.setShowHands(this.phase !== 'showroom' || this.showroomMode !== 'interior');
    this.vehicleRig.setMirrorTexture('rear', this.mirrorRearRT.texture);
    this.vehicleRig.setMirrorTexture('left', this.mirrorLeftRT.texture);
    this.vehicleRig.setMirrorTexture('right', this.mirrorRightRT.texture);
    this.vehicleRig.setRoofLightsEnabled?.(this.progress.upgrades.roofLights);
    this.vehicleRig.updateFromState(this.vehicleState, true);
    this.scene.add(this.vehicleRig.root);
    this.shadowForceUpdate = true;

    const { summary } = result;
    const msg = `Loaded GLB (${summary.meshes} meshes, ${Math.round(summary.fullTriangles / 1000)}k->${Math.round(summary.proxyTriangles / 1000)}k proxy tris, ${summary.detectedWheels}W/${summary.detectedDoors}D/${summary.detectedWipers}Wp${summary.removedBrandNodes > 0 ? `, ${summary.removedBrandNodes} badges removed` : ''})`;
    this.showNotice(msg, 4.5);
    this.emitHud();
    return msg;
  }

  public triggerHandAction(action: HandActionType, held = false): void {
    startHandAction(this.handAction, action, held);
  }

  public toggleDoors(): void {
    this.vehicleState.doorsOpen = !this.vehicleState.doorsOpen;
    this.triggerHandAction('door');
    this.shadowForceUpdate = true;
    this.audio.unlock();
    this.audio.playDoor(this.vehicleState.doorsOpen);
    if (this.phase === 'playing') {
      this.showNotice(this.vehicleState.doorsOpen ? 'Doors Opened' : 'Doors Closed', 1.6);
    }
    this.emitHud();
  }

  public toggleIndicator(side: -1 | 1): void {
    this.indicatorDir = this.indicatorDir === side ? 0 : side;
    this.indicatorBlinkTimer = 0;
    this.indicatorBlinkOn = this.indicatorDir !== 0;
    this.triggerHandAction('lights');
    this.audio.unlock();
    this.audio.playClick(this.indicatorDir === 0 ? 480 : 690);
    this.emitHud();
  }

  public applySettings(next: GameSettings): void {
    this.settings = next;
    this.vehicleRig.setPaintColor(next.paintColor);
    this.audio.setMix({
      master: next.volume,
      engine: next.engineVolume,
      effects: next.effectsVolume,
      environment: next.environmentVolume,
      muted: next.muted,
    });
    const shadowsOn = !this.isSoftwareGl;
    this.renderer.shadowMap.enabled = shadowsOn;
    this.sunLight.castShadow = shadowsOn;
    this.farShadowLight.castShadow = shadowsOn && next.preset === 'high';
    const targetShadowSize = next.preset === 'low' ? 512 : next.preset === 'medium' ? 1024 : 2048;
    if (this.sunLight.shadow.mapSize.x !== targetShadowSize && !this.isSoftwareGl) {
      this.sunLight.shadow.mapSize.set(targetShadowSize, targetShadowSize);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
    }
    this.world.setPreset(next.preset);
    this.postProc?.setPreset(next.preset);
    // Keep display native resolution capped at 1920x1080 across all presets (skip resize if unchanged)
    const w = Math.max(320, this.container.clientWidth || window.innerWidth);
    const h = Math.max(240, this.container.clientHeight || window.innerHeight);
    const { width: iw, height: ih } = this.computeInternalRenderSize(w, h);
    if (iw !== this.lastInternalW || ih !== this.lastInternalH) {
      this.lastInternalW = iw;
      this.lastInternalH = ih;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(iw, ih, false);
      this.postProc?.resize(iw, ih, 1);
    }
    // Keep vehicle headlights active across all quality presets
    for (const s of this.vehicleRig.headlightSpots) {
      s.visible = true;
    }
    this.shadowForceUpdate = true;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    this.cameraYawOffset = 0;
    this.cameraPitchOffset = 0;
    this.audio.playClick(760);
    this.emitHud();
  }

  public toggleCamera(): void {
    this.setCameraMode(this.cameraMode === 'chase' ? 'cockpit' : 'chase');
  }

  public toggleHeadlights(): void {
    const next = cycleHeadlightMode(this.vehicleState.headlightMode);
    this.vehicleState.headlightMode = next;
    this.vehicleState.headlights = next !== 'off';
    this.triggerHandAction('lights');
    this.audio.playClick(next === 'high' ? 680 : next === 'low' ? 580 : 450);
    this.showNotice(
      next === 'high' ? 'Headlights: HIGH BEAM' : next === 'low' ? 'Headlights: LOW BEAM' : 'Headlights: OFF',
      1.6
    );
    this.emitHud();
  }

  public setPassLight(active: boolean): void {
    if (this.vehicleState.passLight === active) return;
    this.vehicleState.passLight = active;
    if (active) {
      this.triggerHandAction('lights', true);
      this.audio.playClick(740);
    } else {
      releaseHandAction(this.handAction, 'lights');
    }
    this.emitHud();
  }

  public toggleDomeLight(): void {
    this.vehicleState.domeLight = !this.vehicleState.domeLight;
    this.triggerHandAction('dome');
    this.audio.playClick(this.vehicleState.domeLight ? 640 : 480);
    this.showNotice(this.vehicleState.domeLight ? 'Cabin Dome Light ON' : 'Cabin Dome Light OFF', 1.6);
    this.emitHud();
  }

  public triggerWasher(): void {
    this.audio.unlock();
    this.vehicleState.washerTimer = 2.3;
    this.vehicleState.washerActive = true;
    this.triggerHandAction('washer');
    this.audio.playWasherSpray();
    this.showNotice('Windscreen Washer Spray', 1.6);
    this.emitHud();
  }

  public toggleFogLights(): void {
    this.vehicleState.fogLights = !this.vehicleState.fogLights;
    this.triggerHandAction('lights');
    this.audio.playClick(this.vehicleState.fogLights ? 660 : 490);
    this.showNotice(this.vehicleState.fogLights ? 'Fog Lamps ON' : 'Fog Lamps OFF', 1.6);
    this.emitHud();
  }

  public advanceSkyTime(hours = 2): void {
    this.skyHourOffset = wrapHour(this.skyHourOffset + hours);
    const base = this.skyHourOverride !== null ? this.skyHourOverride : this.clockCache.hourFloat;
    const skyH = wrapHour(base + this.skyHourOffset);
    const hh = String(Math.floor(skyH)).padStart(2, '0');
    const mm = String(Math.floor((skyH % 1) * 60)).padStart(2, '0');
    const p = evaluateDayNightLighting(skyH, this.weatherState.rainIntensity, this.weatherState.cloudCover, 0, 0);
    this.audio.playClick(720);
    this.showNotice(`Sky: ${hh}:${mm} · ${p.phaseLabel} (Dashboard clock stays real IST)`, 2.8);
    this.emitHud();
  }

  public toggleWipers(): void {
    const next = cycleWiperMode(this.vehicleState.wiperMode);
    this.vehicleState.wiperMode = next;
    this.vehicleState.wipers = next !== 'off';
    this.triggerHandAction('wipers');
    this.audio.playClick(next === 'fast' ? 660 : next === 'slow' ? 520 : 410);
    this.showNotice(`Wipers: ${next.toUpperCase()}`, 1.5);
    this.emitHud();
  }

  public toggleHandbrake(): void {
    this.audio.unlock();
    const next = !this.vehicleState.handbrakeEngaged;
    this.vehicleState.handbrakeEngaged = next;
    this.triggerHandAction('handbrake');
    this.audio.playHandbrake(next);
    this.showNotice(next ? 'Handbrake ENGAGED' : 'Handbrake RELEASED', 1.6);
    this.emitHud();
  }

  private loadPersistentMudState(): void {
    try {
      const raw = window.localStorage.getItem('offroad_experience_mud_v1');
      if (!raw) return;
      const data = JSON.parse(raw) as Record<string, unknown>;
      if (!data || data.version !== 1) return;
      const num = (k: string, def = 0) => {
        const v = Number(data[k]);
        return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : def;
      };
      this.vehicleState.mudBuildup = num('mudBuildup');
      this.vehicleState.mudDryness = num('mudDryness', 0.7);
      this.vehicleState.mudHood = num('mudHood');
      this.vehicleState.mudSides = num('mudSides');
      this.vehicleState.mudGlass = num('mudGlass');
      this.vehicleState.wheelMud = num('wheelMud');
      this.vehicleRig.hydrateMudState?.(
        data as Parameters<NonNullable<typeof this.vehicleRig.hydrateMudState>>[0],
        Array.isArray(data.windshieldSplats)
          ? (data.windshieldSplats as Parameters<NonNullable<typeof this.vehicleRig.hydrateMudState>>[1])
          : undefined,
        typeof data.windshieldSmear === 'number' ? data.windshieldSmear : 0
      );
    } catch {
      // Ignore corrupt or restricted localStorage safely
    }
  }

  private savePersistentMudState(force = false): void {
    try {
      const s = this.vehicleState;
      const rigData = this.vehicleRig.serializeMudState?.();
      const sig = `${Math.round(s.mudBuildup * 50)}:${Math.round(s.mudDryness * 20)}:${Math.round(s.mudHood * 50)}:${Math.round(s.mudSides * 50)}:${Math.round(s.mudGlass * 50)}:${Math.round(s.wheelMud * 50)}:${rigData?.windshieldSplats.length ?? 0}:${Math.round((rigData?.windshieldSmear ?? 0) * 20)}`;
      if (!force && sig === this.lastSavedMudSig) return;
      this.lastSavedMudSig = sig;
      const payload = {
        version: 1,
        mudBuildup: s.mudBuildup,
        mudDryness: s.mudDryness,
        mudHood: s.mudHood,
        mudSides: s.mudSides,
        mudGlass: s.mudGlass,
        wheelMud: s.wheelMud,
        ...(rigData?.mask ?? {}),
        windshieldSplats: rigData?.windshieldSplats ?? [],
        windshieldSmear: rigData?.windshieldSmear ?? 0,
      };
      window.localStorage.setItem('offroad_experience_mud_v1', JSON.stringify(payload));
    } catch {
      // Quota or privacy mode — fail silently without interrupting driving
    }
  }

  public toggleLowRange(): void {
    this.vehicleState.lowRange = !this.vehicleState.lowRange;
    this.triggerHandAction('transfer');
    this.audio.playClick(this.vehicleState.lowRange ? 380 : 620);
    this.showNotice(this.vehicleState.lowRange ? '4L Low Range Engaged' : '4H High Range Engaged', 2.0);
    this.emitHud();
  }

  public toggleDiffLocks(): void {
    const next = !(this.vehicleState.diffLockFront || this.vehicleState.diffLockRear);
    this.vehicleState.diffLockFront = next;
    this.vehicleState.diffLockRear = next;
    this.triggerHandAction('diff');
    this.audio.playClick(next ? 420 : 680);
    this.showNotice(next ? 'Front & Rear Diff Locks ON' : 'Diff Locks Open', 2.0);
    this.emitHud();
  }

  public honkHorn(): void {
    this.triggerHandAction('horn');
    this.audio.unlock();
    this.audio.playHorn();
  }

  public setHornHeld(held: boolean): void {
    this.hornHeld = held;
    this.audio.setHornHeld(held);
    if (held) {
      this.audio.unlock();
      this.triggerHandAction('horn', true);
    } else {
      releaseHandAction(this.handAction, 'horn');
    }
  }

  public pressIgnition(): void {
    this.audio.unlock();
    const prevPhase = this.vehicleState.ignitionPhase;
    this.triggerHandAction('ignition', true);
    this.audio.playIgnitionClick();
    triggerIgnitionPress(this.vehicleState);
    if (prevPhase === 'running' && this.vehicleState.ignitionPhase === 'off') {
      this.audio.playShutdown();
      this.showNotice('Engine Off', 1.6);
    } else if (prevPhase === 'off' && this.vehicleState.ignitionPhase === 'on') {
      this.showNotice('Ignition ON — hold [I] 1s to crank starter', 2.8);
    }
    this.emitHud();
  }

  public releaseIgnition(): void {
    releaseHandAction(this.handAction, 'ignition');
    triggerIgnitionRelease(this.vehicleState);
    this.emitHud();
  }

  public shiftGear(delta: -1 | 1): void {
    this.audio.unlock();
    if (requestGearChange(this.vehicleState, delta)) {
      this.emitHud();
    }
  }

  public resetToRoad(): void {
    this.isWalking = false;
    this.isSittingBench = false;
    this.walkAirY = 0;
    this.walkVelY = 0;
    this.walkGrounded = true;
    this.walkCamInit = false;
    this.winchActive = false;
    this.winchLine.visible = false;
    const targetS = Math.max(14, Math.min(748, this.vehicleState.roadS));
    const n = sampleRoadByS(targetS);
    const y = surfaceHeightAt(n.x, n.z);
    const fresh = createInitialVehicleState(n.x, y, n.z, Math.atan2(n.tx, n.tz));
    fresh.headlights = this.vehicleState.headlights;
    fresh.headlightMode = this.vehicleState.headlightMode;
    fresh.domeLight = this.vehicleState.domeLight;
    fresh.fogLights = this.vehicleState.fogLights;
    fresh.wipers = this.vehicleState.wipers;
    fresh.wiperMode = this.vehicleState.wiperMode;
    fresh.handbrakeEngaged = this.vehicleState.handbrakeEngaged;
    fresh.lowRange = this.vehicleState.lowRange;
    fresh.diffLockFront = this.vehicleState.diffLockFront;
    fresh.diffLockRear = this.vehicleState.diffLockRear;
    fresh.distanceTraveled = this.vehicleState.distanceTraveled;
    // Preserve persistent mud across track recovery (mud only washes off in water!)
    fresh.mudBuildup = this.vehicleState.mudBuildup;
    fresh.mudDryness = this.vehicleState.mudDryness;
    fresh.mudHood = this.vehicleState.mudHood;
    fresh.mudSides = this.vehicleState.mudSides;
    fresh.mudGlass = this.vehicleState.mudGlass;
    fresh.wheelMud = this.vehicleState.wheelMud;
    this.vehicleState = fresh;
    this.positionChaseOrCockpitCamera(1, true);
    this.showNotice('Recovered to track', 1.8);
    this.emitHud();
  }

  public restartFromStart(): void {
    const spawn = getSpawnTransform();
    this.vehicleState = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
    this.shownMudNotice = false;
    this.shownStreamNotice = false;
    this.isWalking = false;
    this.isSittingBench = false;
    this.walkAirY = 0;
    this.walkVelY = 0;
    this.walkGrounded = true;
    this.walkCamInit = false;
    this.shopOpen = false;
    this.cinematicActive = false;
    this.cinematicTimer = 0;
    this.summitVisitedThisRun = false;
    this.photoMode = false;
    this.winchActive = false;
    this.winchLine.visible = false;
    this.trailTimeS = 0;
    this.trailRunning = false;
    this.trailDamageScore = 0;
    this.noticeText = null;
    this.noticeTimer = 0;
    this.cameraYawOffset = 0;
    this.cameraPitchOffset = 0;
    this.lastProbePos.set(1e9, 1e9, 1e9);
    this.positionChaseOrCockpitCamera(1, true);
    this.emitHud();
  }

  public setTouchInput(partial: Partial<VehicleInput>): void {
    this.touchInput = { ...this.touchInput, ...partial };
  }

  public toggleWalking(): void {
    if (this.phase !== 'playing' || this.photoMode) return;
    if (this.isWalking) {
      const dist = Math.hypot(this.walkPos.x - this.vehicleState.x, this.walkPos.z - this.vehicleState.z);
      if (dist > 6.5) {
        this.showNotice('Walk closer to the 4x4 to get in [E]', 2.2);
        this.emitHud();
        return;
      }
      this.isWalking = false;
      this.isSittingBench = false;
      this.walkAirY = 0;
      this.walkVelY = 0;
      this.walkGrounded = true;
      this.shopOpen = false;
      this.driverTransition = 'enter';
      this.driverTransitionT = 0;
      this.vehicleState.doorsOpen = true;
      this.audio.unlock();
      this.audio.playDoor(false);
      this.showNotice('Entering the 4x4', 1.6);
      this.emitHud();
      return;
    }

    if (Math.abs(this.vehicleState.speedKmh) > 3.5) {
      this.showNotice('Stop the 4x4 before stepping out [O]', 2.4);
      this.emitHud();
      return;
    }

    // Engage handbrake automatically so the 4x4 holds safely on slopes
    if (!this.vehicleState.handbrakeEngaged) {
      this.vehicleState.handbrakeEngaged = true;
    }

    this.isWalking = true;
    this.isSittingBench = false;
    this.walkAirY = 0;
    this.walkVelY = 0;
    this.walkGrounded = true;
    this.walkCamInit = false;
    this.driverTransition = 'exit';
    this.driverTransitionT = 0;
    const rightX = Math.cos(this.vehicleState.heading);
    const rightZ = -Math.sin(this.vehicleState.heading);
    const wx = this.vehicleState.x - rightX * 1.65;
    const wz = this.vehicleState.z - rightZ * 1.65;
    this.walkPos.set(wx, surfaceHeightAt(wx, wz), wz);
    this.prevWalkPos.copy(this.walkPos);
    this.walkFacingYaw = this.vehicleState.heading;
    this.walkYaw = this.vehicleState.heading;
    this.walkCamYaw = this.vehicleState.heading + 0.58;
    this.walkCamPitch = 0.24;
    this.vehicleState.doorsOpen = true;
    this.audio.unlock();
    this.audio.playDoor(true);
    this.showNotice('On foot · WASD walk · Shift run · Space jump · Drag camera · [E] enter 4x4', 4.5);
    this.emitHud();
  }

  public triggerTeaInteraction(): void {
    if (!this.isWalking) {
      this.toggleIndicator(1);
      return;
    }
    const target = this.world.getSummitInteractionTarget(this.walkPos.x, this.walkPos.z);
    if (target.kind === 'tea_shop') {
      const res = buyTeaSnack(this.progress);
      saveProgress(this.progress);
      this.audio.unlock();
      if (res.ok) {
        this.audio.playTeaPour();
        this.showNotice(
          res.freeFirst
            ? 'First hot chaya & pazhampori is on the house!'
            : `Bought hot chaya & pazhampori (-${res.cost}c · ${this.progress.cupsBought} served)`,
          3.2
        );
      } else {
        this.showNotice(`Need ${res.cost} coins — take a delivery mission [U]!`, 3.0);
      }
      this.emitHud();
      return;
    }
    if (target.kind === 'bench') {
      this.isSittingBench = !this.isSittingBench;
      if (this.isSittingBench) {
        const b = getSummitLayout().bench;
        this.walkPos.set(b.x, b.y + 1.12, b.z);
        this.walkYaw = 0;
        this.walkPitch = -0.08;
        this.showNotice('Enjoying the misty Western Ghats view · [X] stand up', 3.4);
      } else {
        const b = getSummitLayout().bench;
        this.walkPos.set(b.x, b.y + 1.62, b.z - 1.1);
      }
      this.audio.playClick(540);
      this.emitHud();
      return;
    }
    if (target.kind === 'campfire') {
      const isWarmTime = this.lastPalette.nightFactor > 0.25 || this.lastPalette.duskFactor > 0.35;
      this.audio.playClick(460);
      this.showNotice(
        isWarmTime
          ? 'Warming up by the campfire with the locals'
          : 'Campfire logs stacked here — lit at dusk & night!',
        3.2
      );
      this.emitHud();
    }
  }

  public setShopOpen(open: boolean): void {
    this.shopOpen = open;
    if (open) {
      this.keys.clear();
      this.pointerDown = false;
    }
    this.emitHud();
  }

  public buyUpgrade(id: UpgradeId): void {
    const res = buyProgressUpgrade(this.progress, id);
    saveProgress(this.progress);
    if (res.ok) {
      this.audio.playCoinChime();
      if (id === 'roofLights') {
        this.vehicleRig.setRoofLightsEnabled?.(true);
      } else if (id === 'goldPaint') {
        this.setPaintColor('gold');
      }
    }
    this.showNotice(res.reason, 3.0);
    this.emitHud();
  }

  public acceptMission(id: MissionId): void {
    const active = acceptProgressMission(this.progress, id);
    saveProgress(this.progress);
    this.shopOpen = false;
    this.audio.playClick(680);
    if (active) {
      const def = MISSION_DEFS.find((m) => m.id === id);
      this.showNotice(`Deliver ${def?.title ?? id} to ${active.destinationLabel} — drive smooth!`, 4.0);
    }
    this.emitHud();
  }

  public triggerWinch(): void {
    if (this.phase !== 'playing' || this.isWalking) return;
    if (!this.progress.upgrades.winch) {
      this.showNotice('Winch not fitted — buy it at the summit Chaya Kada!', 2.8);
      this.emitHud();
      return;
    }
    if (this.winchActive) {
      this.winchActive = false;
      this.winchLine.visible = false;
      this.showNotice('Winch released', 1.4);
      this.emitHud();
      return;
    }
    // Anchor ahead along the road spline so the player pulls cleanly out of mud/ruts
    const aheadS = Math.min(SUMMIT_PARKING_S + 8, Math.max(14, this.vehicleState.roadS + 14));
    const anchorNode = sampleRoadByS(aheadS);
    const ay = groundHeightAt(anchorNode.x, anchorNode.z) + 0.55;
    this.winchAnchor.set(anchorNode.x, ay, anchorNode.z);
    this.winchActive = true;
    this.winchLine.visible = true;
    this.audio.unlock();
    this.audio.playWinchTick();
    this.showNotice('Winch pulling — press [K] to release', 2.4);
    this.emitHud();
  }

  public setPhotoMode(active: boolean): void {
    if (this.phase !== 'playing') return;
    this.photoMode = active;
    if (active) {
      this.keys.clear();
      this.pointerDown = false;
      this.shopOpen = false;
      this.cinematicActive = false;
      this.photoPos.copy(this.camera.position);
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      this.photoYaw = Math.atan2(dir.x, dir.z);
      this.photoPitch = Math.asin(THREE.MathUtils.clamp(dir.y, -0.9, 0.9));
      this.photoHour = this.lastPalette.skyHour;
      this.audio.playClick(740);
    } else {
      this.audio.playClick(540);
    }
    this.emitHud();
  }

  public setPhotoHour(hour: number): void {
    this.photoHour = wrapHour(hour);
    const base = this.skyHourOverride !== null ? this.skyHourOverride : this.clockCache.hourFloat;
    this.skyHourOffset = wrapHour(this.photoHour - base);
    this.emitHud();
  }

  public setPhotoFilter(filter: PhotoFilterId): void {
    this.photoFilter = filter;
    this.emitHud();
  }

  public capturePhotoPng(): void {
    try {
      this.renderCurrentFrame();
      const srcCanvas = this.renderer.domElement;
      const out = document.createElement('canvas');
      out.width = srcCanvas.width;
      out.height = srcCanvas.height;
      const ctx = out.getContext('2d');
      if (!ctx) return;
      const filterMap: Record<PhotoFilterId, string> = {
        natural: 'none',
        golden: 'sepia(0.28) saturate(1.28) contrast(1.06) brightness(1.04)',
        monsoon: 'saturate(0.82) contrast(1.12) brightness(0.95) hue-rotate(8deg)',
        vintage: 'sepia(0.45) contrast(1.05) brightness(0.96)',
        bw: 'grayscale(1) contrast(1.16)',
      };
      ctx.filter = filterMap[this.photoFilter];
      ctx.drawImage(srcCanvas, 0, 0);
      const url = out.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `munnar-offroad-${Date.now()}.png`;
      a.click();
      this.audio.playCameraShutter();
      this.showNotice('Screenshot saved!', 2.0);
      this.emitHud();
    } catch {
      this.showNotice('Screenshot unavailable in this browser context', 2.4);
      this.emitHud();
    }
  }

  public skipCinematic(): void {
    if (!this.cinematicActive) return;
    this.cinematicActive = false;
    this.cinematicTimer = 0;
    this.positionChaseOrCockpitCamera(1, true);
    this.emitHud();
  }

  public isPhotoModeOpen(): boolean {
    return this.photoMode;
  }

  public isShopPanelOpen(): boolean {
    return this.shopOpen;
  }

  private showNotice(text: string, duration = 2.6): void {
    this.noticeText = text;
    this.noticeTimer = duration;
  }

  private handleFirstGesture = () => {
    this.audio.unlock();
  };

  private bindEvents(): void {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    window.addEventListener('pointerdown', this.handleFirstGesture, { capture: true, once: true });
    document.addEventListener('visibilitychange', this.handleVisibility);
    document.addEventListener('fullscreenchange', this.handleResize);
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    el.addEventListener('wheel', this.handleWheel, { passive: false });
    el.addEventListener('webglcontextlost', this.handleContextLost);
  }

  private handleContextLost = (e: Event) => {
    e.preventDefault();
  };

  private handleResize = () => {
    if (this.disposed) return;
    const width = Math.max(320, this.container.clientWidth || window.innerWidth);
    const height = Math.max(240, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const { width: iw, height: ih } = this.computeInternalRenderSize(width, height);
    if (iw !== this.lastInternalW || ih !== this.lastInternalH) {
      this.lastInternalW = iw;
      this.lastInternalH = ih;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(iw, ih, false);
      this.postProc?.resize(iw, ih, 1);
    }
    if (this.renderedFrames > 0) {
      this.renderCurrentFrame();
    }
  };

  private handleBlur = () => {
    this.keys.clear();
    this.pointerDown = false;
    this.setHornHeld(false);
    this.setPassLight(false);
    releaseHandAction(this.handAction, 'ignition');
    triggerIgnitionRelease(this.vehicleState);
  };

  private handleVisibility = () => {
    if (document.hidden) {
      this.keys.clear();
      this.pointerDown = false;
      this.setHornHeld(false);
      this.setPassLight(false);
      releaseHandAction(this.handAction, 'ignition');
      triggerIgnitionRelease(this.vehicleState);
    }
  };

  private handlePointerDown = (e: PointerEvent) => {
    if (this.phase !== 'playing' && this.phase !== 'showroom') return;
    this.pointerDown = true;
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.audio.unlock();
  };

  private handlePointerMove = (e: PointerEvent) => {
    if (!this.pointerDown) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    const sens = this.settings.cameraSensitivity * 0.0055;
    if (this.phase === 'playing') {
      if (this.photoMode) {
        this.photoYaw -= dx * sens;
        this.photoPitch = THREE.MathUtils.clamp(this.photoPitch - dy * sens * 0.85, -1.1, 1.1);
      } else if (this.isWalking) {
        this.walkCamYaw -= dx * sens * 1.15;
        this.walkCamPitch = THREE.MathUtils.clamp(this.walkCamPitch + dy * sens * 0.8, -0.18, 0.92);
        this.walkYaw = this.walkCamYaw;
      } else {
        this.cameraYawOffset = THREE.MathUtils.clamp(this.cameraYawOffset - dx * sens, -1.65, 1.65);
        this.cameraPitchOffset = THREE.MathUtils.clamp(this.cameraPitchOffset + dy * sens * 0.65, -0.35, 0.45);
      }
    } else if (this.phase === 'showroom') {
      if (this.showroomMode === 'exterior') {
        this.showroomOrbitYaw -= dx * sens * 1.25;
        this.showroomOrbitPitch = THREE.MathUtils.clamp(this.showroomOrbitPitch + dy * sens * 0.9, -0.04, 1.05);
      } else {
        this.showroomInteriorYaw = THREE.MathUtils.clamp(this.showroomInteriorYaw - dx * sens * 1.2, -2.2, 2.2);
        this.showroomInteriorPitch = THREE.MathUtils.clamp(this.showroomInteriorPitch - dy * sens * 0.9, -0.65, 0.45);
      }
    }
  };

  private handleWheel = (e: WheelEvent) => {
    if (this.phase !== 'showroom' || this.showroomMode !== 'exterior') return;
    e.preventDefault();
    this.showroomOrbitDist = THREE.MathUtils.clamp(this.showroomOrbitDist + e.deltaY * 0.0045, 3.3, 11.0);
  };

  private handlePointerUp = (e: PointerEvent) => {
    const moved = Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY);
    if (this.pointerDown && moved < 5 && this.phase === 'playing' && this.cameraMode === 'cockpit') {
      const rect = this.renderer.domElement.getBoundingClientRect();
      this._ndc.set(
        ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1
      );
      this._raycaster.setFromCamera(this._ndc, this.camera);
      const targets = this.vehicleRig.interactables.map((i) => i.mesh);
      const hits = this._raycaster.intersectObjects(targets, false);
      if (hits.length > 0) {
        const hitObj = hits[0].object;
        const entry = this.vehicleRig.interactables.find((i) => i.mesh === hitObj);
        if (entry) {
          switch (entry.action) {
            case 'touchscreen':
              this.triggerHandAction('touchscreen');
              this.audio.playClick(760);
              break;
            case 'diff':
              this.toggleDiffLocks();
              break;
            case 'lights':
              this.toggleHeadlights();
              break;
            case 'wipers':
              this.toggleWipers();
              break;
            case 'door':
              this.toggleDoors();
              break;
            case 'horn':
              this.honkHorn();
              break;
            case 'ignition':
              this.pressIgnition();
              window.setTimeout(() => this.releaseIgnition(), 120);
              break;
            case 'dome':
              this.toggleDomeLight();
              break;
          }
        }
      }
    }
    this.pointerDown = false;
  };

  private handleKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
      e.preventDefault();
    }
    const firstPress = !this.keys.has(code);
    this.keys.add(code);

    if (this.phase !== 'playing') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    this.audio.unlock();
    if (!firstPress) return;

    if (code === 'KeyP') {
      this.setPhotoMode(!this.photoMode);
      return;
    }
    if (this.photoMode) return;

    if (code === 'KeyU' && this.nearSummitShop) {
      this.setShopOpen(!this.shopOpen);
      return;
    }
    if (this.shopOpen) return;

    if (this.cinematicActive && (code === 'Space' || code === 'Enter')) {
      this.skipCinematic();
      return;
    }

    if (code === 'KeyO') {
      if (this.isWalking || Math.abs(this.vehicleState.speedKmh) < 3.5) {
        this.toggleWalking();
      } else {
        this.toggleDoors();
      }
      return;
    }
    if (code === 'KeyX') {
      if (this.isWalking) {
        this.triggerTeaInteraction();
      } else {
        this.toggleIndicator(1);
      }
      return;
    }
    if (this.isWalking) {
      if (code === 'KeyE') {
        this.toggleWalking();
      } else if (code === 'Space' && this.walkGrounded && !this.isSittingBench) {
        this.walkVelY = 5.4;
        this.walkGrounded = false;
        this.audio.playClick(340);
      }
      return;
    }

    if (code === 'KeyI') {
      this.pressIgnition();
    } else if (code === 'KeyQ') {
      this.shiftGear(-1);
    } else if (code === 'KeyE') {
      this.shiftGear(1);
    } else if (code === 'KeyC') {
      this.toggleCamera();
    } else if (code === 'KeyH') {
      this.toggleHeadlights();
    } else if (code === 'KeyN') {
      this.setPassLight(true);
    } else if (code === 'KeyJ') {
      this.triggerWasher();
    } else if (code === 'KeyK') {
      this.toggleDomeLight();
    } else if (code === 'KeyL') {
      this.toggleFogLights();
    } else if (code === 'KeyT') {
      this.advanceSkyTime(2);
    } else if (code === 'KeyF') {
      this.toggleWipers();
    } else if (code === 'Space') {
      this.toggleHandbrake();
    } else if (code === 'KeyG') {
      this.toggleLowRange();
    } else if (code === 'KeyV') {
      this.setHornHeld(true);
    } else if (code === 'KeyB') {
      this.toggleDiffLocks();
    } else if (code === 'KeyY') {
      this.triggerWinch();
    } else if (code === 'KeyZ') {
      this.toggleIndicator(-1);
    } else if (code === 'KeyR') {
      this.resetToRoad();
    } else if (code === 'KeyM') {
      this.callbacks.onQuickToggleSetting?.('muted');
    }
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
    if (e.code === 'KeyI') {
      this.releaseIgnition();
    } else if (e.code === 'KeyV') {
      this.setHornHeld(false);
    } else if (e.code === 'KeyN') {
      this.setPassLight(false);
    }
  };

  private readInput(): VehicleInput {
    const k = this.keys;
    const primaryUp = this.settings.controls === 'arrows' ? k.has('ArrowUp') : k.has('KeyW');
    const primaryDown = this.settings.controls === 'arrows' ? k.has('ArrowDown') : k.has('KeyS');
    const primaryLeft = this.settings.controls === 'arrows' ? k.has('ArrowLeft') : k.has('KeyA');
    const primaryRight = this.settings.controls === 'arrows' ? k.has('ArrowRight') : k.has('KeyD');

    // Allow both WASD and Arrow keys for forgiving playability
    const up = primaryUp || k.has('ArrowUp') || k.has('KeyW');
    const down = primaryDown || k.has('ArrowDown') || k.has('KeyS');
    const left = primaryLeft || k.has('ArrowLeft') || k.has('KeyA');
    const right = primaryRight || k.has('ArrowRight') || k.has('KeyD');

    const steer =
      (left ? -1 : 0) + (right ? 1 : 0) + this.touchInput.steer;

    return {
      throttle: Math.min(1, (up ? 1 : 0) + this.touchInput.throttle),
      brake: Math.min(1, (down ? 1 : 0) + this.touchInput.brake),
      steer: THREE.MathUtils.clamp(steer, -1, 1),
      handbrake: this.vehicleState.handbrakeEngaged || this.touchInput.handbrake,
      clutch: k.has('ShiftLeft') || k.has('ShiftRight') || Boolean(this.touchInput.clutch),
    };
  }

  private positionTitleCamera(t: number, snap: boolean): void {
    // Sweeping panoramic view framing the Munnar tea hills, misty valley, and full boxy 4x4 on the right-third tar road
    const s = this.vehicleState;
    const orbit = Math.sin(t * 0.1) * 0.16 + 0.42;
    const dist = 11.4;
    const camX = s.x + Math.sin(s.heading + orbit) * dist - 1.2;
    const camZ = s.z + Math.cos(s.heading + orbit) * dist + 1.0;
    const camY = Math.max(groundHeightAt(camX, camZ) + 1.9, s.y + 2.8 + Math.sin(t * 0.18) * 0.25);

    this._desiredCamPos.set(camX, camY, camZ);
    // Look slightly left of the vehicle so title sits over calm sky/hills negative space on the left
    this._desiredLook.set(
      s.x - Math.cos(s.heading) * 2.1,
      s.y + 1.15,
      s.z + Math.sin(s.heading) * 2.1 - 1.2
    );

    if (snap) {
      this._camPos.copy(this._desiredCamPos);
      this._camTarget.copy(this._desiredLook);
    } else {
      this._camPos.lerp(this._desiredCamPos, 0.08);
      this._camTarget.lerp(this._desiredLook, 0.08);
    }
    this.camera.position.copy(this._camPos);
    this.camera.lookAt(this._camTarget);
    this.camera.fov = 50;
    this.camera.updateProjectionMatrix();
  }

  private positionShowroomCamera(dt: number, snap: boolean): void {
    const s = this.vehicleState;
    if (this.showroomMode === 'interior') {
      // Positioned slightly center-left inside the cabin so steering wheel, dual gauges + MID screen,
      // central compass touchscreen, air vents, AC knobs, levers, orange-stitched seats & doors are all visible
      const localEyeX = -0.08;
      const localEyeY = 1.38;
      const localEyeZ = -0.58;
      const cosH = Math.cos(s.heading);
      const sinH = Math.sin(s.heading);
      const worldX = s.x + localEyeX * cosH + localEyeZ * sinH;
      const worldZ = s.z - localEyeX * sinH + localEyeZ * cosH;
      const worldY = s.y + localEyeY;
      this._desiredCamPos.set(worldX, worldY, worldZ);
      const lookYaw = s.heading + this.showroomInteriorYaw;
      const lookPitch = this.showroomInteriorPitch;
      const dist = 3.2;
      this._desiredLook.set(
        worldX + Math.sin(lookYaw) * Math.cos(lookPitch) * dist,
        worldY + Math.sin(lookPitch) * dist,
        worldZ + Math.cos(lookYaw) * Math.cos(lookPitch) * dist
      );
      if (snap) {
        this._camPos.copy(this._desiredCamPos);
        this._camTarget.copy(this._desiredLook);
      } else {
        const k = 1 - Math.exp(-12 * dt);
        this._camPos.lerp(this._desiredCamPos, k);
        this._camTarget.lerp(this._desiredLook, k);
      }
      this.camera.position.copy(this._camPos);
      this.camera.lookAt(this._camTarget);
      this.camera.fov = 68;
      this.camera.updateProjectionMatrix();
      return;
    }

    // Smooth exterior orbit around the compact 4x4 with ground clearance guard
    const dist = this.showroomOrbitDist;
    const yaw = s.heading + this.showroomOrbitYaw;
    const pitch = this.showroomOrbitPitch;
    const horiz = Math.cos(pitch) * dist;
    const camX = s.x + Math.sin(yaw) * horiz;
    const camZ = s.z + Math.cos(yaw) * horiz;
    const rawY = s.y + 0.8 + Math.sin(pitch) * dist;
    const camY = Math.max(groundHeightAt(camX, camZ) + 0.85, rawY);
    this._desiredCamPos.set(camX, camY, camZ);
    this._desiredLook.set(s.x, s.y + 0.68, s.z);
    if (snap) {
      this._camPos.copy(this._desiredCamPos);
      this._camTarget.copy(this._desiredLook);
    } else {
      const k = 1 - Math.exp(-10 * dt);
      this._camPos.lerp(this._desiredCamPos, k);
      this._camTarget.lerp(this._desiredLook, k);
    }
    this.camera.position.copy(this._camPos);
    this.camera.lookAt(this._camTarget);
    this.camera.fov = 48;
    this.camera.updateProjectionMatrix();
  }

  private positionChaseOrCockpitCamera(dt: number, snap: boolean): void {
    const s = this.vehicleState;
    if (this.cameraMode === 'cockpit') {
      // Driver eye anchor inside detailed RHD cockpit (sees wheel, hands, gauges, dash screen, wipers, mirrors)
      this.vehicleRig.cockpitCameraAnchor.getWorldPosition(this._desiredCamPos);
      this.vehicleRig.body.getWorldQuaternion(this._tmpMat);
      this.camera.position.copy(this._desiredCamPos);

      // Look forward down the trail with subtle head look-ahead & clear framing of wheel, arms, gauges, key & shifter
      const lookYaw = s.heading + this.cameraYawOffset + s.steerAngle * 0.22;
      const lookDist = 18;
      this._desiredLook.set(
        this._desiredCamPos.x + Math.sin(lookYaw) * lookDist,
        this._desiredCamPos.y - 3.6 - s.pitch * 12 + this.cameraPitchOffset * 8,
        this._desiredCamPos.z + Math.cos(lookYaw) * lookDist
      );
      this.camera.lookAt(this._desiredLook);
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 74 + Math.min(6, s.speedKmh * 0.08), snap ? 1 : 1 - Math.exp(-8 * dt));
      this.camera.updateProjectionMatrix();
      return;
    }

    // Chase camera with exponential damping + ground clearance guard + dynamic FOV kick
    const yaw = s.heading + Math.PI + this.cameraYawOffset;
    const dist = 7.4;
    const heightOff = 2.65 + this.cameraPitchOffset * 3.0;
    const cx = s.x + Math.sin(yaw) * dist;
    const cz = s.z + Math.cos(yaw) * dist;
    const minGroundY = groundHeightAt(cx, cz) + 1.15;
    this._desiredCamPos.set(cx, Math.max(minGroundY, s.y + heightOff), cz);
    this._desiredLook.set(
      s.x + Math.sin(s.heading) * 4.5,
      s.y + 1.2,
      s.z + Math.cos(s.heading) * 4.5
    );

    if (snap) {
      this._camPos.copy(this._desiredCamPos);
      this._camTarget.copy(this._desiredLook);
    } else {
      const k = 1 - Math.exp(-7.5 * dt);
      const kl = 1 - Math.exp(-10.5 * dt);
      this._camPos.lerp(this._desiredCamPos, k);
      this._camTarget.lerp(this._desiredLook, kl);
      // Decay manual look offset gently when driving forward without dragging
      if (!this.pointerDown && Math.abs(s.speed) > 1.5) {
        this.cameraYawOffset *= Math.exp(-1.8 * dt);
        this.cameraPitchOffset *= Math.exp(-1.8 * dt);
      }
    }
    this.camera.position.copy(this._camPos);
    this.camera.lookAt(this._camTarget);
    const targetFov = 58 + Math.min(12, s.speedKmh * 0.14);
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, snap ? 1 : 1 - Math.exp(-6 * dt));
    this.camera.updateProjectionMatrix();
  }

  private loop = (): void => {
    if (this.disposed) return;

    const now = performance.now();
    const rawDt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    this.elapsed += dt;

    // Track real FPS & frame time (works smoothly even on slow software WebGL)
    this.lastFrameMs = this.lastFrameMs * 0.7 + rawDt * 1000 * 0.3;
    this.fpsFrames++;
    this.fpsTimer += rawDt;
    if (this.fpsTimer >= 0.5) {
      this.currentFps = Math.max(0, Math.round((this.fpsFrames / this.fpsTimer) * 10) / 10);
      this.fpsFrames = 0;
      this.fpsTimer = 0;
    }

    // Refresh real Indian Standard Time (Asia/Kolkata) once per second — NEVER shifted by sky fast-forward (T)!
    this.clockTimer += rawDt;
    if (this.clockTimer >= 1.0) {
      this.clockTimer = 0;
      this.clockCache = getIndiaDateTime();
    }
    const baseSkyHour = this.skyHourOverride !== null ? this.skyHourOverride : this.clockCache.hourFloat;
    const skyHour = wrapHour(baseSkyHour + this.skyHourOffset);
    stepWeatherState(this.weatherState, dt, skyHour);
    if (this.weatherState.thunderEventPower > 0) {
      this.audio.playThunder(this.weatherState.thunderEventPower);
    }
    const palette = evaluateDayNightLighting(
      skyHour,
      this.weatherState.rainIntensity,
      this.weatherState.cloudCover,
      this.weatherState.lightningFlash,
      this.weatherState.phase === 'mist' ? 1 : 0
    );
    this.lastPalette = palette;
    this.applyLightingPaletteSmooth(palette, dt, this.weatherState.lightningFlash);
    this._envSunDir.set(palette.sunDir[0], palette.sunDir[1], palette.sunDir[2]).normalize();
    this.dynamicSkyEnv.update({
      skyHour,
      palette,
      sunDir: this._envSunDir,
      rainIntensity: this.weatherState.rainIntensity,
      cloudCover: this.weatherState.cloudCover,
      lightningFlash: this.weatherState.lightningFlash,
    });

    const isParkedOnSummit =
      this.cinematicActive || (this.vehicleState.roadS >= SUMMIT_PARKING_S - 18 && this.vehicleState.ignitionPhase === 'off');
    const input =
      this.phase === 'playing' && !this.isWalking && !this.photoMode && !this.shopOpen && !this.cinematicActive
        ? { ...this.readInput(), handbrake: this.readInput().handbrake || isParkedOnSummit }
        : { throttle: 0, brake: 0, steer: 0, handbrake: true };

    if (this.phase === 'playing') {
      if (!this.photoMode && !this.shopOpen) {
        stepVehiclePhysics(this.vehicleState, input, dt, {
          wetness: this.weatherState.wetness,
          rainIntensity: this.weatherState.rainIntensity,
          mtTyres: this.progress.upgrades.mtTyres,
        });

        // Electric winch pull force [K]
        if (this.winchActive) {
          const dxW = this.winchAnchor.x - this.vehicleState.x;
          const dzW = this.winchAnchor.z - this.vehicleState.z;
          const distW = Math.hypot(dxW, dzW);
          if (distW < 2.4) {
            this.winchActive = false;
            this.winchLine.visible = false;
            this.showNotice('Winch reached anchor!', 1.8);
          } else {
            const pull = 3.2 * dt;
            this.vehicleState.x += (dxW / distW) * pull;
            this.vehicleState.z += (dzW / distW) * pull;
            this.vehicleState.y = groundHeightAt(this.vehicleState.x, this.vehicleState.z);
            this.winchTickTimer -= dt;
            if (this.winchTickTimer <= 0) {
              this.winchTickTimer = 0.24;
              this.audio.playWinchTick();
            }
            const posAttr = this.winchLineGeo.getAttribute('position') as THREE.BufferAttribute;
            const fx = Math.sin(this.vehicleState.heading);
            const fz = Math.cos(this.vehicleState.heading);
            posAttr.setXYZ(0, this.vehicleState.x + fx * 2.0, this.vehicleState.y + 0.62, this.vehicleState.z + fz * 2.0);
            posAttr.setXYZ(1, this.winchAnchor.x, this.winchAnchor.y, this.winchAnchor.z);
            posAttr.needsUpdate = true;
          }
        }
      }

      if (this.vehicleState.ignitionJustStarted) {
        this.audio.playStart();
        this.showNotice('Diesel running — press [E] for 1st gear', 2.4);
      }
      if (this.vehicleState.ignitionJustStopped) {
        this.audio.playShutdown();
      }
      if (this.vehicleState.shiftCommittedPulse) {
        this.audio.playGearShift();
      }

      // Detect suspension thuds on sharp compression spikes & body hits on sudden impact/deceleration
      this.thudCooldown = Math.max(0, this.thudCooldown - dt);
      this.hitCooldown = Math.max(0, this.hitCooldown - dt);
      let maxCompJump = 0;
      for (let i = 0; i < 4; i++) {
        const c = this.vehicleState.wheels[i].compression;
        const jump = c - this.prevWheelComp[i];
        if (jump > maxCompJump) maxCompJump = jump;
        this.prevWheelComp[i] = c;
      }
      if (maxCompJump > 0.14 && this.thudCooldown <= 0 && Math.abs(this.vehicleState.speed) > 2.2) {
        this.thudCooldown = 0.22;
        const thudStrength = Math.min(1, maxCompJump * 3.2);
        this.audio.playSuspensionThud(thudStrength);
        this.trailDamageScore += Math.round(maxCompJump * 18);
        if (this.progress.activeMission) {
          damageMissionCargo(this.progress, thudStrength);
        }
      }
      const speedDrop = this.prevSpeedForHit - Math.abs(this.vehicleState.speed);
      this.prevSpeedForHit = Math.abs(this.vehicleState.speed);
      if (
        this.hitCooldown <= 0 &&
        ((speedDrop > 3.8 && input.brake < 0.2 && !input.handbrake) ||
          Math.abs(this.vehicleState.pitchVel) > 3.1 ||
          Math.abs(this.vehicleState.rollVel) > 3.1)
      ) {
        this.hitCooldown = 0.4;
        const impact = Math.min(1, Math.max(speedDrop / 6, Math.abs(this.vehicleState.pitchVel) / 4));
        this.audio.playBodyHit(impact);
        this.trailDamageScore += Math.round(impact * 12);
        if (this.progress.activeMission) {
          damageMissionCargo(this.progress, impact);
        }
      }

      // Trail timer & Summit Arrival Cinematic / Best Run Recording
      if (!this.trailRunning && this.vehicleState.speedKmh > 3 && this.vehicleState.roadS < SUMMIT_PARKING_S - 20) {
        this.trailRunning = true;
      }
      if (this.trailRunning && !this.photoMode && !this.shopOpen) {
        this.trailTimeS += dt;
      }
      const summitLayout = getSummitLayout();
      const dSummit = Math.hypot(
        this.vehicleState.x - summitLayout.parking.x,
        this.vehicleState.z - summitLayout.parking.z
      );
      if (!this.summitVisitedThisRun && (dSummit < 18 || this.vehicleState.roadS >= SUMMIT_PARKING_S - 10)) {
        this.summitVisitedThisRun = true;
        const cleanScorePct = Math.max(0, Math.min(100, 100 - this.trailDamageScore));
        const res = recordSummitRun(
          this.progress,
          this.trailRunning && this.trailTimeS > 15 ? this.trailTimeS : 0,
          cleanScorePct
        );
        this.progress.seenSummitCinematic = true;
        this.trailRunning = false;
        saveProgress(this.progress);
        this.cinematicActive = true;
        this.cinematicTimer = 0;
        this.audio.playCoinChime();
        this.showNotice(
          res.bonusCoins > 0
            ? `Reached Munnar Hilltop (+${res.bonusCoins}c)! Engine off + [O] to visit Chaya Kada`
            : 'Reached Munnar Hilltop! Engine off + [O] to visit the Chaya Kada',
          5.0
        );
      }

      // Active delivery mission completion check
      if (this.progress.activeMission) {
        const mDef = MISSION_DEFS.find((m) => m.id === this.progress.activeMission?.id);
        if (mDef) {
          const targetNode = sampleRoadByS(mDef.targetS);
          const dm = Math.hypot(this.vehicleState.x - targetNode.x, this.vehicleState.z - targetNode.z);
          if (dm < 14) {
            const res = completeActiveMission(this.progress);
            saveProgress(this.progress);
            this.audio.playCoinChime();
            if (res) {
              this.showNotice(
                `Delivered ${res.title} (${res.cargoPct}% intact) +${res.reward} coins!`,
                4.5
              );
            }
          }
        }
      }

      // Summit proximity & walking interaction prompt
      const qx = this.isWalking ? this.walkPos.x : this.vehicleState.x;
      const qz = this.isWalking ? this.walkPos.z : this.vehicleState.z;
      const iTarget = this.world.getSummitInteractionTarget(qx, qz);
      this.nearSummitShop =
        Math.hypot(qx - summitLayout.teaShop.x, qz - summitLayout.teaShop.z) < 18 ||
        Math.hypot(qx - summitLayout.parking.x, qz - summitLayout.parking.z) < 16;
      if (this.isWalking) {
        if (iTarget.kind !== 'none') {
          this.interactionPrompt =
            iTarget.kind === 'bench' && this.isSittingBench
              ? '[X] Stand up from Bench'
              : `${iTarget.label}${iTarget.kind === 'tea_shop' ? ' · [U] Missions & Upgrades' : ''}`;
        } else if (Math.hypot(qx - this.vehicleState.x, qz - this.vehicleState.z) < 6.5) {
          this.interactionPrompt = '[E] Enter 4x4 · Shift Run · Space Jump';
        } else {
          this.interactionPrompt = 'Shift Run · Space Jump · Drag mouse to look';
        }
      } else if (this.nearSummitShop && Math.abs(this.vehicleState.speedKmh) < 3.5) {
        this.interactionPrompt = '[O] Exit 4x4 · [U] Chaya Kada Missions & Upgrades';
      } else if (this.nearSummitShop) {
        this.interactionPrompt = 'Stop to step out [O] · [U] Chaya Kada Shop';
      } else {
        this.interactionPrompt = null;
      }

      // Third-person walking, running, jumping & collision movement
      if (this.isWalking && !this.isSittingBench && !this.photoMode && !this.shopOpen) {
        const k = this.keys;
        const fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
        const strafe = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
        const running = k.has('ShiftLeft') || k.has('ShiftRight');
        const moveLen = Math.hypot(fwd, strafe);
        let nx = this.walkPos.x;
        let nz = this.walkPos.z;
        if (moveLen > 0) {
          const moveSpeed = running ? 6.8 : 3.8;
          const stepDist = (moveSpeed * dt) / moveLen;
          const sinY = Math.sin(this.walkCamYaw);
          const cosY = Math.cos(this.walkCamYaw);
          const mx = sinY * fwd - cosY * strafe;
          const mz = cosY * fwd + sinY * strafe;
          nx += mx * stepDist;
          nz += mz * stepDist;

          // Smoothly rotate character facing toward movement direction
          const targetYaw = Math.atan2(mx, mz);
          let deltaYaw = targetYaw - this.walkFacingYaw;
          while (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
          while (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
          this.walkFacingYaw += deltaYaw * (1 - Math.exp(-12 * dt));
        }

        // Clamp within world boundary and keep safe on summit cliff edge only when near summit plateau
        const rCenterZ = nz - 220;
        const rWorld = Math.hypot(nx, rCenterZ);
        if (rWorld > WORLD_RADIUS - 18) {
          const sc = (WORLD_RADIUS - 18) / rWorld;
          nx *= sc;
          nz = 220 + rCenterZ * sc;
        }
        const nearSummitPlateau =
          Math.hypot(nx - summitLayout.parking.x, nz - summitLayout.parking.z) < 28 &&
          groundHeightAt(nx, nz) > summitLayout.summitY - 4;
        if (nearSummitPlateau) {
          nz = Math.min(summitLayout.viewpointEdge.z - 0.8, nz);
        }

        // Prevent character clipping through the 4x4 body
        const vHeading = this.vehicleState.heading;
        const dxV = nx - this.vehicleState.x;
        const dzV = nz - this.vehicleState.z;
        const ch = Math.cos(vHeading);
        const sh = Math.sin(vHeading);
        const lx = dxV * ch - dzV * sh;
        const lz = dxV * sh + dzV * ch;
        const halfW = 1.24;
        const halfL = 2.34;
        if (Math.abs(lx) < halfW && Math.abs(lz) < halfL) {
          const penX = halfW - Math.abs(lx);
          const penZ = halfL - Math.abs(lz);
          let plx = lx;
          let plz = lz;
          if (penX < penZ) {
            plx = (lx >= 0 ? 1 : -1) * halfW;
          } else {
            plz = (lz >= 0 ? 1 : -1) * halfL;
          }
          nx = this.vehicleState.x + plx * ch + plz * sh;
          nz = this.vehicleState.z - plx * sh + plz * ch;
        }

        // Vertical jump physics
        if (!this.walkGrounded || this.walkAirY > 0 || this.walkVelY > 0) {
          this.walkVelY -= 15.0 * dt;
          this.walkAirY += this.walkVelY * dt;
          if (this.walkAirY <= 0) {
            this.walkAirY = 0;
            this.walkVelY = 0;
            this.walkGrounded = true;
          }
        }
        const groundY = surfaceHeightAt(nx, nz);
        this.walkPos.set(nx, groundY + this.walkAirY, nz);

        // Gently close open driver door once walking clear of vehicle
        if (
          this.driverTransition === 'none' &&
          this.vehicleState.doorsOpen &&
          Math.hypot(nx - this.vehicleState.x, nz - this.vehicleState.z) > 3.2
        ) {
          this.vehicleState.doorsOpen = false;
        }
      }

      // Free-fly Photo Mode camera movement
      if (this.photoMode) {
        const k = this.keys;
        const fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
        const strafe = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
        const elev = (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0);
        const sp = 11 * dt;
        const sinY = Math.sin(this.photoYaw);
        const cosY = Math.cos(this.photoYaw);
        this.photoPos.x += (sinY * fwd - cosY * strafe) * sp;
        this.photoPos.z += (cosY * fwd + sinY * strafe) * sp;
        this.photoPos.y = Math.max(
          groundHeightAt(this.photoPos.x, this.photoPos.z) + 0.8,
          this.photoPos.y + elev * sp
        );
      }

      // Contextual road-to-mud & stream notices
      if (!this.shownMudNotice && this.vehicleState.roadS >= TAR_END_S + 8) {
        this.shownMudNotice = true;
        this.showNotice('Entering muddy banana trail — try 4L [G] & Diff Lock [N]', 4.2);
      }
      if (!this.shownStreamNotice && this.vehicleState.surface === 'stream') {
        this.shownStreamNotice = true;
        this.showNotice('Mountain stream crossing — maintain steady throttle', 3.4);
      }
      if (this.noticeTimer > 0) {
        this.noticeTimer -= dt;
        if (this.noticeTimer <= 0) this.noticeText = null;
      }
    } else if (this.phase === 'showroom') {
      // Smoothly animate doors and wipers while inspecting in showroom
      const targetDoor = this.vehicleState.doorsOpen ? 1.02 : 0;
      this.vehicleState.doorAngle += (targetDoor - this.vehicleState.doorAngle) * (1 - Math.exp(-6.5 * dt));
      if (this.vehicleState.wipers) {
        this.vehicleState.wiperPhase += dt * (this.vehicleState.wiperMode === 'fast' ? 4.1 : 2.1);
      }
    }

    // Periodically save persistent mud state while driving (debounced, zero auto-fade!)
    if (this.phase === 'playing') {
      this.mudSaveAccum += dt;
      if (this.mudSaveAccum >= 2.0) {
        this.mudSaveAccum = 0;
        this.savePersistentMudState();
      }
    }

    // Advance generalized IK hand action state machine, blinkers, fuel & engine temperature
    stepHandAction(this.handAction, dt);
    if (this.indicatorDir !== 0 && this.vehicleState.ignitionPhase !== 'off') {
      this.indicatorBlinkTimer += dt;
      if (this.indicatorBlinkTimer >= 0.42) {
        this.indicatorBlinkTimer = 0;
        this.indicatorBlinkOn = !this.indicatorBlinkOn;
      }
    } else {
      this.indicatorBlinkOn = false;
      this.indicatorBlinkTimer = 0;
    }
    const targetTemp = this.vehicleState.ignitionPhase === 'running' ? 0.52 + Math.min(0.18, (this.vehicleState.rpm - 800) / 22000) : 0.22;
    this.engineTempPct += (targetTemp - this.engineTempPct) * (1 - Math.exp(-0.18 * dt));
    const fuelPct = Math.max(0.08, 0.86 - (this.vehicleState.distanceTraveled / 14000));

    this.vehicleRig.setCockpitExtras({
      handAction: this.handAction,
      indicatorDir: this.indicatorDir,
      indicatorBlinkOn: this.indicatorBlinkOn,
      hornHeld: this.hornHeld,
      fuelPct,
      tempPct: this.engineTempPct,
      clockTime: this.clockCache.timeLabel,
      clockDate: this.clockCache.dateLabel,
      rainIntensity: this.weatherState.rainIntensity,
      wetness: this.weatherState.wetness,
      nightFactor: palette.nightFactor,
      dt,
    });

    // Update vehicle 3D rig (digital OLED cluster, IST clock, windscreen rain, fog lamps, IK arms/hands, wipers)
    const isInsideCockpitEye =
      (this.phase === 'playing' &&
        this.cameraMode === 'cockpit' &&
        !this.photoMode &&
        !this.cinematicActive &&
        !this.isWalking) ||
      (this.phase === 'showroom' && this.showroomMode === 'interior');
    this.vehicleRig.setDriverHeadVisible?.(!isInsideCockpitEye);

    // Sync seated interior driver visibility vs world-space walking/bench/entering/exiting driver character
    const showWorldDriver =
      this.phase === 'playing' && (this.isWalking || this.driverTransition !== 'none');
    const wantInteriorDriver =
      !showWorldDriver && (this.phase !== 'showroom' || this.showroomMode !== 'interior');
    this.vehicleRig.setShowHands(wantInteriorDriver);

    if (showWorldDriver) {
      this.worldDriver.root.visible = true;
      const s = this.vehicleState;
      const rightX = Math.cos(s.heading);
      const rightZ = -Math.sin(s.heading);
      const doorX = s.x - rightX * 1.62;
      const doorZ = s.z - rightZ * 1.62;
      const doorY = surfaceHeightAt(doorX, doorZ);
      const seatX = s.x - rightX * 0.44;
      const seatZ = s.z - rightZ * 0.44;
      const seatY = s.y - 0.16;

      if (this.driverTransition !== 'none') {
        this.driverTransitionT = Math.min(1, this.driverTransitionT + dt / 0.85);
        const u =
          this.driverTransition === 'enter'
            ? this.driverTransitionT
            : 1 - this.driverTransitionT;
        this.worldDriver.root.position.set(
          THREE.MathUtils.lerp(doorX, seatX, u),
          THREE.MathUtils.lerp(doorY, seatY, u),
          THREE.MathUtils.lerp(doorZ, seatZ, u)
        );
        this.worldDriver.root.rotation.set(0, s.heading + (1 - u) * 0.65, 0);
        this.worldDriver.setHeadVisible(
          this.isWalking || this.photoMode || this.cameraMode !== 'cockpit'
        );
        const doorReach = Math.sin(Math.min(1, u / 0.45) * Math.PI);
        this.worldDriver.updatePose(
          this.driverTransition === 'enter' ? 'enter_vehicle' : 'exit_vehicle',
          dt,
          { transitionProgress: this.driverTransitionT, doorReach }
        );
        if (this.driverTransition === 'enter' && this.driverTransitionT >= 0.72) {
          this.vehicleState.doorsOpen = false;
        }
        if (this.driverTransitionT >= 1) {
          this.driverTransition = 'none';
          if (!this.isWalking) {
            this.worldDriver.root.visible = false;
          }
        }
      } else if (this.isSittingBench) {
        const b = getSummitLayout().bench;
        this.worldDriver.root.position.set(b.x, b.y - 0.12, b.z);
        this.worldDriver.root.rotation.set(0, 0, 0);
        this.worldDriver.setHeadVisible(true);
        this.worldDriver.updatePose('sit_bench', dt);
      } else {
        const walkSpeed =
          Math.hypot(
            this.walkPos.x - this.prevWalkPos.x,
            this.walkPos.z - this.prevWalkPos.z
          ) / Math.max(0.001, dt);
        this.prevWalkPos.copy(this.walkPos);
        const baseGroundY = surfaceHeightAt(this.walkPos.x, this.walkPos.z);
        this.worldDriver.root.position.set(
          this.walkPos.x,
          baseGroundY + this.walkAirY,
          this.walkPos.z
        );
        this.worldDriver.root.rotation.set(0, this.walkFacingYaw, 0);
        this.worldDriver.setHeadVisible(true);

        if (!this.walkGrounded) {
          this.worldDriver.updatePose('jump', dt, {
            jumpPhase: THREE.MathUtils.clamp(this.walkVelY / 5.4, -1, 1),
          });
        } else if (walkSpeed > 4.6) {
          this.worldDriver.updatePose('run', dt, { walkSpeed });
        } else if (walkSpeed > 0.15) {
          this.worldDriver.updatePose('walk', dt, { walkSpeed });
        } else {
          this.worldDriver.updatePose('idle', dt);
        }

        // Terrain Foot IK: sample left/right/front/back ground heights under shoes
        if (this.walkGrounded) {
          const fX = Math.sin(this.walkFacingYaw);
          const fZ = Math.cos(this.walkFacingYaw);
          const rX = -Math.cos(this.walkFacingYaw);
          const rZ = Math.sin(this.walkFacingYaw);
          const hL = surfaceHeightAt(this.walkPos.x - rX * 0.11, this.walkPos.z - rZ * 0.11);
          const hR = surfaceHeightAt(this.walkPos.x + rX * 0.11, this.walkPos.z + rZ * 0.11);
          const hF = surfaceHeightAt(this.walkPos.x + fX * 0.18, this.walkPos.z + fZ * 0.18);
          const hB = surfaceHeightAt(this.walkPos.x - fX * 0.18, this.walkPos.z - fZ * 0.18);
          const slopePitch = Math.atan2(hF - hB, 0.36);
          const slopeRoll = Math.atan2(hL - hR, 0.22);
          this.worldDriver.applyTerrainFootIK(hL - baseGroundY, hR - baseGroundY, slopePitch, slopeRoll);
        }
      }
    } else {
      this.worldDriver.root.visible = false;
    }

    this.vehicleRig.updateFromState(
      this.vehicleState,
      true,
      palette.nightFactor > 0.3 ||
        this.weatherState.rainIntensity > 0.35 ||
        this.vehicleState.surface === 'stream' ||
        this.vehicleState.mudFactor > 0.6
    );

    // Move cascaded sun shadow frustums with light-space texel snapping + smart shadow-map update cadence
    const sd = this.world.sunDirection;
    this.snapShadowLight(
      this.sunLight,
      sd,
      this.vehicleState.x,
      this.vehicleState.y,
      this.vehicleState.z,
      78,
      72
    );
    this.snapShadowLight(
      this.farShadowLight,
      sd,
      this.vehicleState.x,
      this.vehicleState.y,
      this.vehicleState.z,
      130,
      190
    );

    this.shadowFrameCounter++;
    const movedForShadow = Math.hypot(
      this.vehicleState.x - this.lastShadowX,
      this.vehicleState.z - this.lastShadowZ
    );
    const turnedForShadow = Math.abs(this.vehicleState.heading - this.lastShadowYaw);
    if (
      !this.isSoftwareGl &&
      (this.shadowForceUpdate ||
        ((movedForShadow > 0.45 || turnedForShadow > 0.05) && this.shadowFrameCounter >= 4) ||
        this.shadowFrameCounter >= 24)
    ) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowFrameCounter = 0;
      this.shadowForceUpdate = false;
      this.lastShadowX = this.vehicleState.x;
      this.lastShadowZ = this.vehicleState.z;
      this.lastShadowYaw = this.vehicleState.heading;
    }

    // Update chunked Munnar world, sky dome, moon/stars, village lights, waterfalls, rainbow & dusk elephant
    const elephantInfo = this.world.update(this.vehicleState.x, this.vehicleState.z, this.elapsed, {
      parallaxMud: true,
      leafTranslucency: true,
      waterRipples: true,
      godRays: palette.nightFactor < 0.45 && this.weatherState.rainIntensity < 0.45,
      dt,
      palette,
      rainIntensity: this.weatherState.rainIntensity,
      wetness: this.weatherState.wetness,
      puddleFill: this.weatherState.puddleFill,
      waterfallBoost: this.weatherState.waterfallBoost,
      rainbowIntensity: this.weatherState.rainbowIntensity,
      lightningFlash: this.weatherState.lightningFlash,
    });
    this.elephantActive = elephantInfo.active;
    if (this.phase === 'playing') {
      if (elephantInfo.active && elephantInfo.blockingRoad && elephantInfo.distanceM < 34) {
        if (!this.shownElephantNotice) {
          this.shownElephantNotice = true;
          this.showNotice('Elephant crossing ahead — brake and wait', 4.2);
        }
        if (elephantInfo.distanceM < 5.5) {
          this.vehicleState.speed *= 0.2;
          this.vehicleState.speedKmh = Math.abs(this.vehicleState.speed) * 3.6;
        }
      } else if (!elephantInfo.active || elephantInfo.distanceM > 46) {
        this.shownElephantNotice = false;
      }
    }

    // Spawn tyre dust/mud/spray particles & water ripples
    this.vehicleRig.exhaustTip.getWorldPosition(this._exhaustWorld);
    if (this.phase === 'playing') {
      this.exhaustTimer += dt;
      if (
        this.vehicleState.ignitionPhase === 'running' &&
        input.throttle > 0.45 &&
        this.vehicleState.engineLoad > 0.55 &&
        this.exhaustTimer > 0.11
      ) {
        this.exhaustTimer = 0;
        this.particles.spawnExhaust(
          this._exhaustWorld.x,
          this._exhaustWorld.y,
          this._exhaustWorld.z,
          Math.max(0.32, (this.vehicleState.rpm - 780) / 4400)
        );
      }

      this.wheelParticleTimer += dt;
      this.gravelCrunchTimer = Math.max(0, this.gravelCrunchTimer - dt);
      const trailMoved = Math.hypot(
        this.vehicleState.x - this.lastTrackX,
        this.vehicleState.z - this.lastTrackZ
      );
      if (
        (this.vehicleState.surface === 'mud' || this.vehicleState.mudFactor > 0.25) &&
        trailMoved >= 0.44
      ) {
        this.lastTrackX = this.vehicleState.x;
        this.lastTrackZ = this.vehicleState.z;
        for (const w of this.vehicleState.wheels) {
          if (w.surface === 'mud' || w.surface === 'grass') {
            const wtd = getTrailDetailAt(w.worldX, w.worldZ);
            this.world.stampTyreTrack(
              w.worldX,
              w.worldY,
              w.worldZ,
              this.vehicleState.heading + w.steerAngle * 0.5,
              wtd.wetness
            );
          }
        }
      }

      if (this.wheelParticleTimer > 0.045 && Math.abs(this.vehicleState.speed) > 0.9) {
        this.wheelParticleTimer = 0;
        let maxGravel = 0;
        for (const w of this.vehicleState.wheels) {
          const wtd = getTrailDetailAt(w.worldX, w.worldZ);
          if (wtd.gravelFactor > maxGravel) maxGravel = wtd.gravelFactor;
          this.particles.spawnWheelKick(w.worldX, w.worldY, w.worldZ, w.surface, this.vehicleState.speed, {
            wetness: wtd.wetness,
            roadWetness: this.weatherState.wetness,
            gravel: wtd.gravelFactor,
            slip: w.slipRatio,
            inMudPool: wtd.inMudPool,
          });
        }
        if (this.gravelCrunchTimer <= 0 && maxGravel > 0.35 && Math.abs(this.vehicleState.speed) > 1.5) {
          this.gravelCrunchTimer = 0.09 + Math.random() * 0.1;
          const speedNorm = Math.min(1, Math.abs(this.vehicleState.speed) / 9);
          this.audio.playGravelCrunch(maxGravel * (0.35 + speedNorm * 0.65));
        }
      }

      this.rippleTimer += dt;
      if (this.rippleTimer > 0.16) {
        for (const w of this.vehicleState.wheels) {
          const wtd = getTrailDetailAt(w.worldX, w.worldZ);
          if (w.surface === 'stream' || wtd.inMudPool) {
            this.rippleTimer = 0;
            this.world.addWaterRipple(w.worldX, w.worldZ, this.elapsed, Math.min(1.4, 0.5 + Math.abs(this.vehicleState.speed) * 0.12));
          }
        }
      }
    }

    // Subtle rain ripples on nearby streams & pools during monsoon rain
    if (this.weatherState.rainIntensity > 0.35) {
      this.rainRippleTimer += dt;
      if (this.rainRippleTimer > 0.22) {
        this.rainRippleTimer = 0;
        const rx = this.vehicleState.x + (Math.random() - 0.5) * 18;
        const rz = this.vehicleState.z + (Math.random() - 0.5) * 18;
        const rInfo = getRoadInfo(rx, rz);
        const rtd = getTrailDetailAt(rx, rz);
        if (rInfo.surface === 'stream' || rtd.inMudPool) {
          this.world.addWaterRipple(rx, rz, this.elapsed, 0.35 + this.weatherState.rainIntensity * 0.35);
        }
      }
    }

    this.particles.update(
      dt,
      true,
      true,
      this._exhaustWorld,
      {
        cameraPos: this.camera.position,
        rainIntensity: this.weatherState.rainIntensity,
        nightFactor: palette.nightFactor,
        morningMistFactor: palette.morningMistFactor,
      }
    );

    // Camera update (Photo Mode > Summit Arrival Cinematic > Walking > Driving Chase/Cockpit)
    if (this.phase === 'title' || this.phase === 'loading') {
      this.positionTitleCamera(this.elapsed, false);
    } else if (this.phase === 'showroom') {
      this.positionShowroomCamera(dt, false);
    } else if (this.phase === 'playing') {
      if (this.photoMode) {
        this.camera.position.copy(this.photoPos);
        const lookDist = 12;
        this._desiredLook.set(
          this.photoPos.x + Math.sin(this.photoYaw) * Math.cos(this.photoPitch) * lookDist,
          this.photoPos.y + Math.sin(this.photoPitch) * lookDist,
          this.photoPos.z + Math.cos(this.photoYaw) * Math.cos(this.photoPitch) * lookDist
        );
        this.camera.lookAt(this._desiredLook);
        this.camera.fov = 52;
        this.camera.updateProjectionMatrix();
      } else if (this.cinematicActive) {
        this.cinematicTimer += dt;
        const s = this.vehicleState;
        const sl = getSummitLayout();
        // Frame the parked 4x4 on the left, the ചായക്കട Chaya Kada & campfire on the right, and the misty Western Ghats beyond
        const sweep = Math.sin(this.cinematicTimer * 0.22) * 0.32;
        const baseX = sl.parking.x + 1.8 + Math.sin(sweep) * 5.2;
        const baseZ = sl.parking.z - 15.2 + (1 - Math.cos(sweep)) * 1.4;
        const cy = Math.max(groundHeightAt(baseX, baseZ) + 2.2, sl.summitY + 3.4);
        this.camera.position.set(baseX, cy, baseZ);
        this.camera.lookAt(
          (s.x + sl.teaShop.x) * 0.52 + 0.6,
          sl.summitY + 1.65,
          (s.z + sl.teaShop.z) * 0.5 + 1.5
        );
        this.camera.fov = 58;
        this.camera.updateProjectionMatrix();
        if (this.cinematicTimer >= 9.0) {
          this.cinematicActive = false;
          this.positionChaseOrCockpitCamera(1, true);
        }
      } else if (this.isWalking) {
        // Smooth third-person orbit camera with terrain & vehicle anti-clipping
        const dist = 3.6;
        const cp = Math.cos(this.walkCamPitch);
        const sp = Math.sin(this.walkCamPitch);
        const sinY = Math.sin(this.walkCamYaw);
        const cosY = Math.cos(this.walkCamYaw);
        this._walkCamTarget.set(
          this.walkPos.x,
          this.walkPos.y + (this.isSittingBench ? 0.92 : 1.38),
          this.walkPos.z
        );
        this._walkCamDesired.set(
          this._walkCamTarget.x - sinY * cp * dist,
          this._walkCamTarget.y + sp * dist + 0.16,
          this._walkCamTarget.z - cosY * cp * dist
        );

        // Anti-clipping 1: keep above terrain along camera boom
        const midX = (this._walkCamTarget.x + this._walkCamDesired.x) * 0.5;
        const midZ = (this._walkCamTarget.z + this._walkCamDesired.z) * 0.5;
        const minCamY =
          Math.max(
            surfaceHeightAt(this._walkCamDesired.x, this._walkCamDesired.z),
            surfaceHeightAt(midX, midZ)
          ) + 0.42;
        if (this._walkCamDesired.y < minCamY) {
          this._walkCamDesired.y = minCamY;
        }

        // Anti-clipping 2: keep full line-of-sight ray outside vehicle hull box
        const ch = Math.cos(this.vehicleState.heading);
        const sh = Math.sin(this.vehicleState.heading);
        let hitVehicle = false;
        for (let step = 1; step <= 4; step++) {
          const frac = step * 0.25;
          const sx = THREE.MathUtils.lerp(this._walkCamTarget.x, this._walkCamDesired.x, frac);
          const sy = THREE.MathUtils.lerp(this._walkCamTarget.y, this._walkCamDesired.y, frac);
          const sz = THREE.MathUtils.lerp(this._walkCamTarget.z, this._walkCamDesired.z, frac);
          const vdx = sx - this.vehicleState.x;
          const vdz = sz - this.vehicleState.z;
          this._walkVehLocal.set(
            vdx * ch - vdz * sh,
            sy - this.vehicleState.y,
            vdx * sh + vdz * ch
          );
          if (
            Math.abs(this._walkVehLocal.x) < 1.32 &&
            Math.abs(this._walkVehLocal.z) < 2.45 &&
            this._walkVehLocal.y > -0.75 &&
            this._walkVehLocal.y < 1.92
          ) {
            hitVehicle = true;
            break;
          }
        }
        if (hitVehicle) {
          this._walkCamDesired.y = Math.max(this._walkCamDesired.y, this.vehicleState.y + 2.38);
        }

        const camLerp = this.walkCamInit ? 1 - Math.exp(-10 * dt) : 1;
        this.walkCamPos.lerp(this._walkCamDesired, camLerp);
        this.walkCamLook.lerp(this._walkCamTarget, camLerp);
        this.walkCamInit = true;
        this.camera.position.copy(this.walkCamPos);
        this.camera.lookAt(this.walkCamLook);
        this.camera.fov = 58;
        this.camera.updateProjectionMatrix();
      } else {
        this.positionChaseOrCockpitCamera(dt, false);
      }
    }

    // Dynamic CubeCamera reflection probe refresh (GPU only; reacts to movement, sky time [T], and weather transitions!)
    if (!this.isSoftwareGl && this.cubeCamera && this.cubeRT) {
      this.probeTimer += dt;
      const distMoved = Math.hypot(
        this.vehicleState.x - this.lastProbePos.x,
        this.vehicleState.z - this.lastProbePos.z
      );
      const hourDiffRaw = Math.abs(this.lastPalette.skyHour - this.lastProbeHour);
      const hourDiff = Math.min(hourDiffRaw, 24 - hourDiffRaw);
      const skyChanged =
        hourDiff > 0.35 ||
        Math.abs(this.weatherState.rainIntensity - this.lastProbeRain) > 0.12 ||
        Math.abs(this.weatherState.cloudCover - this.lastProbeCloud) > 0.12;
      const shouldUpdate =
        (!this.probeInitialized && this.renderedFrames >= 1) ||
        (this.probeTimer > 0.65 && skyChanged) ||
        (this.probeTimer > 4.0 && distMoved > 16.0);
      if (shouldUpdate) {
        this.probeTimer = 0;
        this.lastProbePos.set(this.vehicleState.x, this.vehicleState.y, this.vehicleState.z);
        this.lastProbeHour = this.lastPalette.skyHour;
        this.lastProbeRain = this.weatherState.rainIntensity;
        this.lastProbeCloud = this.weatherState.cloudCover;
        const prevRaysVis = this.world.godRaysGroup.visible;
        const prevPartVis = this.particles.group.visible;
        this.vehicleRig.root.visible = false;
        this.world.godRaysGroup.visible = false;
        this.particles.group.visible = false;
        if (this.probeInitialized) {
          this.world.setEnvMap(this.dynamicSkyEnv.texture);
        }
        this.cubeCamera.position.set(this.vehicleState.x, this.vehicleState.y + 1.4, this.vehicleState.z);
        this.cubeCamera.update(this.renderer, this.scene);
        this.vehicleRig.root.visible = true;
        this.world.godRaysGroup.visible = prevRaysVis;
        this.particles.group.visible = prevPartVis;
        if (!this.probeInitialized) {
          this.probeInitialized = true;
          this.vehicleRig.setEnvMap(this.cubeRT.texture);
        }
        this.world.setEnvMap(this.cubeRT.texture);
      }
    }

    // Update full Web Audio vehicle, cabin muffling, and 3D Munnar environment
    this.camera.getWorldDirection(this._camFwd);
    this._camUp.set(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize();
    let maxSlip = 0;
    for (const w of this.vehicleState.wheels) {
      if (w.slipRatio > maxSlip) maxSlip = w.slipRatio;
    }
    if (input.handbrake && Math.abs(this.vehicleState.speed) > 3.0) {
      maxSlip = Math.max(maxSlip, 0.85);
    }
    const biome = getBiomeAt(this.vehicleState.x, this.vehicleState.z);
    this.audio.update({
      playing: this.phase === 'playing',
      cameraMode: this.cameraMode,
      doorAngle: this.vehicleState.doorAngle,
      ignitionPhase: this.vehicleState.ignitionPhase,
      rpm: this.vehicleState.rpm,
      throttle: input.throttle,
      engineLoad: this.vehicleState.engineLoad,
      gear: this.vehicleState.gear,
      shiftActive: this.vehicleState.shiftActive,
      speedKmh: this.vehicleState.speedKmh,
      surface: this.vehicleState.surface,
      lowRange: this.vehicleState.lowRange,
      handbrake: Boolean(input.handbrake),
      slipAmount: maxSlip,
      wiperPhase: this.vehicleState.wiperPhase,
      wipersOn: this.vehicleState.wipers,
      washerActive: this.vehicleState.washerActive,
      indicatorDir: this.indicatorDir,
      biome,
      rainIntensity: this.weatherState.rainIntensity,
      nightFactor: palette.nightFactor,
      dawnFactor: palette.dawnFactor,
      waterfallBoost: this.weatherState.waterfallBoost,
      cameraX: this.camera.position.x,
      cameraY: this.camera.position.y,
      cameraZ: this.camera.position.z,
      cameraFwdX: this._camFwd.x,
      cameraFwdY: this._camFwd.y,
      cameraFwdZ: this._camFwd.z,
      cameraUpX: this._camUp.x,
      cameraUpY: this._camUp.y,
      cameraUpZ: this._camUp.z,
      vehicleX: this.vehicleState.x,
      vehicleY: this.vehicleState.y,
      vehicleZ: this.vehicleState.z,
      radioWorldPos: {
        x: this.world.radioWorldPos.x,
        y: this.world.radioWorldPos.y,
        z: this.world.radioWorldPos.z,
      },
      dt,
    });

    // Reverse camera proximity calculation & automotive sensor beeps (active ONLY in R gear)
    const inReverse = this.phase === 'playing' && this.vehicleState.gear === -1;
    if (inReverse) {
      this.reverseDistanceM = this.computeRearProximityDistance();
      const interval = computeReverseBeepInterval(this.reverseDistanceM);
      if (interval > 0) {
        this.reverseBeepTimer -= dt;
        if (this.reverseBeepTimer <= 0) {
          this.reverseBeepTimer = interval;
          const urgency = Math.max(0, Math.min(1, 1 - (this.reverseDistanceM - 0.7) / 3.9));
          this.audio.playReverseBeep(urgency);
        }
      } else {
        this.reverseBeepTimer = 0.05;
      }
    } else {
      this.reverseDistanceM = 10;
      this.reverseBeepTimer = 0;
    }

    // Update live round-robin mirror (1 per frame in cockpit/interior) & reverse camera (only while in R gear!)
    this.renderCockpitAuxiliaryViews(inReverse);

    // Render main frame
    this.renderCurrentFrame();
    this.renderedFrames++;

    if (!this.firstFrameRendered && this.renderedFrames >= 2) {
      if (this.hasRenderedPixels() || this.renderedFrames >= 4) {
        this.firstFrameRendered = true;
        this.notifyFirstFrameRendered();
      }
    }

    // Throttled HUD snapshot (~10 Hz) so React stays silky smooth
    this.hudTimer += rawDt;
    if (this.hudTimer >= 0.095) {
      this.hudTimer = 0;
      this.emitHud();
    }

    if (this.isSoftwareGl) {
      this.scheduleAfterDraw();
    } else {
      this.frameId = requestAnimationFrame(this.loop);
    }
  };

  private snapShadowLight(
    light: THREE.DirectionalLight,
    sunDir: THREE.Vector3,
    tx: number,
    ty: number,
    tz: number,
    dist: number,
    frustumWidth: number
  ): void {
    const mapRes = Math.max(1, light.shadow.mapSize.x || 1024);
    const texelSize = frustumWidth / mapRes;
    this._shadowFwd.copy(sunDir).normalize();
    this._shadowRight.crossVectors(this._shadowUp, this._shadowFwd).normalize();
    this._shadowOrthoUp.crossVectors(this._shadowFwd, this._shadowRight).normalize();

    this._shadowTarget.set(tx, ty, tz);
    const u = Math.floor(this._shadowTarget.dot(this._shadowRight) / texelSize) * texelSize;
    const v = Math.floor(this._shadowTarget.dot(this._shadowOrthoUp) / texelSize) * texelSize;
    const w = this._shadowTarget.dot(this._shadowFwd);

    const sx = this._shadowRight.x * u + this._shadowOrthoUp.x * v + this._shadowFwd.x * w;
    const sy = this._shadowRight.y * u + this._shadowOrthoUp.y * v + this._shadowFwd.y * w;
    const sz = this._shadowRight.z * u + this._shadowOrthoUp.z * v + this._shadowFwd.z * w;

    light.target.position.set(sx, sy, sz);
    light.position.set(sx + this._shadowFwd.x * dist, sy + this._shadowFwd.y * dist, sz + this._shadowFwd.z * dist);
    light.target.updateMatrixWorld();
  }

  /**
   * Computes approximate obstacle / steep bank / road verge / boundary distance directly behind the vehicle (0.5..5.0m).
   */
  private computeRearProximityDistance(): number {
    const s = this.vehicleState;
    const bx = -Math.sin(s.heading);
    const bz = -Math.cos(s.heading);
    const startDist = 2.0; // rear bumper distance from vehicle origin
    const baseRoad = getRoadInfo(s.x, s.z);
    for (let d = 0.5; d <= 4.8; d += 0.35) {
      const px = s.x + bx * (startDist + d);
      const pz = s.z + bz * (startDist + d);
      // World edge guard
      if (Math.hypot(px, pz - 220) > WORLD_RADIUS - 14) return d;
      // Steep embankment or boulder slope check
      const py = groundHeightAt(px, pz);
      if (Math.abs(py - (s.y - 0.65)) > 1.45) return d;
      // Deep off-road ditch warning behind road shoulder
      const rInfo = getRoadInfo(px, pz);
      if (rInfo.distance > baseRoad.halfWidth + 3.6 && rInfo.surface !== 'tar' && rInfo.surface !== 'mud') {
        return Math.max(0.9, d);
      }
    }
    return 10;
  }

  private renderCockpitAuxiliaryViews(inReverse: boolean): void {
    const showAux =
      (this.phase === 'playing' && this.cameraMode === 'cockpit') ||
      (this.phase === 'showroom' && this.showroomMode === 'interior');

    if (!showAux) {
      this.mirrorForceNext = true;
      this.vehicleRig.setReverseCameraTexture(null, false, 0, 10);
      return;
    }

    const s = this.vehicleState;
    this.mirrorFrameCounter++;
    const movedForMirror = Math.hypot(s.x - this.lastMirrorX, s.z - this.lastMirrorZ);
    const yawForMirror = Math.abs(s.heading - this.lastMirrorYaw);
    const moving = movedForMirror > 0.06 || yawForMirror > 0.015 || Math.abs(s.speed) > 0.25 || Math.abs(s.steerAngle) > 0.03;
    const renderMirrorThisFrame =
      this.mirrorForceNext ||
      (moving ? this.mirrorFrameCounter % 2 === 0 : this.mirrorFrameCounter % 6 === 0);

    if (!renderMirrorThisFrame && !inReverse) {
      return;
    }

    const prevTarget = this.renderer.getRenderTarget();
    const prevShadowAuto = this.renderer.shadowMap.autoUpdate;
    const prevRaysVis = this.world.godRaysGroup.visible;
    const prevPartVis = this.particles.group.visible;

    this.renderer.shadowMap.autoUpdate = false;
    this.world.godRaysGroup.visible = false;
    this.particles.group.visible = false;
    this.vehicleRig.setShadowMirrorProxyMode?.(true);
    // Update body world matrix at most ONCE per auxiliary pass instead of per camera
    this.vehicleRig.body.updateMatrixWorld(true);

    const placeBodyCamera = (
      cam: THREE.PerspectiveCamera,
      lx: number,
      ly: number,
      lz: number,
      tx: number,
      ty: number,
      tz: number
    ) => {
      this._auxLocal.set(lx, ly, lz);
      this.vehicleRig.body.localToWorld(this._auxLocal);
      cam.position.copy(this._auxLocal);

      this._auxLook.set(tx, ty, tz);
      this.vehicleRig.body.localToWorld(this._auxLook);
      cam.lookAt(this._auxLook);
      cam.updateMatrixWorld();
    };

    const prevHandsVis = this.vehicleRig.driverHands.visible;
    this.vehicleRig.driverHands.visible = false;

    // 1. Live Mirror (throttled round-robin: 1 per 2 frames moving, 1 per 6 frames parked)
    if (renderMirrorThisFrame) {
      this.mirrorForceNext = false;
      this.lastMirrorX = s.x;
      this.lastMirrorZ = s.z;
      this.lastMirrorYaw = s.heading;
      const slot = this.mirrorSlot;
      this.mirrorSlot = (this.mirrorSlot + 1) % 3;

      if (slot === 0) {
        placeBodyCamera(this.mirrorRearCam, 0, 1.48, -1.96, 0, 1.25, -18);
        this.renderer.setRenderTarget(this.mirrorRearRT);
        this.renderer.clear();
        this.renderer.render(this.scene, this.mirrorRearCam);
      } else if (slot === 1) {
        const doorYaw = -s.doorAngle;
        const sx = 1.18 + Math.sin(doorYaw) * 0.2;
        const sz = 0.24;
        placeBodyCamera(this.mirrorLeftCam, sx, 1.07, sz, sx + 3.2, 0.96, sz - 14);
        this.renderer.setRenderTarget(this.mirrorLeftRT);
        this.renderer.clear();
        this.renderer.render(this.scene, this.mirrorLeftCam);
      } else {
        const doorYaw = s.doorAngle;
        const sx = -1.18 + Math.sin(doorYaw) * 0.2;
        const sz = 0.24;
        placeBodyCamera(this.mirrorRightCam, sx, 1.07, sz, sx - 3.2, 0.96, sz - 14);
        this.renderer.setRenderTarget(this.mirrorRightRT);
        this.renderer.clear();
        this.renderer.render(this.scene, this.mirrorRightCam);
      }
    }

    // 2. Reverse Camera (ONLY renders while in R gear!)
    if (inReverse) {
      placeBodyCamera(this.reverseCam, 0, 0.92, -2.18, 0, 0.12, -8.5);
      this.renderer.setRenderTarget(this.reverseCamRT);
      this.renderer.clear();
      this.renderer.render(this.scene, this.reverseCam);
      this.vehicleRig.setReverseCameraTexture(
        this.reverseCamRT.texture,
        true,
        s.steerAngle,
        this.reverseDistanceM
      );
    } else {
      this.vehicleRig.setReverseCameraTexture(null, false, 0, 10);
    }

    this.vehicleRig.setShadowMirrorProxyMode?.(false);
    this.vehicleRig.driverHands.visible = prevHandsVis;
    this.world.godRaysGroup.visible = prevRaysVis;
    this.particles.group.visible = prevPartVis;
    this.renderer.shadowMap.autoUpdate = prevShadowAuto;
    this.renderer.setRenderTarget(prevTarget);
  }

  private renderCurrentFrame(): void {
    // Lossless chunk frustum culling strictly for the main camera pass; restored immediately afterward so mirrors/shadows see every chunk
    this.world.applyFrustumCulling(this.camera);
    if (this.isSoftwareGl || !this.postProc) {
      this.renderer.render(this.scene, this.camera);
    } else {
      // Project sun direction to screen UV for subtle radial god-ray scatter
      this._sunWorld
        .copy(this.world.sunDirection)
        .multiplyScalar(400)
        .add(this.camera.position);
      this._proj.copy(this._sunWorld).project(this.camera);
      const sunVisible = this._proj.z < 1 ? Math.max(0, 1 - Math.hypot(this._proj.x * 0.5, this._proj.y * 0.5)) : 0;

      this.postProc.update({
        time: this.elapsed,
        bloom: true,
        godRays: this.cameraMode !== 'cockpit',
        motionBlur: this.phase === 'playing' && this.cameraMode !== 'cockpit',
        heatHaze: this.cameraMode !== 'cockpit',
        cockpitMode: this.cameraMode === 'cockpit',
        speedNorm: Math.max(0, (this.vehicleState.speedKmh - 22) / 70),
        sunScreenX: this._proj.x * 0.5 + 0.5,
        sunScreenY: this._proj.y * 0.5 + 0.5,
        sunVisible,
      });
      this.postProc.render();
    }
    this.world.restoreAllChunksVisible();
  }

  private hasRenderedPixels(): boolean {
    try {
      const gl = this.renderer.getContext();
      if (!gl) return true;
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      if (w < 4 || h < 4) return false;
      const px = new Uint8Array(4);
      // Sample upper sky, mid horizon, and lower road — only runs during initial loading
      const pts: Array<[number, number]> = [
        [Math.floor(w * 0.72), Math.floor(h * 0.8)],
        [Math.floor(w * 0.5), Math.floor(h * 0.5)],
        [Math.floor(w * 0.65), Math.floor(h * 0.35)],
      ];
      let brightCount = 0;
      const minSum =
        this.lastPalette.nightFactor > 0.35 || this.weatherState.rainIntensity > 0.4 ? 10 : 50;
      for (const [x, y] of pts) {
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        if (px[3] > 200 && px[0] + px[1] + px[2] > minSum) {
          brightCount++;
        }
      }
      return brightCount >= 2;
    } catch {
      return true;
    }
  }

  private notifyFirstFrameRendered(): void {
    const fire = () => {
      if (this.disposed) return;
      this.callbacks.onLoadProgress(100, 'Ready');
      this.callbacks.onFirstFrameRendered?.();
    };
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const pollReady = () => {
        if (this.disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.UNSIGNALED) {
          this.firstFrameTimer = window.setTimeout(pollReady, 8);
        } else {
          if (sync) gl.deleteSync(sync);
          this.firstFrameTimer = 0;
          requestAnimationFrame(() => requestAnimationFrame(fire));
        }
      };
      this.firstFrameTimer = window.setTimeout(pollReady, 8);
    } else {
      requestAnimationFrame(() => requestAnimationFrame(fire));
    }
  }

  private scheduleAfterDraw(): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(this.loop, 90);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(this.loop, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private emitHud(): void {
    const s = this.vehicleState;
    this.callbacks.onHudUpdate({
      speedKmh: Math.round(s.speedKmh),
      rpm: Math.round(s.rpm),
      gear: s.gear,
      altitudeM: getAltitudeMeters(s.y),
      compassDir: getCompassLabel(s.heading),
      compassDeg: Math.round(getCompassDegrees(s.heading)),
      surface: s.surface,
      lowRange: s.lowRange,
      diffLock: s.diffLockFront || s.diffLockRear,
      headlights: s.headlights,
      headlightMode: s.headlightMode,
      passLight: s.passLight,
      domeLight: s.domeLight,
      washerActive: s.washerActive,
      wipers: s.wipers,
      wiperMode: s.wiperMode,
      handbrakeEngaged: s.handbrakeEngaged,
      doorsOpen: s.doorsOpen,
      cameraMode: this.cameraMode,
      fps: this.currentFps,
      distanceM: Math.round(s.distanceTraveled),
      vehicleX: s.x,
      vehicleZ: s.z,
      heading: s.heading,
      roadS: s.roadS,
      inBananaTrail: s.roadS > TAR_END_S + 8,
      ignitionPhase: s.ignitionPhase,
      clutchActive: s.clutchSmoothed > 0.2,
      shiftActive: s.shiftActive,
      indicatorDir: this.indicatorDir,
      notice: this.noticeText,
      clockTime: this.clockCache.timeLabel,
      clockDate: this.clockCache.dateLabel,
      skyPhaseLabel: this.lastPalette.phaseLabel,
      weatherPhase: this.weatherState.phase,
      weatherLabel: getWeatherLabel(this.weatherState.phase),
      fogLights: s.fogLights,
      coins: this.progress.coins,
      isWalking: this.isWalking,
      isSittingBench: this.isSittingBench,
      interactionPrompt: this.interactionPrompt,
      nearSummitShop: this.nearSummitShop,
      shopOpen: this.shopOpen,
      cinematicTitle: this.cinematicActive ? 'Munnar Hilltop Viewpoint · 1,720m' : null,
      photoMode: this.photoMode,
      photoHour: this.photoHour,
      photoFilter: this.photoFilter,
      activeMission: this.progress.activeMission,
      activeMissionLabel: this.progress.activeMission
        ? MISSION_DEFS.find((m) => m.id === this.progress.activeMission?.id)?.title ?? null
        : null,
      trailTimeS: Math.round(this.trailTimeS * 10) / 10,
      bestSummitTimeS: this.progress.bestSummitTimeS,
      damageScore: Math.max(0, Math.min(100, 100 - this.trailDamageScore)),
      winchOwned: this.progress.upgrades.winch,
      winchActive: this.winchActive,
      progress: {
        ...this.progress,
        upgrades: { ...this.progress.upgrades },
        activeMission: this.progress.activeMission ? { ...this.progress.activeMission } : null,
      },
    });
  }

  private applyLightingPaletteImmediate(pal: LightingPalette): void {
    this.skyBgColor.set(pal.fogColor);
    this.scene.background = this.skyBgColor;
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.set(pal.fogColor);
      this.scene.fog.near = pal.fogNear;
      this.scene.fog.far = pal.fogFar;
    }
    this.hemiLight.color.set(pal.hemiSky);
    this.hemiLight.groundColor.set(pal.hemiGround);
    this.hemiLight.intensity = pal.hemiIntensity;
    this.ambientLight.color.set(pal.ambientColor);
    this.ambientLight.intensity = pal.ambientIntensity;
    this.sunLight.color.set(pal.sunColor);
    this.sunLight.intensity = Math.max(pal.sunIntensity, pal.moonIntensity);
    this.renderer.toneMappingExposure = pal.exposure;
  }

  private applyLightingPaletteSmooth(pal: LightingPalette, dt: number, lightningFlash: number): void {
    const rate = lightningFlash > 0.05 ? 1.0 : 1 - Math.exp(-dt * 2.2);
    this.targetFogColor.set(pal.fogColor);
    this.targetHemiSky.set(pal.hemiSky);
    this.targetHemiGround.set(pal.hemiGround);
    this.targetAmbientColor.set(pal.ambientColor);
    this.targetSunColor.set(pal.sunIntensity >= pal.moonIntensity ? pal.sunColor : '#a6c0f0');

    this.skyBgColor.lerp(this.targetFogColor, rate);
    this.scene.background = this.skyBgColor;
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.lerp(this.targetFogColor, rate);
      this.scene.fog.near += (pal.fogNear - this.scene.fog.near) * rate;
      this.scene.fog.far += (pal.fogFar - this.scene.fog.far) * rate;
    }
    this.hemiLight.color.lerp(this.targetHemiSky, rate);
    this.hemiLight.groundColor.lerp(this.targetHemiGround, rate);
    this.hemiLight.intensity += (pal.hemiIntensity - this.hemiLight.intensity) * rate;
    this.ambientLight.color.lerp(this.targetAmbientColor, rate);
    this.ambientLight.intensity += (pal.ambientIntensity - this.ambientLight.intensity) * rate;
    this.sunLight.color.lerp(this.targetSunColor, rate);
    const keyIntensity = Math.max(pal.sunIntensity, pal.moonIntensity);
    this.sunLight.intensity += (keyIntensity - this.sunLight.intensity) * rate;
    this.renderer.toneMappingExposure += (pal.exposure - this.renderer.toneMappingExposure) * rate;
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    if (this.firstFrameTimer) {
      clearTimeout(this.firstFrameTimer);
      this.firstFrameTimer = 0;
    }
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    window.removeEventListener('pointerdown', this.handleFirstGesture, { capture: true });
    document.removeEventListener('visibilitychange', this.handleVisibility);
    document.removeEventListener('fullscreenchange', this.handleResize);
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    el.removeEventListener('wheel', this.handleWheel);
    el.removeEventListener('webglcontextlost', this.handleContextLost);

    this.audio.dispose();
    this.postProc?.dispose();
    this.world.dispose();
    this.vehicleRig.dispose();
    this.worldDriver.dispose();
    this.particles.dispose();
    this.textures.dispose();
    this.dynamicSkyEnv.dispose();
    this.cubeRT?.dispose();
    this.mirrorRearRT.dispose();
    this.mirrorLeftRT.dispose();
    this.mirrorRightRT.dispose();
    this.reverseCamRT.dispose();
    this.winchLineGeo.dispose();
    (this.winchLine.material as THREE.Material).dispose();
    this.renderer.dispose();
    if (el.parentNode === this.container) {
      this.container.removeChild(el);
    }
  }
}

function detectSoftwareGl(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}
