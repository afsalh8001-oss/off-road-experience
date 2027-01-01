import type { CameraMode, SurfaceType } from './settings';
import type { IgnitionPhase } from './drivingRealism';
import { getStreamCrossings, sampleRoadByS, type BiomeType } from './worldMath';

export const EXPECTED_SOUND_FILES = {
  // Vehicle
  ignition_click: '/sounds/ignition_click.ogg',
  starter_crank: '/sounds/starter_crank.ogg',
  engine_start: '/sounds/engine_start.ogg',
  engine_idle: '/sounds/engine_idle.ogg',
  engine_rev: '/sounds/engine_rev.ogg',
  engine_shutdown: '/sounds/engine_shutdown.ogg',
  gear_shift: '/sounds/gear_shift.ogg',
  turbo_whistle: '/sounds/turbo_whistle.ogg',
  handbrake_pull: '/sounds/handbrake_pull.ogg',
  handbrake_release: '/sounds/handbrake_release.ogg',
  door_open: '/sounds/door_open.ogg',
  door_close: '/sounds/door_close.ogg',
  horn: '/sounds/horn.ogg',
  indicator_tick: '/sounds/indicator_tick.ogg',
  wiper_sweep: '/sounds/wiper_sweep.ogg',
  tyre_tar: '/sounds/tyre_tar.ogg',
  tyre_mud: '/sounds/tyre_mud.ogg',
  tyre_gravel: '/sounds/tyre_gravel.ogg',
  tyre_water: '/sounds/tyre_water.ogg',
  tyre_skid: '/sounds/tyre_skid.ogg',
  suspension_thud: '/sounds/suspension_thud.ogg',
  body_hit: '/sounds/body_hit.ogg',
  // Environment
  env_birds: '/sounds/env_birds.ogg',
  env_insects: '/sounds/env_insects.ogg',
  env_wind_leaves: '/sounds/env_wind_leaves.ogg',
  env_stream: '/sounds/env_stream.ogg',
  env_waterfall: '/sounds/env_waterfall.ogg',
  env_frogs: '/sounds/env_frogs.ogg',
  env_rain: '/sounds/env_rain.ogg',
  env_temple_bell: '/sounds/env_temple_bell.ogg',
  env_cattle: '/sounds/env_cattle.ogg',
} as const;

export type SoundKey = keyof typeof EXPECTED_SOUND_FILES;

interface SoundManifest {
  files?: Partial<Record<SoundKey, string>>;
}

export interface AudioMixSettings {
  master: number;
  engine: number;
  effects: number;
  environment: number;
  muted: boolean;
}

export interface AudioUpdateParams {
  playing: boolean;
  cameraMode: CameraMode;
  doorAngle: number;
  ignitionPhase: IgnitionPhase;
  rpm: number;
  throttle: number;
  engineLoad: number;
  gear: number;
  shiftActive: boolean;
  speedKmh: number;
  surface: SurfaceType;
  lowRange: boolean;
  handbrake: boolean;
  slipAmount: number;
  wiperPhase: number;
  wipersOn: boolean;
  washerActive?: boolean;
  indicatorDir: -1 | 0 | 1;
  biome: BiomeType;
  rainIntensity: number;
  nightFactor?: number;
  dawnFactor?: number;
  waterfallBoost?: number;
  cameraX: number;
  cameraY: number;
  cameraZ: number;
  cameraFwdX: number;
  cameraFwdY: number;
  cameraFwdZ: number;
  cameraUpX: number;
  cameraUpY: number;
  cameraUpZ: number;
  vehicleX: number;
  vehicleY: number;
  vehicleZ: number;
  radioWorldPos?: { x: number; y: number; z: number };
  dt: number;
}

interface SpatialPointSource {
  x: number;
  y: number;
  z: number;
  panner: PannerNode;
  gain: GainNode;
  bufferSrc?: AudioBufferSourceNode | null;
  synthGain?: GainNode;
}

export class OffroadAudioEngine {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;

  // Separate mix buses
  private engineGain: GainNode | null = null;
  private engineCabinFilter: BiquadFilterNode | null = null;
  private effectsGain: GainNode | null = null;
  private interiorSfxBus: GainNode | null = null;
  private exteriorSfxBus: GainNode | null = null;
  private exteriorCabinFilter: BiquadFilterNode | null = null;
  private exteriorCabinGain: GainNode | null = null;
  private envGain: GainNode | null = null;
  private envCabinFilter: BiquadFilterNode | null = null;
  private envCabinGain: GainNode | null = null;

  // Shared noise buffers
  private whiteNoiseBuf: AudioBuffer | null = null;
  private pinkNoiseBuf: AudioBuffer | null = null;

  // Diesel engine continuous layers
  private idleOscA: OscillatorNode | null = null;
  private idleOscB: OscillatorNode | null = null;
  private idleLfo: OscillatorNode | null = null;
  private idleFilter: BiquadFilterNode | null = null;
  private idleGain: GainNode | null = null;

  private revOscA: OscillatorNode | null = null;
  private revOscB: OscillatorNode | null = null;
  private revFilter: BiquadFilterNode | null = null;
  private revGain: GainNode | null = null;

  private clatterFilter: BiquadFilterNode | null = null;
  private clatterGain: GainNode | null = null;

  private turboOsc: OscillatorNode | null = null;
  private turboFilter: BiquadFilterNode | null = null;
  private turboGain: GainNode | null = null;

  private crankOsc: OscillatorNode | null = null;
  private crankLfo: OscillatorNode | null = null;
  private crankGain: GainNode | null = null;

  // Holdable dual-tone horn
  private hornGain: GainNode | null = null;
  private hornOscA: OscillatorNode | null = null;
  private hornOscB: OscillatorNode | null = null;
  private hornBufferSrc: AudioBufferSourceNode | null = null;
  private hornHeld = false;

  // Distinct tyre contact layers (tar, mud, gravel, water) + skid
  private tireTarGain: GainNode | null = null;
  private tireTarFilter: BiquadFilterNode | null = null;
  private tireMudGain: GainNode | null = null;
  private tireMudFilter: BiquadFilterNode | null = null;
  private tireGravelGain: GainNode | null = null;
  private tireGravelFilter: BiquadFilterNode | null = null;
  private tireWaterGain: GainNode | null = null;
  private tireWaterFilter: BiquadFilterNode | null = null;
  private skidGain: GainNode | null = null;
  private skidOsc: OscillatorNode | null = null;
  private skidNoiseGain: GainNode | null = null;
  private skidNoiseFilter: BiquadFilterNode | null = null;

  // Environment continuous beds
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private insectGain: GainNode | null = null;
  private insectFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;

  // 3D positional streams & waterfalls
  private streamSources: SpatialPointSource[] = [];
  private waterfallSources: SpatialPointSource[] = [];
  private villageAnchors: Array<{ x: number; y: number; z: number; hasTemple: boolean }> = [];

  // Optional external decoded audio files from /public/sounds/
  private buffers: Partial<Record<SoundKey, AudioBuffer>> = {};
  private bufferLoops: Partial<Record<SoundKey, { src: AudioBufferSourceNode; gain: GainNode }>> = {};
  private bufferCrankSrc: AudioBufferSourceNode | null = null;
  private bufferCrankGain: GainNode | null = null;
  private manifestRequested = false;

  // Edge/event trackers
  private lastCranking = false;
  private lastHandbrake = false;
  private lastThrottle = 0;
  private lastWiperDir = 0;
  private indicatorTimer = 0;
  private indicatorHigh = true;
  private birdTimer = 1.6;
  private frogTimer = 2.8;
  private templeTimer = 8.0;
  private cattleTimer = 13.0;
  private radioNoteTimer = 0.5;
  private radioNoteIdx = 0;
  private envPhase = 0;

  private initialized = false;
  private disposed = false;
  private shiftClickTimer = 0;
  private mix: AudioMixSettings = {
    master: 0.72,
    engine: 0.85,
    effects: 0.80,
    environment: 0.70,
    muted: false,
  };

