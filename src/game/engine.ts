import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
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
  releaseHandAction,
  startHandAction,
  stepHandAction,
  type HandActionType,
  type IgnitionPhase,
} from './drivingRealism';
import {
  getAltitudeMeters,
  getBiomeAt,
  getCompassDegrees,
  getCompassLabel,
  getRoadInfo,
  getSpawnTransform,
  groundHeightAt,
  sampleRoadByS,
  TAR_END_S,
  WORLD_RADIUS,
} from './worldMath';
import { createProceduralTextureLibrary, loadExternalTextureSets } from './textures';
import { createVehicleRig } from './vehicleModel';
import { loadGlbVehicleRig } from './vehicles/glbVehicleLoader';
import { createMunnarWorld } from './worldBuilder';
import { createParticleSystem } from './particles';
import { createPostProcessingRig, type PostProcessingRig } from './postProcessing';
import { OffroadAudioEngine } from './audio';
import type { CameraMode, GameSettings, PaintColorId, SurfaceType } from './settings';

export type GamePhase = 'loading' | 'title' | 'showroom' | 'playing' | 'paused';
export type ShowroomMode = 'exterior' | 'interior';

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
  wipers: boolean;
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
  private roomEnvMap: THREE.Texture;
  private cubeCamera: THREE.CubeCamera | null = null;
  private cubeRT: THREE.WebGLCubeRenderTarget | null = null;
  private vehicleState: VehicleState;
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
  private exhaustTimer = 0;
  private rippleTimer = 0;
  private wheelParticleTimer = 0;
  private fpsFrames = 0;
  private fpsTimer = 0;
  private currentFps = 60;
  private noticeText: string | null = null;
  private noticeTimer = 0;
  private shownMudNotice = false;
  private shownStreamNotice = false;
  private firstFrameRendered = false;
  private firstFrameTimer = 0;
  private renderedFrames = 0;
  private disposed = false;
  private showroomSavedState: { doorsOpen: boolean; wipers: boolean; headlights: boolean } | null = null;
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
    const pr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(width, height);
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

    // 2. Environment map strictly reserved for glossy vehicle paint, glass, mirrors & chrome (NOT applied globally to matte terrain/foliage!)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.roomEnvMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = null;
    pmrem.dispose();

    // 3. Natural morning outdoor lighting: stronger warm morning sun + brighter sky fill + gentle shadow lift
    const hemi = new THREE.HemisphereLight(0xdcebff, 0x828862, 1.45);
    this.scene.add(hemi);

    const shadowFill = new THREE.AmbientLight(0xeef2f5, 0.28);
    this.scene.add(shadowFill);

    // Single warm morning sun key light
    this.sunLight = new THREE.DirectionalLight(0xffdf9e, 3.25);
    this.sunLight.castShadow = !this.isSoftwareGl && initialSettings.effects.shadows;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 160;
    const dNear = 36;
    this.sunLight.shadow.camera.left = -dNear;
    this.sunLight.shadow.camera.right = dNear;
    this.sunLight.shadow.camera.top = dNear;
    this.sunLight.shadow.camera.bottom = -dNear;
    this.sunLight.shadow.bias = -0.00035;
    this.sunLight.shadow.normalBias = 0.055;
    this.sunLight.shadow.radius = 2;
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
    this.world.setEnvMap(this.roomEnvMap);
    this.scene.add(this.world.group);

    // 6. Hero Boxy 4x4 Vehicle + Cockpit Interior
    this.callbacks.onLoadProgress(78, 'Assembling 4x4 expedition rig');
    const spawn = getSpawnTransform();
    this.vehicleState = createInitialVehicleState(spawn.x, spawn.y, spawn.z, spawn.heading);
    this.vehicleRig = createVehicleRig(this.textures, this.isSoftwareGl, initialSettings.paintColor);
    this.vehicleRig.setEnvMap(this.roomEnvMap);
    this.scene.add(this.vehicleRig.root);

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

    // Optional Dynamic CubeCamera reflection probe (GPU Medium/High)
    if (!this.isSoftwareGl) {
      this.cubeRT = new THREE.WebGLCubeRenderTarget(128, {
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
      });
      this.cubeCamera = new THREE.CubeCamera(0.6, 400, this.cubeRT);
      this.scene.add(this.cubeCamera);
    }

    // 7. Particles & Mist
    this.particles = createParticleSystem(this.textures);
    this.scene.add(this.particles.group);

    // 8. Post-processing (EffectComposer skipped on software WebGL)
    if (!this.isSoftwareGl) {
      this.postProc = createPostProcessingRig(this.renderer, this.scene, this.camera, width, height);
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
    (window as unknown as { __oreStats?: () => Record<string, number> }).__oreStats = () => this.getRenderStats();
    this.loop();
  }

  public getRenderStats(): Record<string, number> {
    return {
      fps: this.currentFps,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      frames: this.renderedFrames,
      gear: this.vehicleState.gear,
      handBlend: Math.round(this.handAction.blend * 100) / 100,
      reverseDistM: Math.round(this.reverseDistanceM * 100) / 100,
      mirrorSlot: this.mirrorSlot,
    };
  }

  public setPhase(phase: GamePhase): void {
    const prevPhase = this.phase;
    if (prevPhase === 'showroom' && phase !== 'showroom' && this.showroomSavedState) {
      this.vehicleState.doorsOpen = this.showroomSavedState.doorsOpen;
      this.vehicleState.doorAngle = this.showroomSavedState.doorsOpen ? 1.02 : 0;
      this.vehicleState.wipers = this.showroomSavedState.wipers;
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
        this.showNotice('Hold [I] 1s to start diesel engine · Q/E Gears · Shift Clutch', 4.5);
      }
    } else if (phase === 'showroom') {
      if (prevPhase !== 'showroom') {
        this.showroomSavedState = {
          doorsOpen: this.vehicleState.doorsOpen,
          wipers: this.vehicleState.wipers,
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

  public async loadVehicleGlb(file: File): Promise<string> {
    const result = await loadGlbVehicleRig(
      file,
      this.textures,
      this.isSoftwareGl,
      this.settings.paintColor
    );
    const oldRig = this.vehicleRig;
    this.scene.remove(oldRig.root);
    oldRig.dispose();

    this.vehicleRig = result.rig;
    this.vehicleRig.setEnvMap(
      !this.isSoftwareGl && this.cubeRT
        ? this.cubeRT.texture
        : this.roomEnvMap
    );
    this.vehicleRig.setShowHands(this.phase !== 'showroom' || this.showroomMode !== 'interior');
    this.vehicleRig.setMirrorTexture('rear', this.mirrorRearRT.texture);
    this.vehicleRig.setMirrorTexture('left', this.mirrorLeftRT.texture);
    this.vehicleRig.setMirrorTexture('right', this.mirrorRightRT.texture);
    this.vehicleRig.updateFromState(this.vehicleState, true);
    this.scene.add(this.vehicleRig.root);
    this.shadowForceUpdate = true;

    const { summary } = result;
    const msg = `Loaded GLB (${summary.meshes} meshes, ${summary.detectedWheels} wheels${summary.removedBrandNodes > 0 ? `, ${summary.removedBrandNodes} brand nodes removed` : ''})`;
    this.showNotice(msg, 4.0);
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
    if (!this.isSoftwareGl) {
      const targetPr =
        next.preset === 'low'
          ? 1
          : next.preset === 'medium'
          ? Math.min(window.devicePixelRatio || 1, 1.5)
          : Math.min(window.devicePixelRatio || 1, 2);
      this.renderer.setPixelRatio(targetPr);
      const w = Math.max(320, this.container.clientWidth || window.innerWidth);
      const h = Math.max(240, this.container.clientHeight || window.innerHeight);
      this.renderer.setSize(w, h);
      this.postProc?.resize(w, h, targetPr);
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
    this.vehicleState.headlights = !this.vehicleState.headlights;
    this.triggerHandAction('lights');
    this.audio.playClick(580);
    this.emitHud();
  }

  public toggleWipers(): void {
    this.vehicleState.wipers = !this.vehicleState.wipers;
    this.triggerHandAction('wipers');
    this.audio.playClick(510);
    this.emitHud();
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
    const targetS = Math.max(14, Math.min(700, this.vehicleState.roadS));
    const n = sampleRoadByS(targetS);
    const y = groundHeightAt(n.x, n.z);
    const fresh = createInitialVehicleState(n.x, y, n.z, Math.atan2(n.tx, n.tz));
    fresh.headlights = this.vehicleState.headlights;
    fresh.wipers = this.vehicleState.wipers;
    fresh.lowRange = this.vehicleState.lowRange;
    fresh.diffLockFront = this.vehicleState.diffLockFront;
    fresh.diffLockRear = this.vehicleState.diffLockRear;
    fresh.distanceTraveled = this.vehicleState.distanceTraveled;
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
    const pr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, this.settings.preset === 'low' ? 1 : 2);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(width, height);
    this.postProc?.resize(width, height, pr);
    if (this.renderedFrames > 0) {
      this.renderCurrentFrame();
    }
  };

  private handleBlur = () => {
    this.keys.clear();
    this.pointerDown = false;
    this.setHornHeld(false);
    releaseHandAction(this.handAction, 'ignition');
    triggerIgnitionRelease(this.vehicleState);
  };

  private handleVisibility = () => {
    if (document.hidden) {
      this.keys.clear();
      this.pointerDown = false;
      this.setHornHeld(false);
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
      this.cameraYawOffset = THREE.MathUtils.clamp(this.cameraYawOffset - dx * sens, -1.65, 1.65);
      this.cameraPitchOffset = THREE.MathUtils.clamp(this.cameraPitchOffset + dy * sens * 0.65, -0.35, 0.45);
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
    } else if (code === 'KeyF') {
      this.toggleWipers();
    } else if (code === 'KeyG') {
      this.toggleLowRange();
    } else if (code === 'KeyV') {
      this.setHornHeld(true);
    } else if (code === 'KeyO') {
      this.toggleDoors();
    } else if (code === 'KeyN') {
      this.toggleDiffLocks();
    } else if (code === 'KeyZ') {
      this.toggleIndicator(-1);
    } else if (code === 'KeyX') {
      this.toggleIndicator(1);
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
      handbrake: k.has('Space') || this.touchInput.handbrake,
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
        this._desiredCamPos.y - 4.2 - s.pitch * 12 + this.cameraPitchOffset * 8,
        this._desiredCamPos.z + Math.cos(lookYaw) * lookDist
      );
      this.camera.lookAt(this._desiredLook);
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 76 + Math.min(6, s.speedKmh * 0.08), snap ? 1 : 1 - Math.exp(-8 * dt));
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

    // Track real FPS
    this.fpsFrames++;
    this.fpsTimer += rawDt;
    if (this.fpsTimer >= 0.5) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsTimer);
      this.fpsFrames = 0;
      this.fpsTimer = 0;
    }

    const input = this.phase === 'playing' ? this.readInput() : { throttle: 0, brake: 0, steer: 0, handbrake: false };

    if (this.phase === 'playing') {
      stepVehiclePhysics(this.vehicleState, input, dt);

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
        this.audio.playSuspensionThud(Math.min(1, maxCompJump * 3.2));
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
        this.audio.playBodyHit(Math.min(1, Math.max(speedDrop / 6, Math.abs(this.vehicleState.pitchVel) / 4)));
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
        this.vehicleState.wiperPhase += dt * 4.2;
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
    });

    // Update vehicle 3D rig (digital OLED cluster, IK arms/hands, pedals, wipers, suspension, dash screen)
    this.vehicleRig.updateFromState(
      this.vehicleState,
      true,
      this.vehicleState.surface === 'stream' || this.vehicleState.mudFactor > 0.6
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
        this.shadowFrameCounter >= 3 ||
        movedForShadow > 0.35 ||
        turnedForShadow > 0.04)
    ) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowFrameCounter = 0;
      this.shadowForceUpdate = false;
      this.lastShadowX = this.vehicleState.x;
      this.lastShadowZ = this.vehicleState.z;
      this.lastShadowYaw = this.vehicleState.heading;
    }

    // Update chunked Munnar world, shaders & water ripples
    this.world.update(this.vehicleState.x, this.vehicleState.z, this.elapsed, {
      parallaxMud: true,
      leafTranslucency: true,
      waterRipples: true,
      godRays: true,
    });

    // Spawn tyre dust/mud/spray particles & water ripples
    this.vehicleRig.exhaustTip.getWorldPosition(this._exhaustWorld);
    if (this.phase === 'playing') {
      this.exhaustTimer += dt;
      if (
        (this.vehicleState.ignitionPhase === 'running' || this.vehicleState.ignitionPhase === 'cranking') &&
        this.exhaustTimer > (input.throttle > 0.2 ? 0.08 : 0.22)
      ) {
        this.exhaustTimer = 0;
        this.particles.spawnExhaust(
          this._exhaustWorld.x,
          this._exhaustWorld.y,
          this._exhaustWorld.z,
          Math.max(0.05, (this.vehicleState.rpm - 780) / 4400)
        );
      }

      this.wheelParticleTimer += dt;
      if (this.wheelParticleTimer > 0.045 && Math.abs(this.vehicleState.speed) > 1.2) {
        this.wheelParticleTimer = 0;
        for (const w of this.vehicleState.wheels) {
          this.particles.spawnWheelKick(w.worldX, w.worldY, w.worldZ, w.surface, this.vehicleState.speed);
        }
      }

      this.rippleTimer += dt;
      if (this.rippleTimer > 0.16) {
        for (const w of this.vehicleState.wheels) {
          if (w.surface === 'stream') {
            this.rippleTimer = 0;
            this.world.addWaterRipple(w.worldX, w.worldZ, this.elapsed, Math.min(1.4, 0.5 + Math.abs(this.vehicleState.speed) * 0.12));
          }
        }
      }
    }

    this.particles.update(
      dt,
      true,
      true,
      this._exhaustWorld
    );

    // Camera update
    if (this.phase === 'title' || this.phase === 'loading') {
      this.positionTitleCamera(this.elapsed, false);
    } else if (this.phase === 'showroom') {
      this.positionShowroomCamera(dt, false);
    } else if (this.phase === 'playing') {
      this.positionChaseOrCockpitCamera(dt, false);
    }

    // Dynamic CubeCamera reflection probe refresh (GPU only; hides additive rays/particles & avoids shader recompiles)
    if (!this.isSoftwareGl && this.cubeCamera && this.cubeRT) {
      this.probeTimer += dt;
      const distMoved = Math.hypot(
        this.vehicleState.x - this.lastProbePos.x,
        this.vehicleState.z - this.lastProbePos.z
      );
      const shouldUpdate =
        (!this.probeInitialized && this.renderedFrames >= 1) ||
        (this.probeTimer > 2.5 && distMoved > 12.0);
      if (shouldUpdate) {
        this.probeTimer = 0;
        this.lastProbePos.set(this.vehicleState.x, this.vehicleState.y, this.vehicleState.z);
        const prevRaysVis = this.world.godRaysGroup.visible;
        const prevPartVis = this.particles.group.visible;
        this.vehicleRig.root.visible = false;
        this.world.godRaysGroup.visible = false;
        this.particles.group.visible = false;
        if (this.probeInitialized) {
          this.world.setEnvMap(this.roomEnvMap);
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
      indicatorDir: this.indicatorDir,
      biome,
      rainIntensity: 0,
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
      if (this.hasRenderedPixels() || this.renderedFrames >= 12) {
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
      this.vehicleRig.setReverseCameraTexture(null, false, 0, 10);
      return;
    }

    const s = this.vehicleState;
    const prevTarget = this.renderer.getRenderTarget();
    const prevShadowAuto = this.renderer.shadowMap.autoUpdate;
    const prevRaysVis = this.world.godRaysGroup.visible;
    const prevPartVis = this.particles.group.visible;

    this.renderer.shadowMap.autoUpdate = false;
    this.world.godRaysGroup.visible = false;
    this.particles.group.visible = false;

    const placeBodyCamera = (
      cam: THREE.PerspectiveCamera,
      lx: number,
      ly: number,
      lz: number,
      tx: number,
      ty: number,
      tz: number
    ) => {
      this.vehicleRig.body.updateMatrixWorld(true);
      this._auxLocal.set(lx, ly, lz);
      this.vehicleRig.body.localToWorld(this._auxLocal);
      cam.position.copy(this._auxLocal);

      this._auxLook.set(tx, ty, tz);
      this.vehicleRig.body.localToWorld(this._auxLook);
      cam.lookAt(this._auxLook);
      cam.updateMatrixWorld();
    };

    // 1. Live Mirror (STRICTLY ONE per frame, round-robin: 0=rear, 1=left, 2=right)
    const slot = this.mirrorSlot;
    this.mirrorSlot = (this.mirrorSlot + 1) % 3;
    const prevHandsVis = this.vehicleRig.driverHands.visible;
    this.vehicleRig.driverHands.visible = false;

    if (slot === 0) {
      placeBodyCamera(this.mirrorRearCam, 0, 1.48, -1.96, 0, 1.25, -18);
      this.renderer.setRenderTarget(this.mirrorRearRT);
      this.renderer.clear();
      this.renderer.render(this.scene, this.mirrorRearCam);
    } else if (slot === 1) {
      const doorYaw = -s.doorAngle;
      const sx = 1.18 + Math.sin(doorYaw) * 0.2;
      const sz = 0.24 - Math.cos(doorYaw) * 0.0;
      placeBodyCamera(this.mirrorLeftCam, sx, 1.07, sz, sx + 3.2, 0.96, sz - 14);
      this.renderer.setRenderTarget(this.mirrorLeftRT);
      this.renderer.clear();
      this.renderer.render(this.scene, this.mirrorLeftCam);
    } else {
      const doorYaw = s.doorAngle;
      const sx = -1.18 + Math.sin(doorYaw) * 0.2;
      const sz = 0.24 - Math.cos(doorYaw) * 0.0;
      placeBodyCamera(this.mirrorRightCam, sx, 1.07, sz, sx - 3.2, 0.96, sz - 14);
      this.renderer.setRenderTarget(this.mirrorRightRT);
      this.renderer.clear();
      this.renderer.render(this.scene, this.mirrorRightCam);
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

    this.vehicleRig.driverHands.visible = prevHandsVis;
    this.world.godRaysGroup.visible = prevRaysVis;
    this.particles.group.visible = prevPartVis;
    this.renderer.shadowMap.autoUpdate = prevShadowAuto;
    this.renderer.setRenderTarget(prevTarget);
  }

  private renderCurrentFrame(): void {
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
        godRays: true,
        motionBlur: this.phase === 'playing',
        heatHaze: true,
        speedNorm: Math.max(0, (this.vehicleState.speedKmh - 22) / 70),
        sunScreenX: this._proj.x * 0.5 + 0.5,
        sunScreenY: this._proj.y * 0.5 + 0.5,
        sunVisible,
      });
      this.postProc.render();
    }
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
      for (const [x, y] of pts) {
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        if (px[3] > 200 && px[0] + px[1] + px[2] > 75) {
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
      wipers: s.wipers,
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
    });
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
    this.particles.dispose();
    this.textures.dispose();
    this.roomEnvMap.dispose();
    this.cubeRT?.dispose();
    this.mirrorRearRT.dispose();
    this.mirrorLeftRT.dispose();
    this.mirrorRightRT.dispose();
    this.reverseCamRT.dispose();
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