  public unlock(): void {
    if (this.disposed) return;
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      this.ctx = ctx;

      // Gentle master limiter prevents clipping when horn + turbo + waterfalls + engine stack
      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -10;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.008;
      this.compressor.release.value = 0.16;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.mix.muted ? 0 : this.mix.master;
      this.compressor.connect(this.masterGain);
      this.masterGain.connect(ctx.destination);

      // Engine bus (muffled in closed cockpit, crisp outside or with doors open)
      this.engineGain = ctx.createGain();
      this.engineGain.gain.value = this.mix.engine;
      this.engineCabinFilter = ctx.createBiquadFilter();
      this.engineCabinFilter.type = 'lowpass';
      this.engineCabinFilter.frequency.value = 16000;
      this.engineCabinFilter.Q.value = 0.7;
      this.engineCabinFilter.connect(this.engineGain);
      this.engineGain.connect(this.compressor);

      // Effects bus: interior stays crisp, exterior gets cabin-muffled
      this.effectsGain = ctx.createGain();
      this.effectsGain.gain.value = this.mix.effects;
      this.effectsGain.connect(this.compressor);

      this.interiorSfxBus = ctx.createGain();
      this.interiorSfxBus.gain.value = 1.0;
      this.interiorSfxBus.connect(this.effectsGain);

      this.exteriorCabinFilter = ctx.createBiquadFilter();
      this.exteriorCabinFilter.type = 'lowpass';
      this.exteriorCabinFilter.frequency.value = 16000;
      this.exteriorCabinFilter.Q.value = 0.7;
      this.exteriorCabinGain = ctx.createGain();
      this.exteriorCabinGain.gain.value = 1.0;
      this.exteriorSfxBus = ctx.createGain();
      this.exteriorSfxBus.gain.value = 1.0;
      this.exteriorSfxBus.connect(this.exteriorCabinFilter);
      this.exteriorCabinFilter.connect(this.exteriorCabinGain);
      this.exteriorCabinGain.connect(this.effectsGain);

      // Environment bus (muffled in closed cabin, rushes in when doors open)
      this.envGain = ctx.createGain();
      this.envGain.gain.value = this.mix.environment;
      this.envCabinFilter = ctx.createBiquadFilter();
      this.envCabinFilter.type = 'lowpass';
      this.envCabinFilter.frequency.value = 16000;
      this.envCabinFilter.Q.value = 0.6;
      this.envCabinGain = ctx.createGain();
      this.envCabinGain.gain.value = 1.0;
      this.envCabinFilter.connect(this.envCabinGain);
      this.envCabinGain.connect(this.envGain);
      this.envGain.connect(this.compressor);

      // Shared white & pink noise buffers (3s long so grain repeats aren't obvious)
      const bufLen = ctx.sampleRate * 3;
      this.whiteNoiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
      const wd = this.whiteNoiseBuf.getChannelData(0);
      for (let i = 0; i < bufLen; i++) wd[i] = Math.random() * 2 - 1;

      this.pinkNoiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
      const pd = this.pinkNoiseBuf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < bufLen; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        pd[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
        b6 = white * 0.115926;
      }

      this.buildEngineLayers(ctx);
      this.buildHornLayer(ctx);
      this.buildTireAndSkidLayers(ctx);
      this.buildEnvironmentLayers(ctx);

      this.initialized = true;
      void this.loadExternalSoundsIfPresent();
    } catch {
      // Audio unavailable in restricted/headless contexts
    }
  }

  private buildEngineLayers(ctx: AudioContext): void {
    const out = this.engineCabinFilter!;

    // 1. Diesel idle chug
    this.idleFilter = ctx.createBiquadFilter();
    this.idleFilter.type = 'lowpass';
    this.idleFilter.frequency.value = 165;
    this.idleFilter.Q.value = 2.6;
    this.idleGain = ctx.createGain();
    this.idleGain.gain.value = 0;

    this.idleOscA = ctx.createOscillator();
    this.idleOscA.type = 'sawtooth';
    this.idleOscA.frequency.value = 26;
    this.idleOscB = ctx.createOscillator();
    this.idleOscB.type = 'triangle';
    this.idleOscB.frequency.value = 52;
    this.idleLfo = ctx.createOscillator();
    this.idleLfo.type = 'sine';
    this.idleLfo.frequency.value = 13;
    const idleLfoDepth = ctx.createGain();
    idleLfoDepth.gain.value = 0.022;
    this.idleLfo.connect(idleLfoDepth);
    idleLfoDepth.connect(this.idleGain.gain);
    this.idleOscA.connect(this.idleFilter);
    this.idleOscB.connect(this.idleFilter);
    this.idleFilter.connect(this.idleGain);
    this.idleGain.connect(out);

    // 2. Diesel rev / load bark
    this.revFilter = ctx.createBiquadFilter();
    this.revFilter.type = 'bandpass';
    this.revFilter.frequency.value = 280;
    this.revFilter.Q.value = 1.4;
    this.revGain = ctx.createGain();
    this.revGain.gain.value = 0;

    this.revOscA = ctx.createOscillator();
    this.revOscA.type = 'sawtooth';
    this.revOscA.frequency.value = 55;
    this.revOscB = ctx.createOscillator();
    this.revOscB.type = 'square';
    this.revOscB.frequency.value = 110;
    this.revOscA.connect(this.revFilter);
    this.revOscB.connect(this.revFilter);
    this.revFilter.connect(this.revGain);
    this.revGain.connect(out);

    // 3. Diesel combustion clatter
    const clatterSrc = ctx.createBufferSource();
    clatterSrc.buffer = this.whiteNoiseBuf;
    clatterSrc.loop = true;
    this.clatterFilter = ctx.createBiquadFilter();
    this.clatterFilter.type = 'bandpass';
    this.clatterFilter.frequency.value = 820;
    this.clatterFilter.Q.value = 2.6;
    this.clatterGain = ctx.createGain();
    this.clatterGain.gain.value = 0;
    clatterSrc.connect(this.clatterFilter);
    this.clatterFilter.connect(this.clatterGain);
    this.clatterGain.connect(out);

    // 4. Turbocharger whistle spool (sine + air hiss sheen tied to boost/load)
    this.turboOsc = ctx.createOscillator();
    this.turboOsc.type = 'sine';
    this.turboOsc.frequency.value = 1650;
    this.turboFilter = ctx.createBiquadFilter();
    this.turboFilter.type = 'bandpass';
    this.turboFilter.frequency.value = 2200;
    this.turboFilter.Q.value = 3.2;
    this.turboGain = ctx.createGain();
    this.turboGain.gain.value = 0;
    this.turboOsc.connect(this.turboFilter);
    this.turboFilter.connect(this.turboGain);
    this.turboGain.connect(out);

    // 5. Starter crank chug
    this.crankGain = ctx.createGain();
    this.crankGain.gain.value = 0;
    const crankFilter = ctx.createBiquadFilter();
    crankFilter.type = 'bandpass';
    crankFilter.frequency.value = 210;
    crankFilter.Q.value = 2.2;
    this.crankOsc = ctx.createOscillator();
    this.crankOsc.type = 'sawtooth';
    this.crankOsc.frequency.value = 86;
    this.crankLfo = ctx.createOscillator();
    this.crankLfo.type = 'sine';
    this.crankLfo.frequency.value = 6.2;
    const crankLfoGain = ctx.createGain();
    crankLfoGain.gain.value = 26;
    this.crankLfo.connect(crankLfoGain);
    crankLfoGain.connect(this.crankOsc.frequency);
    this.crankOsc.connect(crankFilter);
    crankFilter.connect(this.crankGain);
    this.crankGain.connect(out);

    this.idleOscA.start();
    this.idleOscB.start();
    this.idleLfo.start();
    this.revOscA.start();
    this.revOscB.start();
    clatterSrc.start();
    this.turboOsc.start();
    this.crankOsc.start();
    this.crankLfo.start();
  }

  private buildHornLayer(ctx: AudioContext): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1280;
    this.hornGain = ctx.createGain();
    this.hornGain.gain.value = 0;
    this.hornOscA = ctx.createOscillator();
    this.hornOscA.type = 'sawtooth';
    this.hornOscA.frequency.value = 349;
    this.hornOscB = ctx.createOscillator();
    this.hornOscB.type = 'sawtooth';
    this.hornOscB.frequency.value = 440;
    this.hornOscA.connect(filter);
    this.hornOscB.connect(filter);
    filter.connect(this.hornGain);
    this.hornGain.connect(this.exteriorSfxBus!);
    this.hornOscA.start();
    this.hornOscB.start();
  }

  private buildTireAndSkidLayers(ctx: AudioContext): void {
    const out = this.exteriorSfxBus!;
    const makeNoiseLayer = (buf: AudioBuffer | null, type: BiquadFilterType, freq: number, q: number) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = freq;
      filter.Q.value = q;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter);
      filter.connect(gain);
      gain.connect(out);
      src.start();
      return { filter, gain };
    };

    const tar = makeNoiseLayer(this.pinkNoiseBuf, 'bandpass', 560, 0.8);
    this.tireTarFilter = tar.filter;
    this.tireTarGain = tar.gain;

    const mud = makeNoiseLayer(this.pinkNoiseBuf, 'bandpass', 260, 1.9);
    this.tireMudFilter = mud.filter;
    this.tireMudGain = mud.gain;

    const gravel = makeNoiseLayer(this.whiteNoiseBuf, 'bandpass', 1450, 1.2);
    this.tireGravelFilter = gravel.filter;
    this.tireGravelGain = gravel.gain;

    const water = makeNoiseLayer(this.whiteNoiseBuf, 'bandpass', 820, 0.65);
    this.tireWaterFilter = water.filter;
    this.tireWaterGain = water.gain;

    // Tar squeal oscillator + loose-surface scrub noise
    this.skidOsc = ctx.createOscillator();
    this.skidOsc.type = 'triangle';
    this.skidOsc.frequency.value = 1320;
    const skidBp = ctx.createBiquadFilter();
    skidBp.type = 'bandpass';
    skidBp.frequency.value = 1480;
    skidBp.Q.value = 6.0;
    this.skidGain = ctx.createGain();
    this.skidGain.gain.value = 0;
    this.skidOsc.connect(skidBp);
    skidBp.connect(this.skidGain);
    this.skidGain.connect(out);
    this.skidOsc.start();

    const skidNoise = makeNoiseLayer(this.whiteNoiseBuf, 'bandpass', 1900, 1.6);
    this.skidNoiseFilter = skidNoise.filter;
    this.skidNoiseGain = skidNoise.gain;
  }

  private buildEnvironmentLayers(ctx: AudioContext): void {
    const out = this.envCabinFilter!;

    // Wind through leaves (slowly shifting filtered pink noise)
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.pinkNoiseBuf;
    windSrc.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 380;
    this.windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.04;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(out);
    windSrc.start();

    // Insects (cicadas/crickets shimmer bed modulated gently in update)
    const insSrc = ctx.createBufferSource();
    insSrc.buffer = this.whiteNoiseBuf;
    insSrc.loop = true;
    this.insectFilter = ctx.createBiquadFilter();
    this.insectFilter.type = 'bandpass';
    this.insectFilter.frequency.value = 4800;
    this.insectFilter.Q.value = 4.5;
    this.insectGain = ctx.createGain();
    this.insectGain.gain.value = 0;
    insSrc.connect(this.insectFilter);
    this.insectFilter.connect(this.insectGain);
    this.insectGain.connect(out);
    insSrc.start();

    // Rain bed (silent when rainIntensity = 0; ready whenever weather uses rain)
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = this.pinkNoiseBuf;
    rainSrc.loop = true;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.value = 1800;
    rainFilter.Q.value = 0.45;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rainSrc.connect(rainFilter);
    rainFilter.connect(this.rainGain);
    this.rainGain.connect(out);
    rainSrc.start();

    // 3D positional stream & waterfall emitters along Munnar stream crossings
    const crossings = getStreamCrossings();
    for (const c of crossings) {
      const sPanner = this.createPanner(ctx, c.x, c.waterY, c.z, 7, 85);
      const sGain = ctx.createGain();
      sGain.gain.value = 0;
      const sSrc = ctx.createBufferSource();
      sSrc.buffer = this.whiteNoiseBuf;
      sSrc.loop = true;
      const sFilter = ctx.createBiquadFilter();
      sFilter.type = 'bandpass';
      sFilter.frequency.value = 980;
      sFilter.Q.value = 0.65;
      const sSynthGain = ctx.createGain();
      sSynthGain.gain.value = 0.14;
      sSrc.connect(sFilter);
      sFilter.connect(sSynthGain);
      sSynthGain.connect(sGain);
      sGain.connect(sPanner);
      sPanner.connect(out);
      sSrc.start();
      this.streamSources.push({ x: c.x, y: c.waterY, z: c.z, panner: sPanner, gain: sGain, synthGain: sSynthGain });

      // Offset hillside waterfall upstream of each ford
      const wfX = c.x + c.tx * 34;
      const wfZ = c.z + c.tz * 34;
      const wfY = c.waterY + 4.5;
      const wfPanner = this.createPanner(ctx, wfX, wfY, wfZ, 9, 120);
      const wfGain = ctx.createGain();
      wfGain.gain.value = 0;
      const wfSrc = ctx.createBufferSource();
      wfSrc.buffer = this.pinkNoiseBuf;
      wfSrc.loop = true;
      const wfFilter = ctx.createBiquadFilter();
      wfFilter.type = 'lowpass';
      wfFilter.frequency.value = 740;
      const wfSynthGain = ctx.createGain();
      wfSynthGain.gain.value = 0.28;
      wfSrc.connect(wfFilter);
      wfFilter.connect(wfSynthGain);
      wfSynthGain.connect(wfGain);
      wfGain.connect(wfPanner);
      wfPanner.connect(out);
      wfSrc.start();
      this.waterfallSources.push({ x: wfX, y: wfY, z: wfZ, panner: wfPanner, gain: wfGain, synthGain: wfSynthGain });
    }

    // Scenic distant Munnar village / estate anchors (temple bell & cattle)
    const upperNode = sampleRoadByS(58);
    const valleyNode = sampleRoadByS(420);
    this.villageAnchors = [
      { x: upperNode.x + upperNode.tz * 42, y: upperNode.y + 4, z: upperNode.z - upperNode.tx * 42, hasTemple: true },
      { x: valleyNode.x - valleyNode.tz * 46, y: valleyNode.y + 2, z: valleyNode.z + valleyNode.tx * 46, hasTemple: false },
    ];
  }

  private createPanner(ctx: AudioContext, x: number, y: number, z: number, refDist: number, maxDist: number): PannerNode {
    const p = ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = refDist;
    p.maxDistance = maxDist;
    p.rolloffFactor = 1.25;
    if (typeof p.positionX !== 'undefined') {
      p.positionX.value = x;
      p.positionY.value = y;
      p.positionZ.value = z;
    } else {
      p.setPosition(x, y, z);
    }
    return p;
  }

  /**
   * Loads optional audio files listed in /public/sounds/manifest.json ("files" map).
   * Zero 404 console errors when files are absent; synthesized layers stay active automatically.
   */
  private async loadExternalSoundsIfPresent(): Promise<void> {
    if (this.manifestRequested || !this.ctx || !this.masterGain) return;
    this.manifestRequested = true;
    try {
      const resp = await fetch('/sounds/manifest.json', { cache: 'no-store' });
      if (!resp.ok) return;
      const manifest = (await resp.json()) as SoundManifest;
      const files = manifest?.files ?? {};
      const entries = Object.entries(files) as Array<[SoundKey, string]>;
      if (entries.length === 0) return;

      await Promise.all(
        entries.map(async ([key, url]) => {
          if (!url || !this.ctx || this.disposed) return;
          try {
            const res = await fetch(url);
            if (!res.ok) return;
            const arr = await res.arrayBuffer();
            if (!this.ctx || this.disposed) return;
            this.buffers[key] = await this.ctx.decodeAudioData(arr);
          } catch {
            // Keep synthesized fallback for this sound key
          }
        })
      );

      if (this.disposed || !this.ctx) return;

      const startLoop = (key: SoundKey, dest: AudioNode) => {
        const buf = this.buffers[key];
        if (!buf || !this.ctx || this.bufferLoops[key]) return;
        const gain = this.ctx.createGain();
        gain.gain.value = 0;
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.connect(gain);
        gain.connect(dest);
        src.start();
        this.bufferLoops[key] = { src, gain };
      };

      if (this.engineCabinFilter) {
        startLoop('engine_idle', this.engineCabinFilter);
        startLoop('engine_rev', this.engineCabinFilter);
        startLoop('turbo_whistle', this.engineCabinFilter);
      }
      if (this.exteriorSfxBus) {
        startLoop('tyre_tar', this.exteriorSfxBus);
        startLoop('tyre_mud', this.exteriorSfxBus);
        startLoop('tyre_gravel', this.exteriorSfxBus);
        startLoop('tyre_water', this.exteriorSfxBus);
        startLoop('tyre_skid', this.exteriorSfxBus);
      }
      if (this.envCabinFilter) {
        startLoop('env_wind_leaves', this.envCabinFilter);
        startLoop('env_insects', this.envCabinFilter);
        startLoop('env_rain', this.envCabinFilter);
      }
      if (this.buffers.env_stream) {
        for (const s of this.streamSources) {
          const src = this.ctx.createBufferSource();
          src.buffer = this.buffers.env_stream;
          src.loop = true;
          src.connect(s.gain);
          src.start();
          s.bufferSrc = src;
          if (s.synthGain) s.synthGain.gain.value = 0;
        }
      }
      if (this.buffers.env_waterfall) {
        for (const wf of this.waterfallSources) {
          const src = this.ctx.createBufferSource();
          src.buffer = this.buffers.env_waterfall;
          src.loop = true;
          src.connect(wf.gain);
          src.start();
          wf.bufferSrc = src;
          if (wf.synthGain) wf.synthGain.gain.value = 0;
        }
      }
    } catch {
      // Ignore network/parse errors; synthesized soundscape remains active
    }
  }

  public setMix(next: Partial<AudioMixSettings>): void {
    this.mix = { ...this.mix, ...next };
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
    this.masterGain?.gain.setTargetAtTime(this.mix.muted ? 0 : clamp01(this.mix.master), now, 0.04);
    this.engineGain?.gain.setTargetAtTime(clamp01(this.mix.engine), now, 0.04);
    this.effectsGain?.gain.setTargetAtTime(clamp01(this.mix.effects), now, 0.04);
    this.envGain?.gain.setTargetAtTime(clamp01(this.mix.environment), now, 0.04);
  }

  public setVolume(volume: number, muted: boolean): void {
    this.setMix({ master: volume, muted });
  }

  private playBufferOneShot(key: SoundKey, dest: AudioNode, gainVal: number, rate = 1.0): boolean {
    const buf = this.buffers[key];
    if (!buf || !this.ctx || this.mix.muted) return false;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = gainVal;
    src.connect(g);
    g.connect(dest);
    src.onended = () => {
      src.disconnect();
      g.disconnect();
    };
    src.start();
    return true;
  }

  public playIgnitionClick(): void {
    if (!this.initialized || !this.ctx || !this.interiorSfxBus || this.mix.muted) return;
    if (this.playBufferOneShot('ignition_click', this.interiorSfxBus, 0.48)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1250, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.032);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.18, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(g);
    g.connect(this.interiorSfxBus);
    osc.onended = () => { osc.disconnect(); g.disconnect(); };
    osc.start(now);
    osc.stop(now + 0.045);
  }

  public playStart(): void {
    if (!this.initialized || !this.ctx || !this.engineCabinFilter || this.mix.muted) return;
    if (this.playBufferOneShot('engine_start', this.engineCabinFilter, 0.48)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(160, now);
    filter.frequency.exponentialRampToValueAtTime(560, now + 0.16);
    filter.frequency.exponentialRampToValueAtTime(190, now + 0.65);
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(22, now);
    osc.frequency.exponentialRampToValueAtTime(60, now + 0.18);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.65);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.28, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.7);
    osc.connect(filter);
    filter.connect(g);
    g.connect(this.engineCabinFilter);
    osc.onended = () => { osc.disconnect(); filter.disconnect(); g.disconnect(); };
    osc.start(now);
    osc.stop(now + 0.72);
  }

  public playShutdown(): void {
    if (!this.initialized || !this.ctx || !this.engineCabinFilter || this.mix.muted) return;
    if (this.playBufferOneShot('engine_shutdown', this.engineCabinFilter, 0.46)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(240, now);
    filter.frequency.exponentialRampToValueAtTime(62, now + 0.56);
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(30, now);
    osc.frequency.exponentialRampToValueAtTime(10, now + 0.56);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
    osc.connect(filter);
    filter.connect(g);
    g.connect(this.engineCabinFilter);
    osc.onended = () => { osc.disconnect(); filter.disconnect(); g.disconnect(); };
    osc.start(now);
    osc.stop(now + 0.64);
  }

  public playGearShift(): void {
    if (!this.initialized || !this.ctx || !this.interiorSfxBus || this.mix.muted) return;
    if (this.playBufferOneShot('gear_shift', this.interiorSfxBus, 0.44)) return;
    this.playClick(320);
    if (this.shiftClickTimer) clearTimeout(this.shiftClickTimer);
    this.shiftClickTimer = window.setTimeout(() => {
      this.shiftClickTimer = 0;
      if (!this.disposed) this.playClick(540);
    }, 68);
  }

  public playHandbrake(engaged: boolean): void {
    if (!this.initialized || !this.ctx || !this.interiorSfxBus || this.mix.muted) return;
    const key: SoundKey = engaged ? 'handbrake_pull' : 'handbrake_release';
    if (this.playBufferOneShot(key, this.interiorSfxBus, 0.45)) return;
    const now = this.ctx.currentTime;
    if (engaged) {
      // Crisp 6-tooth mechanical steel ratchet clicks as lever pulls up
      for (let i = 0; i < 6; i++) {
        const t = now + i * 0.044;
        const osc = this.ctx.createOscillator();
        const f = this.ctx.createBiquadFilter();
        const g = this.ctx.createGain();
        osc.type = 'triangle';
        const base = 980 + i * 75;
        osc.frequency.setValueAtTime(base, t);
        osc.frequency.exponentialRampToValueAtTime(base * 0.34, t + 0.018);
        f.type = 'bandpass';
        f.frequency.setValueAtTime(1750 + i * 110, t);
        f.Q.value = 3.2;
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.085, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.024);
        osc.connect(f); f.connect(g); g.connect(this.interiorSfxBus);
        osc.onended = () => { osc.disconnect(); f.disconnect(); g.disconnect(); };
        osc.start(t);
        osc.stop(t + 0.028);
      }
      // Subtle low lock thud on final tooth
      const thud = this.ctx.createOscillator();
      const tg = this.ctx.createGain();
      const lt = now + 6 * 0.044;
      thud.type = 'sine';
      thud.frequency.setValueAtTime(185, lt);
      thud.frequency.exponentialRampToValueAtTime(68, lt + 0.065);
      tg.gain.setValueAtTime(0.001, lt);
      tg.gain.linearRampToValueAtTime(0.11, lt + 0.005);
      tg.gain.exponentialRampToValueAtTime(0.001, lt + 0.08);
      thud.connect(tg); tg.connect(this.interiorSfxBus);
      thud.onended = () => { thud.disconnect(); tg.disconnect(); };
      thud.start(lt);
      thud.stop(lt + 0.09);
    } else {
      // Button detent click + release drop clunk
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(640, now);
      osc.frequency.exponentialRampToValueAtTime(210, now + 0.045);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.12, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
      osc.connect(g); g.connect(this.interiorSfxBus);
      osc.onended = () => { osc.disconnect(); g.disconnect(); };
      osc.start(now);
      osc.stop(now + 0.065);
    }
  }

  public playDoor(opening: boolean): void {
    if (!this.initialized || !this.ctx || !this.interiorSfxBus || this.mix.muted) return;
    const key: SoundKey = opening ? 'door_open' : 'door_close';
    if (this.playBufferOneShot(key, this.interiorSfxBus, 0.5)) return;
    const now = this.ctx.currentTime;
    if (opening) {
      // Latch unclick + soft metallic swing
      this.playClick(920);
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(195, now + 0.05);
      osc.frequency.linearRampToValueAtTime(245, now + 0.28);
      const f = this.ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 540;
      f.Q.value = 3.5;
      g.gain.setValueAtTime(0.001, now + 0.05);
      g.gain.linearRampToValueAtTime(0.04, now + 0.12);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      osc.connect(f); f.connect(g); g.connect(this.interiorSfxBus);
      osc.onended = () => { osc.disconnect(); f.disconnect(); g.disconnect(); };
      osc.start(now + 0.05);
      osc.stop(now + 0.36);
    } else {
      // Solid heavy SUV door thump
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(145, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.14);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.32, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(g); g.connect(this.interiorSfxBus);
      osc.onended = () => { osc.disconnect(); g.disconnect(); };
      osc.start(now);
      osc.stop(now + 0.2);
    }
  }

  public playIndicatorTick(high: boolean): void {
    if (!this.initialized || !this.ctx || !this.interiorSfxBus || this.mix.muted) return;
    if (this.playBufferOneShot('indicator_tick', this.interiorSfxBus, 0.28, high ? 1.08 : 0.92)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(high ? 1480 : 1120, now);
    osc.frequency.exponentialRampToValueAtTime(high ? 920 : 680, now + 0.018);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.075, now + 0.002);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
    osc.connect(g); g.connect(this.interiorSfxBus);
    osc.onended = () => { osc.disconnect(); g.disconnect(); };
    osc.start(now);
    osc.stop(now + 0.03);
  }

  public playReverseBeep(urgency = 0.5): void {
    if (!this.initialized || !this.ctx || !this.interiorSfxBus || this.mix.muted) return;
    const u = Math.max(0, Math.min(1, urgency));
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1020 + u * 620, now);
    const dur = 0.095 - u * 0.035;
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.08 + u * 0.055, now + 0.008);
    g.gain.setValueAtTime(0.08 + u * 0.055, now + Math.max(0.015, dur - 0.018));
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(this.interiorSfxBus);
    osc.onended = () => { osc.disconnect(); g.disconnect(); };
    osc.start(now);
    osc.stop(now + dur + 0.01);
  }

  public playWiperSweep(dry = false): void {
    if (!this.initialized || !this.ctx || !this.interiorSfxBus || !this.whiteNoiseBuf || this.mix.muted) return;
    if (!dry && this.playBufferOneShot('wiper_sweep', this.interiorSfxBus, 0.25)) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(dry ? 980 : 520, now);
    f.frequency.linearRampToValueAtTime(dry ? 1480 : 780, now + 0.14);
    f.Q.value = dry ? 5.8 : 3.2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(dry ? 0.042 : 0.035, now + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    src.connect(f); f.connect(g); g.connect(this.interiorSfxBus);
    src.onended = () => { src.disconnect(); f.disconnect(); g.disconnect(); };
    src.start(now);
    src.stop(now + 0.24);
  }

  public playWasherSpray(): void {
    if (!this.initialized || !this.ctx || !this.interiorSfxBus || !this.whiteNoiseBuf || this.mix.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1600, now);
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(3400, now);
    bp.Q.value = 1.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.075, now + 0.05);
    g.gain.setValueAtTime(0.068, now + 0.65);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
    src.connect(hp); hp.connect(bp); bp.connect(g); g.connect(this.interiorSfxBus);
    src.onended = () => { src.disconnect(); hp.disconnect(); bp.disconnect(); g.disconnect(); };
    src.start(now);
    src.stop(now + 0.98);
  }

  public playSuspensionThud(intensity = 0.6): void {
    if (!this.initialized || !this.ctx || !this.exteriorSfxBus || this.mix.muted) return;
    const amp = Math.max(0.15, Math.min(1, intensity));
    if (this.playBufferOneShot('suspension_thud', this.exteriorSfxBus, amp * 0.48)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(98 + amp * 28, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.16);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.22 * amp, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(g); g.connect(this.exteriorSfxBus);
    osc.onended = () => { osc.disconnect(); g.disconnect(); };
    osc.start(now);
    osc.stop(now + 0.21);
  }

  public playGravelCrunch(intensity = 0.5): void {
    if (!this.initialized || !this.ctx || !this.exteriorSfxBus || !this.whiteNoiseBuf || this.mix.muted) return;
    const amp = Math.max(0.08, Math.min(1, intensity));
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(1600 + Math.random() * 1400, now);
    f.Q.value = 1.9;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.048 * amp, now + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.055 + Math.random() * 0.035);
    src.connect(f);
    f.connect(g);
    g.connect(this.exteriorSfxBus);
    src.onended = () => {
      src.disconnect();
      f.disconnect();
      g.disconnect();
    };
    src.start(now, Math.random() * 0.4, 0.095);
  }

  public playBodyHit(intensity = 0.7): void {
    if (!this.initialized || !this.ctx || !this.exteriorSfxBus || !this.whiteNoiseBuf || this.mix.muted) return;
    const amp = Math.max(0.2, Math.min(1, intensity));
    if (this.playBufferOneShot('body_hit', this.exteriorSfxBus, amp * 0.55)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.22);
    og.gain.setValueAtTime(0.28 * amp, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    osc.connect(og); og.connect(this.exteriorSfxBus);
    osc.onended = () => { osc.disconnect(); og.disconnect(); };
    osc.start(now); osc.stop(now + 0.26);

    const nsrc = this.ctx.createBufferSource();
    nsrc.buffer = this.whiteNoiseBuf;
    const nf = this.ctx.createBiquadFilter();
    nf.type = 'bandpass';
    nf.frequency.value = 620;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.18 * amp, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    nsrc.connect(nf); nf.connect(ng); ng.connect(this.exteriorSfxBus);
    nsrc.onended = () => { nsrc.disconnect(); nf.disconnect(); ng.disconnect(); };
    nsrc.start(now); nsrc.stop(now + 0.16);
  }

  public setHornHeld(held: boolean): void {
    if (!this.initialized || !this.ctx || !this.hornGain || !this.exteriorSfxBus) return;
    if (held === this.hornHeld) return;
    this.hornHeld = held;
    const now = this.ctx.currentTime;
    if (this.buffers.horn) {
      if (held) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.buffers.horn;
        src.loop = true;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(0.45, now + 0.025);
        src.connect(g);
        g.connect(this.exteriorSfxBus);
        src.start(now);
        this.hornBufferSrc = src;
      } else if (this.hornBufferSrc) {
        try { this.hornBufferSrc.stop(now + 0.03); } catch { /* already stopped */ }
        this.hornBufferSrc.disconnect();
        this.hornBufferSrc = null;
      }
      return;
    }
    this.hornGain.gain.setTargetAtTime(held && !this.mix.muted ? 0.11 : 0, now, 0.02);
  }

  public playHorn(): void {
    this.setHornHeld(true);
    window.setTimeout(() => {
      if (!this.disposed) this.setHornHeld(false);
    }, 300);
  }

  public playClick(pitch = 640): void {
    if (!this.initialized || !this.ctx || !this.interiorSfxBus || this.mix.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 0.55, now + 0.055);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(g);
    g.connect(this.interiorSfxBus);
    osc.onended = () => { osc.disconnect(); g.disconnect(); };
    osc.start(now);
    osc.stop(now + 0.065);
  }

  private playBlowOffFlutter(): void {
    if (!this.ctx || !this.engineCabinFilter || !this.whiteNoiseBuf || this.mix.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(2400, now);
    f.frequency.exponentialRampToValueAtTime(1100, now + 0.24);
    f.Q.value = 3.5;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.04, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    src.connect(f); f.connect(g); g.connect(this.engineCabinFilter);
    src.onended = () => { src.disconnect(); f.disconnect(); g.disconnect(); };
    src.start(now); src.stop(now + 0.28);
  }

  private updateCrankState(active: boolean): void {
    if (!this.ctx || !this.engineCabinFilter || !this.crankGain) return;
    const now = this.ctx.currentTime;
    if (active === this.lastCranking) return;
    this.lastCranking = active;
    if (this.buffers.starter_crank) {
      if (active) {
        this.bufferCrankGain = this.ctx.createGain();
        this.bufferCrankGain.gain.value = 0.36;
        this.bufferCrankSrc = this.ctx.createBufferSource();
        this.bufferCrankSrc.buffer = this.buffers.starter_crank;
        this.bufferCrankSrc.loop = true;
        this.bufferCrankSrc.connect(this.bufferCrankGain);
        this.bufferCrankGain.connect(this.engineCabinFilter);
        this.bufferCrankSrc.start();
      } else if (this.bufferCrankSrc) {
        try { this.bufferCrankSrc.stop(); } catch { /* already stopped */ }
        this.bufferCrankSrc.disconnect();
        this.bufferCrankGain?.disconnect();
        this.bufferCrankSrc = null;
        this.bufferCrankGain = null;
      }
      this.crankGain.gain.setTargetAtTime(0, now, 0.03);
      return;
    }
    this.crankGain.gain.setTargetAtTime(active ? 0.14 : 0, now, 0.035);
  }

  public playThunder(power = 0.85): void {
    if (!this.ctx || !this.envCabinFilter || this.mix.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkNoiseBuf;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(190 + power * 180, now);
    lp.frequency.exponentialRampToValueAtTime(52, now + 3.4);
    const g = this.ctx.createGain();
    const peak = Math.min(0.45, 0.24 + power * 0.2);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.08);
    g.gain.exponentialRampToValueAtTime(peak * 0.45, now + 0.75);
    g.gain.linearRampToValueAtTime(peak * 0.62, now + 1.15);
    g.gain.exponentialRampToValueAtTime(0.001, now + 4.2);
    src.connect(lp);
    lp.connect(g);
    g.connect(this.envCabinFilter);
    src.onended = () => {
      src.disconnect();
      lp.disconnect();
      g.disconnect();
    };
    src.start(now);
    src.stop(now + 4.3);
  }

  public playTeaPour(): void {
    if (!this.ctx || !this.interiorSfxBus || this.mix.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkNoiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1150, now);
    bp.frequency.exponentialRampToValueAtTime(2450, now + 0.72);
    bp.Q.value = 3.2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.1);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.interiorSfxBus);
    src.onended = () => {
      src.disconnect();
      bp.disconnect();
      g.disconnect();
    };
    src.start(now);
    src.stop(now + 0.9);
  }

  public playCoinChime(): void {
    if (!this.ctx || !this.interiorSfxBus || this.mix.muted) return;
    const now = this.ctx.currentTime;
    [987.77, 1318.51].forEach((freq, idx) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'triangle';
      const t = now + idx * 0.08;
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.085, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
      osc.connect(g);
      g.connect(this.interiorSfxBus!);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.38);
    });
  }

  public playWinchTick(): void {
    if (!this.ctx || !this.exteriorSfxBus || this.mix.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(92, now + 0.06);
    g.gain.setValueAtTime(0.055, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(g);
    g.connect(this.exteriorSfxBus);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.08);
  }

  public playCameraShutter(): void {
    if (!this.ctx || !this.interiorSfxBus || this.mix.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkNoiseBuf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1800;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.interiorSfxBus);
    src.onended = () => {
      src.disconnect();
      hp.disconnect();
      g.disconnect();
    };
    src.start(now);
    src.stop(now + 0.085);
  }

  private scheduleTeaShopRadio(
    dt: number,
    cx: number,
    cz: number,
    radioPos?: { x: number; y: number; z: number }
  ): void {
    if (!radioPos || !this.ctx || !this.envCabinFilter || this.mix.muted) return;
    const d = Math.hypot(radioPos.x - cx, radioPos.z - cz);
    if (d > 42) return;
    this.radioNoteTimer -= dt;
    if (this.radioNoteTimer > 0) return;

    // Gentle original Mohanam-style pentatonic melody (D4 E4 F#4 A4 B4 D5) for a warm Kerala tea-shop radio feel
    const melody = [
      293.66, 329.63, 369.99, 440.0, 369.99, 329.63, 293.66, 0,
      369.99, 440.0, 493.88, 587.33, 493.88, 440.0, 369.99, 0,
      440.0, 493.88, 440.0, 369.99, 329.63, 369.99, 293.66, 0,
    ];
    const freq = melody[this.radioNoteIdx % melody.length];
    const isPhraseEnd = this.radioNoteIdx % 8 === 7;
    this.radioNoteIdx = (this.radioNoteIdx + 1) % melody.length;
    this.radioNoteTimer = isPhraseEnd ? 0.65 : 0.42 + Math.random() * 0.06;
    if (freq <= 0) return;

    const now = this.ctx.currentTime;
    const panner = this.createPanner(this.ctx, radioPos.x, radioPos.y, radioPos.z, 3.2, 42);
    // Warm vintage transistor radio bandpass coloration
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1150;
    bp.Q.value = 0.85;
    panner.connect(bp);
    bp.connect(this.envCabinFilter);

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.055, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    osc.connect(g);
    g.connect(panner);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
      panner.disconnect();
      bp.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.52);
  }

  private scheduleBirds(
    dt: number,
    biome: BiomeType,
    x: number,
    y: number,
    z: number,
    dawnFactor = 0,
    nightFactor = 0,
    rainIntensity = 0
  ): void {
    if (!this.ctx || !this.envCabinFilter || this.mix.muted) return;
    if (nightFactor > 0.72 || rainIntensity > 0.6) return; // quiet at deep night or heavy monsoon
    this.birdTimer -= dt;
    if (this.birdTimer > 0) return;
    const baseDensity = biome === 'shola' ? 0.85 : biome === 'banana' ? 0.72 : biome === 'tea' ? 0.65 : 0.25;
    const timeBoost = 0.7 + dawnFactor * 1.45 - nightFactor * 0.6;
    const density = Math.max(0.15, baseDensity * timeBoost * (1 - rainIntensity * 0.7));
    this.birdTimer = (1.6 + Math.random() * 4.2) / density;
    if (Math.random() > Math.min(1, density)) return;

    const ang = Math.random() * Math.PI * 2;
    const dist = 12 + Math.random() * 28;
    const panner = this.createPanner(this.ctx, x + Math.cos(ang) * dist, y + 4 + Math.random() * 8, z + Math.sin(ang) * dist, 6, 65);
    panner.connect(this.envCabinFilter);

    if (this.playBufferOneShot('env_birds', panner, 0.26, 0.9 + Math.random() * 0.22)) {
      window.setTimeout(() => panner.disconnect(), 4500);
      return;
    }
    const now = this.ctx.currentTime;
    const notes = 2 + Math.floor(Math.random() * 3);
    const baseF = 2400 + Math.random() * 1900;
    for (let i = 0; i < notes; i++) {
      const t = now + i * (0.09 + Math.random() * 0.06);
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      const f0 = baseF * (0.9 + Math.random() * 0.28);
      osc.frequency.setValueAtTime(f0, t);
      osc.frequency.exponentialRampToValueAtTime(f0 * (Math.random() > 0.4 ? 1.28 : 0.78), t + 0.075);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.042, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.085);
      osc.connect(g); g.connect(panner);
      osc.onended = () => {
        osc.disconnect(); g.disconnect();
        if (i === notes - 1) panner.disconnect();
      };
      osc.start(t); osc.stop(t + 0.095);
    }
  }

  private scheduleFrogs(dt: number, cx: number, cz: number, nightFactor = 0, rainIntensity = 0): void {
    if (!this.ctx || !this.envCabinFilter || this.mix.muted) return;
    this.frogTimer -= dt;
    if (this.frogTimer > 0) return;
    const frogBoost = 1 + nightFactor * 1.15 + rainIntensity * 1.05;
    this.frogTimer = (2.6 + Math.random() * 4.4) / frogBoost;

    let closest = this.streamSources[0];
    let bestD = Infinity;
    for (const s of this.streamSources) {
      const d = Math.hypot(s.x - cx, s.z - cz);
      if (d < bestD) { bestD = d; closest = s; }
    }
    if (!closest || bestD > 55) return;

    const panner = this.createPanner(
      this.ctx,
      closest.x + (Math.random() - 0.5) * 14,
      closest.y + 0.4,
      closest.z + (Math.random() - 0.5) * 14,
      5,
      60
    );
    panner.connect(this.envCabinFilter);
    if (this.playBufferOneShot('env_frogs', panner, 0.25, 0.92 + Math.random() * 0.16)) {
      window.setTimeout(() => panner.disconnect(), 3000);
      return;
    }
    const now = this.ctx.currentTime;
    const croaks = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < croaks; i++) {
      const t = now + i * 0.24;
      const osc = this.ctx.createOscillator();
      const f = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(145 + Math.random() * 40, t);
      osc.frequency.linearRampToValueAtTime(108, t + 0.15);
      f.type = 'bandpass';
      f.frequency.value = 390;
      f.Q.value = 3.4;
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.055, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      osc.connect(f); f.connect(g); g.connect(panner);
      osc.onended = () => {
        osc.disconnect(); f.disconnect(); g.disconnect();
        if (i === croaks - 1) panner.disconnect();
      };
      osc.start(t); osc.stop(t + 0.19);
    }
  }

  private scheduleVillageSounds(dt: number, cx: number, cz: number): void {
    if (!this.ctx || !this.envCabinFilter || this.mix.muted) return;
    // Distant temple bell
    this.templeTimer -= dt;
    if (this.templeTimer <= 0) {
      this.templeTimer = 14 + Math.random() * 18;
      const anchor = this.villageAnchors.find((a) => a.hasTemple);
      if (anchor && Math.hypot(anchor.x - cx, anchor.z - cz) < 220) {
        const panner = this.createPanner(this.ctx, anchor.x, anchor.y, anchor.z, 18, 240);
        panner.connect(this.envCabinFilter);
        if (this.playBufferOneShot('env_temple_bell', panner, 0.35)) {
          window.setTimeout(() => panner.disconnect(), 6000);
        } else {
          const now = this.ctx.currentTime;
          const partials = [
            { f: 412, a: 0.085, d: 3.4 },
            { f: 824, a: 0.04, d: 2.3 },
            { f: 1126, a: 0.025, d: 1.7 },
          ];
          partials.forEach((p, idx) => {
            const osc = this.ctx!.createOscillator();
            const g = this.ctx!.createGain();
            osc.type = 'sine';
            osc.frequency.value = p.f;
            g.gain.setValueAtTime(0.001, now);
            g.gain.linearRampToValueAtTime(p.a, now + 0.015);
            g.gain.exponentialRampToValueAtTime(0.001, now + p.d);
            osc.connect(g); g.connect(panner);
            osc.onended = () => {
              osc.disconnect(); g.disconnect();
              if (idx === 0) panner.disconnect();
            };
            osc.start(now); osc.stop(now + p.d + 0.05);
          });
        }
      }
    }

    // Distant cattle low / brass neck-bell
    this.cattleTimer -= dt;
    if (this.cattleTimer <= 0) {
      this.cattleTimer = 11 + Math.random() * 19;
      let nearest = this.villageAnchors[0];
      let bestD = Infinity;
      for (const a of this.villageAnchors) {
        const d = Math.hypot(a.x - cx, a.z - cz);
        if (d < bestD) { bestD = d; nearest = a; }
      }
      if (nearest && bestD < 150) {
        const panner = this.createPanner(this.ctx, nearest.x, nearest.y, nearest.z, 12, 165);
        panner.connect(this.envCabinFilter);
        if (this.playBufferOneShot('env_cattle', panner, 0.28)) {
          window.setTimeout(() => panner.disconnect(), 4000);
        } else {
          const now = this.ctx.currentTime;
          if (Math.random() > 0.45) {
            // Soft distant cowbell clink
            const osc = this.ctx.createOscillator();
            const g = this.ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.value = 640 + Math.random() * 110;
            g.gain.setValueAtTime(0.001, now);
            g.gain.linearRampToValueAtTime(0.032, now + 0.01);
            g.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
            osc.connect(g); g.connect(panner);
            osc.onended = () => { osc.disconnect(); g.disconnect(); panner.disconnect(); };
            osc.start(now); osc.stop(now + 0.58);
          } else {
            // Gentle distant moo formant
            const osc = this.ctx.createOscillator();
            const f = this.ctx.createBiquadFilter();
            const g = this.ctx.createGain();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(118, now);
            osc.frequency.linearRampToValueAtTime(132, now + 0.45);
            osc.frequency.linearRampToValueAtTime(102, now + 1.25);
            f.type = 'bandpass';
            f.frequency.value = 340;
            f.Q.value = 2.6;
            g.gain.setValueAtTime(0.001, now);
            g.gain.linearRampToValueAtTime(0.048, now + 0.22);
            g.gain.exponentialRampToValueAtTime(0.001, now + 1.32);
            osc.connect(f); f.connect(g); g.connect(panner);
            osc.onended = () => { osc.disconnect(); f.disconnect(); g.disconnect(); panner.disconnect(); };
            osc.start(now); osc.stop(now + 1.35);
          }
        }
      }
    }
  }

  public update(params: AudioUpdateParams): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dt = Math.max(0.001, Math.min(0.1, params.dt));
    this.envPhase += dt;

    // Update 3D AudioListener pose
    const listener = this.ctx.listener;
    if (typeof listener.positionX !== 'undefined') {
      listener.positionX.setTargetAtTime(params.cameraX, now, 0.03);
      listener.positionY.setTargetAtTime(params.cameraY, now, 0.03);
      listener.positionZ.setTargetAtTime(params.cameraZ, now, 0.03);
      listener.forwardX.setTargetAtTime(params.cameraFwdX, now, 0.03);
      listener.forwardY.setTargetAtTime(params.cameraFwdY, now, 0.03);
      listener.forwardZ.setTargetAtTime(params.cameraFwdZ, now, 0.03);
      listener.upX.setTargetAtTime(params.cameraUpX, now, 0.03);
      listener.upY.setTargetAtTime(params.cameraUpY, now, 0.03);
      listener.upZ.setTargetAtTime(params.cameraUpZ, now, 0.03);
    } else {
      listener.setPosition(params.cameraX, params.cameraY, params.cameraZ);
      listener.setOrientation(
        params.cameraFwdX, params.cameraFwdY, params.cameraFwdZ,
        params.cameraUpX, params.cameraUpY, params.cameraUpZ
      );
    }

    // Cabin muffling: interior view with doors closed muffles outside sound; opening doors lets them in!
    const doorOpenNorm = Math.max(0, Math.min(1, params.doorAngle / 0.85));
    const inClosedCabin = params.cameraMode === 'cockpit' ? 1 - doorOpenNorm * 0.85 : 0;
    const envCutoff = 16000 - inClosedCabin * (16000 - 460);
    const extCutoff = 16000 - inClosedCabin * (16000 - 540);
    const engCutoff = 16000 - inClosedCabin * (16000 - 660);
    this.envCabinFilter?.frequency.setTargetAtTime(envCutoff, now, 0.08);
    this.envCabinGain?.gain.setTargetAtTime(1.0 - inClosedCabin * 0.64, now, 0.08);
    this.exteriorCabinFilter?.frequency.setTargetAtTime(extCutoff, now, 0.08);
    this.exteriorCabinGain?.gain.setTargetAtTime(1.0 - inClosedCabin * 0.56, now, 0.08);
    this.engineCabinFilter?.frequency.setTargetAtTime(engCutoff, now, 0.08);

    // Environment soundscape always alive softly on menu, showroom & play
    const gust = 0.5 + 0.35 * Math.sin(this.envPhase * 0.37) + 0.15 * Math.cos(this.envPhase * 0.83);
    const windSpeedBoost = params.playing ? Math.min(0.08, params.speedKmh / 650) : 0;
    const biomeWind = params.biome === 'ridge' ? 1.55 : params.biome === 'shola' ? 0.95 : 1.0;
    this.windFilter?.frequency.setTargetAtTime(280 + gust * 420 + (params.playing ? params.speedKmh * 6 : 0), now, 0.25);
    const windLevel = (0.042 + gust * 0.032) * biomeWind + windSpeedBoost;
    const bufWind = this.bufferLoops.env_wind_leaves;
    if (bufWind) {
      bufWind.gain.gain.setTargetAtTime(windLevel * 3.0, now, 0.25);
      this.windGain?.gain.setTargetAtTime(0, now, 0.2);
    } else {
      this.windGain?.gain.setTargetAtTime(windLevel, now, 0.25);
    }

    const nightFactor = params.nightFactor ?? 0;
    const dawnFactor = params.dawnFactor ?? 0;
    const wfBoost = params.waterfallBoost ?? 0;
    const rain = Math.max(0, Math.min(1, params.rainIntensity));

    const insectBiome = params.biome === 'banana' ? 1.0 : params.biome === 'shola' ? 0.88 : params.biome === 'tea' ? 0.55 : 0.08;
    const insectNightBoost = 0.65 + nightFactor * 1.45;
    const insectPulse = 0.72 + 0.28 * Math.sin(this.envPhase * 0.62);
    const insectLevel = 0.016 * insectBiome * insectPulse * insectNightBoost * (1 - rain * 0.45);
    this.insectFilter?.frequency.setTargetAtTime(4200 + Math.sin(this.envPhase * 0.23) * 650, now, 0.2);
    const bufIns = this.bufferLoops.env_insects;
    if (bufIns) {
      bufIns.gain.gain.setTargetAtTime(insectLevel * 4.0, now, 0.2);
      this.insectGain?.gain.setTargetAtTime(0, now, 0.2);
    } else {
      this.insectGain?.gain.setTargetAtTime(insectLevel, now, 0.25);
    }

    const bufRain = this.bufferLoops.env_rain;
    if (bufRain) {
      bufRain.gain.gain.setTargetAtTime(rain * 0.48, now, 0.25);
      this.rainGain?.gain.setTargetAtTime(0, now, 0.2);
    } else {
      this.rainGain?.gain.setTargetAtTime(rain * 0.22, now, 0.25);
    }

    // Proximity gains for 3D streams & rain-boosted waterfalls
    for (const s of this.streamSources) {
      const d = Math.hypot(s.x - params.cameraX, s.z - params.cameraZ);
      const prox = Math.max(0, 1 - Math.max(0, d - 10) / 68);
      s.gain.gain.setTargetAtTime(prox * prox * (0.9 + wfBoost * 0.45), now, 0.12);
    }
    for (const wf of this.waterfallSources) {
      const d = Math.hypot(wf.x - params.cameraX, wf.z - params.cameraZ);
      const prox = Math.max(0, 1 - Math.max(0, d - 14) / 108);
      wf.gain.gain.setTargetAtTime(prox * prox * (1.0 + wfBoost * 0.65), now, 0.14);
    }

    // Non-looping organic wildlife, village & summit tea-shop radio cues
    this.scheduleBirds(dt, params.biome, params.cameraX, params.cameraY, params.cameraZ, dawnFactor, nightFactor, rain);
    this.scheduleFrogs(dt, params.cameraX, params.cameraZ, nightFactor, rain);
    this.scheduleVillageSounds(dt, params.cameraX, params.cameraZ);
    this.scheduleTeaShopRadio(dt, params.cameraX, params.cameraZ, params.radioWorldPos);

    // Silence vehicle-specific layers outside Play
    if (!params.playing) {
      this.updateCrankState(false);
      this.setHornHeld(false);
      this.fadeVehicleLayersZero(now);
      return;
    }

    // Handbrake edge trigger
    if (params.handbrake !== this.lastHandbrake) {
      this.lastHandbrake = params.handbrake;
      this.playHandbrake(params.handbrake);
    }

    // Wiper sweep sync (distinct dry rubber scrape vs smooth wet whoosh!)
    if (params.wipersOn || params.washerActive) {
      const dir = Math.cos(params.wiperPhase) >= 0 ? 1 : -1;
      if (this.lastWiperDir !== 0 && dir !== this.lastWiperDir) {
        const dry = !params.washerActive && params.rainIntensity < 0.08;
        this.playWiperSweep(dry);
      }
      this.lastWiperDir = dir;
    } else {
      this.lastWiperDir = 0;
    }

    // Turn indicator relay tick-tock
    if (params.indicatorDir !== 0 && params.ignitionPhase !== 'off') {
      this.indicatorTimer -= dt;
      if (this.indicatorTimer <= 0) {
        this.indicatorTimer = 0.42;
        this.playIndicatorTick(this.indicatorHigh);
        this.indicatorHigh = !this.indicatorHigh;
      }
    } else {
      this.indicatorTimer = 0;
      this.indicatorHigh = true;
    }

    // Starter crank
    this.updateCrankState(params.ignitionPhase === 'cranking');

    const running = params.ignitionPhase === 'running';
    if (!running) {
      this.idleGain?.gain.setTargetAtTime(0, now, 0.08);
      this.revGain?.gain.setTargetAtTime(0, now, 0.08);
      this.clatterGain?.gain.setTargetAtTime(0, now, 0.08);
      this.turboGain?.gain.setTargetAtTime(0, now, 0.08);
      this.bufferLoops.engine_idle?.gain.gain.setTargetAtTime(0, now, 0.08);
      this.bufferLoops.engine_rev?.gain.gain.setTargetAtTime(0, now, 0.08);
      this.bufferLoops.turbo_whistle?.gain.gain.setTargetAtTime(0, now, 0.08);
    } else {
      const rpmNorm = Math.max(0, Math.min(1, (params.rpm - 720) / 4400));
      const gearPitchOffset = params.gear > 0 ? (params.gear - 1) * 0.025 : params.gear === -1 ? -0.04 : 0;
      const shiftCut = params.shiftActive ? 0.58 : 1.0;
      const load = Math.max(0, Math.min(1, params.engineLoad));
      const baseFreq = 25 + rpmNorm * 82 * (1 + gearPitchOffset);

      // Blow-off flutter on rapid throttle drop while boosting
      if (this.lastThrottle > 0.65 && params.throttle < 0.25 && rpmNorm > 0.45) {
        this.playBlowOffFlutter();
      }
      this.lastThrottle = params.throttle;

      const bufIdle = this.bufferLoops.engine_idle;
      if (bufIdle) {
        bufIdle.src.playbackRate.setTargetAtTime(0.85 + rpmNorm * 0.65, now, 0.05);
        bufIdle.gain.gain.setTargetAtTime((1 - rpmNorm * 0.72) * 0.36 * shiftCut, now, 0.06);
        this.idleGain?.gain.setTargetAtTime(0, now, 0.05);
      } else if (this.idleOscA && this.idleOscB && this.idleLfo && this.idleFilter && this.idleGain) {
        this.idleOscA.frequency.setTargetAtTime(baseFreq, now, 0.05);
        this.idleOscB.frequency.setTargetAtTime(baseFreq * (params.lowRange ? 2.5 : 2.0), now, 0.05);
        this.idleLfo.frequency.setTargetAtTime(Math.max(10, params.rpm / 60), now, 0.08);
        this.idleFilter.frequency.setTargetAtTime(140 + load * 120 + rpmNorm * 140, now, 0.06);
        this.idleGain.gain.setTargetAtTime((0.095 - rpmNorm * 0.04) * shiftCut, now, 0.06);
      }

      const bufRev = this.bufferLoops.engine_rev;
      if (bufRev) {
        bufRev.src.playbackRate.setTargetAtTime(0.75 + rpmNorm * 1.15 + gearPitchOffset, now, 0.05);
        bufRev.gain.gain.setTargetAtTime((0.08 + rpmNorm * 0.34 + load * 0.16) * shiftCut, now, 0.06);
        this.revGain?.gain.setTargetAtTime(0, now, 0.05);
      } else if (this.revOscA && this.revOscB && this.revFilter && this.revGain) {
        const revFreq = 46 + rpmNorm * 142 * (1 + gearPitchOffset);
        this.revOscA.frequency.setTargetAtTime(revFreq, now, 0.05);
        this.revOscB.frequency.setTargetAtTime(revFreq * (params.lowRange ? 1.5 : 2.0), now, 0.05);
        this.revFilter.frequency.setTargetAtTime(210 + rpmNorm * 580 + load * 260, now, 0.06);
        this.revGain.gain.setTargetAtTime((0.015 + rpmNorm * 0.085 + load * 0.055) * shiftCut, now, 0.06);
      }

      // Diesel combustion clatter
      this.clatterFilter?.frequency.setTargetAtTime(680 + rpmNorm * 950, now, 0.06);
      this.clatterGain?.gain.setTargetAtTime((0.016 + load * 0.028 + (1 - rpmNorm) * 0.012) * shiftCut, now, 0.06);

      // Turbocharger spool whistle under load/RPM
      const boost = Math.max(0, (rpmNorm - 0.18) * (0.45 + load * 0.75));
      const bufTurbo = this.bufferLoops.turbo_whistle;
      if (bufTurbo) {
        bufTurbo.src.playbackRate.setTargetAtTime(0.8 + rpmNorm * 0.9, now, 0.08);
        bufTurbo.gain.gain.setTargetAtTime(boost * 0.22 * shiftCut, now, 0.08);
        this.turboGain?.gain.setTargetAtTime(0, now, 0.06);
      } else if (this.turboOsc && this.turboFilter && this.turboGain) {
        this.turboOsc.frequency.setTargetAtTime(1450 + rpmNorm * 2200, now, 0.09);
        this.turboFilter.frequency.setTargetAtTime(1750 + rpmNorm * 2100, now, 0.09);
        this.turboGain.gain.setTargetAtTime(boost * 0.018 * shiftCut, now, 0.09);
      }
    }

    // Distinct smooth-crossfaded tyre contact layers (tar / mud / gravel(grass) / water)
    const speedFactor = Math.min(1, Math.abs(params.speedKmh) / 48);
    const tTar = params.surface === 'tar' ? speedFactor : 0;
    const tMud = params.surface === 'mud' ? speedFactor : 0;
    const tGravel = params.surface === 'grass' ? speedFactor : 0;
    const tWater = params.surface === 'stream' ? speedFactor : 0;

    const applyTire = (key: SoundKey, gainNode: GainNode | null, level: number, filter: BiquadFilterNode | null, freq: number) => {
      const buf = this.bufferLoops[key];
      if (buf) {
        buf.src.playbackRate.setTargetAtTime(0.7 + speedFactor * 0.65, now, 0.08);
        buf.gain.gain.setTargetAtTime(level * 2.2, now, 0.08);
        gainNode?.gain.setTargetAtTime(0, now, 0.08);
      } else {
        filter?.frequency.setTargetAtTime(freq, now, 0.08);
        gainNode?.gain.setTargetAtTime(level, now, 0.08);
      }
    };
    applyTire('tyre_tar', this.tireTarGain, tTar * 0.09, this.tireTarFilter, 480 + speedFactor * 420);
    applyTire('tyre_mud', this.tireMudGain, tMud * 0.16, this.tireMudFilter, 240 + speedFactor * 160);
    applyTire('tyre_gravel', this.tireGravelGain, tGravel * 0.11, this.tireGravelFilter, 1200 + speedFactor * 700);
    applyTire('tyre_water', this.tireWaterGain, tWater * 0.24, this.tireWaterFilter, 720 + speedFactor * 480);

    // Skid squeal (tar) vs loose scrub (mud/gravel)
    const slip = Math.max(0, Math.min(1, params.slipAmount)) * Math.min(1, Math.abs(params.speedKmh) / 14);
    const bufSkid = this.bufferLoops.tyre_skid;
    if (bufSkid) {
      bufSkid.gain.gain.setTargetAtTime(slip * 0.34, now, 0.05);
      this.skidGain?.gain.setTargetAtTime(0, now, 0.05);
      this.skidNoiseGain?.gain.setTargetAtTime(0, now, 0.05);
    } else {
      const onTar = params.surface === 'tar';
      this.skidOsc?.frequency.setTargetAtTime(1240 + slip * 320, now, 0.05);
      this.skidGain?.gain.setTargetAtTime(onTar ? slip * 0.032 : 0, now, 0.05);
      this.skidNoiseFilter?.frequency.setTargetAtTime(onTar ? 2100 : 880, now, 0.06);
      this.skidNoiseGain?.gain.setTargetAtTime(slip * (onTar ? 0.03 : 0.09), now, 0.06);
    }
  }

  private fadeVehicleLayersZero(now: number): void {
    this.idleGain?.gain.setTargetAtTime(0, now, 0.08);
    this.revGain?.gain.setTargetAtTime(0, now, 0.08);
    this.clatterGain?.gain.setTargetAtTime(0, now, 0.08);
    this.turboGain?.gain.setTargetAtTime(0, now, 0.08);
    this.tireTarGain?.gain.setTargetAtTime(0, now, 0.08);
    this.tireMudGain?.gain.setTargetAtTime(0, now, 0.08);
    this.tireGravelGain?.gain.setTargetAtTime(0, now, 0.08);
    this.tireWaterGain?.gain.setTargetAtTime(0, now, 0.08);
    this.skidGain?.gain.setTargetAtTime(0, now, 0.08);
    this.skidNoiseGain?.gain.setTargetAtTime(0, now, 0.08);
    for (const [k, entry] of Object.entries(this.bufferLoops)) {
      if (k.startsWith('env_') || !entry) continue;
      entry.gain.gain.setTargetAtTime(0, now, 0.08);
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.shiftClickTimer) {
      clearTimeout(this.shiftClickTimer);
      this.shiftClickTimer = 0;
    }
    this.updateCrankState(false);
    this.setHornHeld(false);
    for (const entry of Object.values(this.bufferLoops)) {
      if (entry) {
        try { entry.src.stop(); } catch { /* already stopped */ }
        entry.src.disconnect();
        entry.gain.disconnect();
      }
    }
    this.bufferLoops = {};
    for (const s of [...this.streamSources, ...this.waterfallSources]) {
      if (s.bufferSrc) {
        try { s.bufferSrc.stop(); } catch { /* already stopped */ }
        s.bufferSrc.disconnect();
      }
      s.gain.disconnect();
      s.panner.disconnect();
    }
    this.streamSources = [];
    this.waterfallSources = [];
    this.buffers = {};
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.initialized = false;
  }
}
