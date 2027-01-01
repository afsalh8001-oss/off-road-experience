import * as THREE from 'three';
import type { LightingPalette } from '../dayNightWeather';

export interface AtmosphereBlend {
  sunElevation: number;
  rayleighStrength: number;
  mieStrength: number;
  beltOfVenusStrength: number;
  cloudDensity: number;
  cloudDarkness: number;
  cirrusAmount: number;
  milkyWayOpacity: number;
  mistDensity: number;
  fogNear: number;
  fogFar: number;
  lightningGlow: number;
  crepuscularStrength: number;
  groundBounceColor: [number, number, number];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0 || 1));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Pure atmosphere evaluation helper (no Three.js dependency, unit-testable via node:test).
 * Drives Rayleigh/Mie scattering, volumetric cloud density & storm darkening, Milky Way visibility,
 * distant Munnar valley mist, crepuscular rays, and adaptive fog ranges smoothly across 24h & weather.
 */
export function evaluateAtmosphereBlend(
  sunDirY: number,
  rainIntensity: number,
  cloudCover: number,
  nightFactor: number,
  dawnFactor: number,
  duskFactor: number,
  lightningFlash: number,
  morningMistFactor: number
): AtmosphereBlend {
  const rain = clamp01(rainIntensity);
  const cloud = clamp01(Math.max(cloudCover, rain * 0.94));
  const night = clamp01(nightFactor);
  const twilight = clamp01(Math.max(dawnFactor, duskFactor));
  const bolt = clamp01(lightningFlash);
  const mistBoost = clamp01(morningMistFactor);

  const sunElev = Math.max(-1, Math.min(1, sunDirY));
  const dayFactor = clamp01(1 - night);

  // Rayleigh sky clarity is strongest in clear daylight, gently muted under overcast monsoon
  const rayleighStrength = clamp01(dayFactor * (1 - cloud * 0.65));

  // Mie forward scattering peaks around sunrise/sunset low sun angles
  const lowSunBand = Math.exp(-Math.pow((sunElev - 0.14) / 0.28, 2));
  const mieStrength = clamp01((lowSunBand * 0.95 + twilight * 0.45) * (1 - rain * 0.72));

  // Anti-solar Belt of Venus rose-purple horizon band during dawn & dusk
  const beltOfVenusStrength = clamp01(twilight * (1 - cloud * 0.65) * 0.85);

  // Effective volumetric cloud density & brooding monsoon darkness
  // Keep a healthy cumulus base (~0.34) on clear Munnar days so sculpted 3D clouds always grace the sky!
  const cloudDensity = clamp01(0.32 + cloud * 0.62 + rain * 0.14);
  const cloudDarkness = clamp01(cloud * 0.48 + rain * 0.48);

  // Wispy high-altitude cirrus adds subtle sky depth even on crisp clear days
  const cirrusAmount = clamp01(0.38 + (1 - rain) * 0.26 - night * 0.18);

  // Milky Way only shines cleanly on dark clear nights away from heavy clouds
  const milkyWayOpacity = clamp01(
    smoothstep(0.55, 0.95, night) * (1 - smoothstep(0.25, 0.78, cloud)) * 0.85
  );

  // Distant valley mist around Western Ghats ridges (never obscures near driving view)
  const mistDensity = clamp01(
    0.18 + mistBoost * 0.44 + rain * 0.36 + twilight * 0.16 - Math.max(0, sunElev - 0.5) * 0.10
  );

  // Smooth aerial haze distance — keeps near road razor crisp while softening far hills in mist/monsoon
  const fogNear = lerp(175, 86, clamp01(rain * 0.78 + mistBoost * 0.45));
  const fogFar = lerp(790, 410, clamp01(rain * 0.75 + mistBoost * 0.42));

  // Crepuscular shafts peek through humid morning mist & golden hour breaks, muted in heavy rain
  const crepuscularStrength = clamp01(
    (twilight * 0.82 + mistBoost * 0.55 + Math.max(0, 1 - sunElev * 1.4) * dayFactor * 0.32) *
      (1 - rain * 0.92) *
      (1 - night)
  );

  // Ground bounce below horizon keeps water & car lower-hemisphere reflections physically grounded
  const gDay: [number, number, number] = [0.22, 0.28, 0.21];
  const gStorm: [number, number, number] = [0.12, 0.15, 0.16];
  const gNight: [number, number, number] = [0.025, 0.04, 0.07];
  const groundBounceColor: [number, number, number] = [
    lerp(lerp(gDay[0], gStorm[0], rain * 0.75), gNight[0], night),
    lerp(lerp(gDay[1], gStorm[1], rain * 0.75), gNight[1], night),
    lerp(lerp(gDay[2], gStorm[2], rain * 0.75), gNight[2], night),
  ];

  return {
    sunElevation: sunElev,
    rayleighStrength,
    mieStrength,
    beltOfVenusStrength,
    cloudDensity,
    cloudDarkness,
    cirrusAmount,
    milkyWayOpacity,
    mistDensity,
    fogNear,
    fogFar,
    lightningGlow: bolt,
    crepuscularStrength,
    groundBounceColor,
  };
}

export interface RealisticSkyRig {
  skyMesh: THREE.Mesh;
  valleyMistGroup: THREE.Group;
  update: (params: {
    vx: number;
    vz: number;
    elapsed: number;
    palette: LightingPalette;
    sunDir: THREE.Vector3;
    moonDir: THREE.Vector3;
    rainIntensity: number;
    lightningFlash: number;
    cloudCover: number;
    morningMistFactor: number;
  }) => AtmosphereBlend;
  dispose: () => void;
}

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = position;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uMoonDir;
  uniform vec3 uZenithColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uMistWarmColor;
  uniform vec3 uSunColor;
  uniform vec3 uGroundBounce;
  uniform float uStarOpacity;
  uniform float uMoonOpacity;
  uniform float uCloudCover;
  uniform float uCloudDarkness;
  uniform float uCirrusAmount;
  uniform float uRainIntensity;
  uniform float uLightning;
  uniform float uNightFactor;
  uniform float uMieStrength;
  uniform float uBeltStrength;
  uniform float uMilkyWayOpacity;
  uniform float uTime;
  uniform float uCloudSteps;

  varying vec3 vWorldDir;

  // Smooth artifact-free gradient hashes
  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.53);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  const mat2 ROT_OCT = mat2(0.80, -0.60, 0.60, 0.80);

  float fbm3(vec2 p) {
    float v = 0.0;
    float a = 0.52;
    for (int i = 0; i < 3; i++) {
      v += a * vnoise(p);
      p = ROT_OCT * p * 2.04 + vec2(17.1, 31.7);
      a *= 0.48;
    }
    return v;
  }

  float fbm4(vec2 p) {
    float v = 0.0;
    float a = 0.52;
    for (int i = 0; i < 4; i++) {
      v += a * vnoise(p);
      p = ROT_OCT * p * 2.05 + vec2(13.7, 29.3);
      a *= 0.48;
    }
    return v;
  }

  // Henyey-Greenstein phase function for crisp cloud edge silver lining
  float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    float denom = max(0.08, 1.0 + g2 - 2.0 * g * cosTheta);
    return (1.0 - g2) / (4.0 * 3.14159 * denom * sqrt(denom));
  }

  // Crisp multi-scale 3D volumetric cumulus / monsoon storm cloud field
  float sampleCumulusDensity(vec2 p, float hLayer, float cover, float morph) {
    vec2 drift = vec2(uTime * 0.014, -uTime * 0.005);
    vec2 q = p * 1.18 + drift;
    // Domain warp sculpts rounded billowing puffs rather than blobby noise
    float wX = fbm3(q * 0.62 + vec2(morph * 0.25, -morph * 0.18));
    float wY = fbm3(q * 0.62 + vec2(6.4, -3.2) + morph * 0.12);
    vec2 qw = q + (vec2(wX, wY) - 0.5) * 0.92;

    float macros = fbm4(qw);
    float billows = fbm3(qw * 2.65 - drift * 1.6);
    float raw = macros * 0.78 + billows * 0.28;

    // Height profile: flat humid condensation deck at bottom, sculpted puffy domes rising upward
    float flatBase = smoothstep(0.0, 0.20, hLayer);
    float topDome = smoothstep(1.0, 0.36 + cover * 0.28, hLayer);
    float profile = flatBase * topDome;

    float threshold = mix(0.60, 0.26, cover);
    float edgeW = mix(0.14, 0.22, cover);
    // Crisp billowing turret silhouette
    float d = smoothstep(threshold, threshold + edgeW, raw - (1.0 - billows) * 0.12 * (1.0 - hLayer * 0.5));
    return clamp(d * profile, 0.0, 1.0);
  }

  // Crisp pinpoint procedural starfield (varied magnitude & temperature) + subtle Milky Way
  vec3 renderStars(vec3 dir, float h, float cloudTrans) {
    // Only show stars once sky is genuinely dark — NEVER through bright orange sunset!
    float darkVis = smoothstep(0.32, 0.85, uNightFactor) * uStarOpacity;
    if (darkVis < 0.01 || cloudTrans < 0.05 || h < 0.03) return vec3(0.0);
    vec3 col = vec3(0.0);
    float horizonFade = smoothstep(0.03, 0.22, h);

    vec2 sphUv = vec2(atan(dir.z, dir.x) * 0.1591549 + 0.5, asin(clamp(dir.y, -1.0, 1.0)) * 0.3183099 + 0.5);

    // Layer 1: pinpoint bright hero stars with soft twinkle & cool/warm starlight colors
    vec2 g1 = sphUv * vec2(320.0, 160.0);
    vec2 i1 = floor(g1);
    vec2 f1 = fract(g1) - 0.5;
    float r1 = hash21(i1 + 3.17);
    if (r1 > 0.986) {
      vec2 offs = (vec2(hash21(i1 + 11.3), hash21(i1 + 27.9)) - 0.5) * 0.45;
      float d = length(f1 - offs);
      float core = smoothstep(0.095, 0.0, d);
      float halo = smoothstep(0.24, 0.0, d) * 0.22;
      float twinkle = 0.74 + 0.26 * sin(uTime * (2.0 + fract(r1 * 47.0) * 2.4) + r1 * 120.0);
      vec3 tint = mix(vec3(0.75, 0.88, 1.0), vec3(1.0, 0.91, 0.76), fract(r1 * 93.7));
      col += tint * (core * 1.6 + halo) * twinkle;
    }

    // Layer 2: fine dense faint star dust
    vec2 g2 = sphUv * vec2(620.0, 310.0);
    vec2 i2 = floor(g2);
    vec2 f2 = fract(g2) - 0.5;
    float r2 = hash21(i2 + 53.1);
    if (r2 > 0.974) {
      float d2 = length(f2);
      float core2 = smoothstep(0.14, 0.0, d2);
      float tw2 = 0.82 + 0.18 * sin(uTime * 1.3 + r2 * 91.0);
      col += vec3(0.84, 0.90, 1.0) * core2 * tw2 * 0.72;
    }

    // Subtle tilted Milky Way galactic band with dark dust rift
    if (uMilkyWayOpacity > 0.01) {
      vec3 mwAxis = normalize(vec3(-0.38, 0.58, 0.72));
      float lat = dot(dir, mwAxis);
      float band = exp(-lat * lat * 22.0);
      float lonU = atan(dir.z, dir.x) * 2.8;
      float mwNoise = fbm4(vec2(lonU, lat * 7.0) + vec2(3.4, -1.7));
      float dustLane = smoothstep(0.30, 0.64, fbm3(vec2(lonU * 2.0, lat * 14.0) + 12.1));
      vec3 mwCol = mix(vec3(0.18, 0.25, 0.44), vec3(0.46, 0.43, 0.62), mwNoise);
      col += mwCol * band * (0.48 + mwNoise * 0.72) * (1.0 - dustLane * 0.58) * uMilkyWayOpacity * 0.75;
    }

    return col * horizonFade * darkVis * cloudTrans;
  }

  // Detailed procedural Moon with lunar maria, craters, phase terminator & soft silver corona
  vec3 renderMoon(vec3 dir, vec3 moonDir, vec3 sunDir, float cloudTrans) {
    if (uMoonOpacity < 0.01) return vec3(0.0);
    float cosA = dot(dir, moonDir);
    vec3 glow = vec3(0.62, 0.78, 1.0) * (pow(max(0.0, cosA), 10.0) * 0.16 + pow(max(0.0, cosA), 48.0) * 0.28);
    glow *= uMoonOpacity * mix(0.25, 1.0, cloudTrans);

    float moonRadius = 0.044;
    float edge = cos(moonRadius);
    if (cosA < edge - 0.002) return glow;

    vec3 upRef = abs(moonDir.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 right = normalize(cross(upRef, moonDir));
    vec3 up = normalize(cross(moonDir, right));
    vec2 local = vec2(dot(dir, right), dot(dir, up)) / moonRadius;
    float r2 = dot(local, local);
    float discMask = 1.0 - smoothstep(0.92, 1.02, sqrt(r2));
    if (discMask <= 0.001) return glow;

    float z = sqrt(max(0.0, 1.0 - r2));
    vec3 sphereN = normalize(right * local.x + up * local.y + moonDir * z);

    // Rich lunar maria & crater relief
    float maria = fbm3(local * 2.5 + vec2(4.2, -1.8));
    float craters = vnoise(local * 12.0 + vec2(8.7, 3.1));
    float albedo = mix(0.54, 0.98, smoothstep(0.35, 0.66, maria)) * (0.86 + craters * 0.16);

    float phaseNdl = clamp(dot(sphereN, normalize(mix(-sunDir, moonDir, 0.62))), 0.0, 1.0);
    float lit = 0.24 + 0.76 * smoothstep(0.0, 0.50, phaseNdl);
    float limb = 0.70 + 0.30 * z;
    vec3 moonSurface = vec3(0.94, 0.96, 0.91) * albedo * lit * limb;
    return glow + moonSurface * discMask * uMoonOpacity * cloudTrans * 1.25;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    vec3 sunDir = normalize(uSunDir);
    vec3 moonDir = normalize(uMoonDir);
    float h = clamp(dir.y, 0.0, 1.0);

    // --- 1. PHYSICAL RAYLEIGH + MIE ATMOSPHERIC SCATTERING ---
    // Tighter horizon glow keeps crisp deep cobalt/cerulean blue sky clearly visible above hills!
    float midGrad = pow(h, 0.38);
    float opticalBand = pow(1.0 - h, 4.2);
    vec3 sky = mix(uHorizonColor, uZenithColor, midGrad);
    sky = mix(sky, mix(uHorizonColor, uMistWarmColor, 0.22 + uMieStrength * 0.42), opticalBand * (0.55 + uMieStrength * 0.45));

    // Solar forward Mie scattering aureole concentrated toward the sun side (never floods whole sky red!)
    float cosSun = max(0.0, dot(dir, sunDir));
    float sunAbove = smoothstep(-0.14, 0.10, sunDir.y);
    float mieClear = (1.0 - uRainIntensity * 0.85) * (1.0 - uCloudCover * 0.55);
    float mieLobe = pow(cosSun, 6.0) * 0.36 + pow(cosSun, 28.0) * 0.38;
    sky += uMistWarmColor * mieLobe * (0.28 + uMieStrength * 0.78) * sunAbove * mieClear;

    // Anti-solar Belt of Venus (delicate lavender-rose horizon glow opposite low sun)
    if (uBeltStrength > 0.01) {
      float antiSun = max(0.0, dot(dir, normalize(vec3(-sunDir.x, 0.06, -sunDir.z))));
      float venusBand = exp(-pow((h - 0.10) / 0.11, 2.0));
      vec3 venusCol = vec3(0.62, 0.46, 0.66);
      sky = mix(sky, mix(sky, venusCol, 0.45), venusBand * pow(antiSun, 2.0) * uBeltStrength * 0.55);
    }

    // Subtle night horizon airglow so Western Ghats silhouettes stand out naturally
    sky += vec3(0.055, 0.095, 0.18) * exp(-h * 4.8) * uNightFactor * (1.0 - uCloudCover * 0.5);

    // Physically grounded lower hemisphere bounce for water & vehicle clearcoat reflections
    if (dir.y < 0.0) {
      float below = smoothstep(0.0, -0.22, dir.y);
      sky = mix(sky, uGroundBounce, below);
    }

    // --- 2. HIGH-ALTITUDE WISPY CIRRUS CLOUDS ---
    float cirrusAlpha = 0.0;
    vec3 cirrusCol = vec3(0.0);
    if (dir.y > 0.03 && uCirrusAmount > 0.02) {
      vec2 cUv = dir.xz / max(0.16, dir.y + 0.14) * 1.9;
      vec2 cDrift = vec2(uTime * 0.0055, uTime * 0.0018);
      float streak = fbm4(vec2(cUv.x * 1.9, cUv.y * 0.72) + cDrift);
      float wisp = fbm3(cUv * 3.1 - cDrift * 0.8);
      float rawCirrus = smoothstep(0.45, 0.80, streak * 0.72 + wisp * 0.34);
      float cFade = smoothstep(0.03, 0.18, dir.y) * smoothstep(1.0, 0.35, 1.0 - dir.y);
      cirrusAlpha = rawCirrus * cFade * uCirrusAmount * (1.0 - uCloudDarkness * 0.58) * 0.48;
      vec3 cDay = mix(vec3(0.96, 0.97, 0.99), uMistWarmColor * 1.15, clamp(uMieStrength * 0.85, 0.0, 1.0));
      vec3 cNight = vec3(0.20, 0.27, 0.40);
      cirrusCol = mix(cDay, cNight, uNightFactor) + uMistWarmColor * pow(cosSun, 5.0) * 0.35 * sunAbove;
    }

    // --- 3. 3D VOLUMETRIC RAYMARCHED CUMULUS & MONSOON STORM CLOUDS ---
    float cloudTrans = 1.0;
    vec3 cloudAccum = vec3(0.0);
    float totalCloudAlpha = 0.0;

    if (dir.y > 0.01) {
      int steps = int(uCloudSteps + 0.5);
      float horizonSoft = smoothstep(0.01, 0.11, dir.y);
      float invElev = 1.0 / max(0.20, dir.y + 0.16);
      vec2 baseProj = dir.xz * invElev;
      // Gentle aerial attenuation so cumulus decks stay crisp right down to the mountain horizon!
      float distAtten = exp(-length(baseProj) * 0.036);
      float morph = uTime * 0.04;

      // High-contrast sunlit tops vs cool blue-slate shadowed cloud bellies
      vec3 sunlitDay = mix(vec3(1.02, 1.0, 0.97), mix(vec3(1.0, 0.84, 0.62), uSunColor * 1.15, 0.55), clamp(uMieStrength * 0.9, 0.0, 1.0));
      vec3 sunlitStorm = vec3(0.42, 0.48, 0.56);
      vec3 sunlit = mix(sunlitDay, sunlitStorm, uCloudDarkness * 0.92);
      sunlit = mix(sunlit, vec3(0.22, 0.30, 0.46), uNightFactor * 0.92);

      vec3 shadowDay = mix(vec3(0.40, 0.50, 0.64), vec3(0.26, 0.32, 0.40), uCloudCover);
      vec3 shadowStorm = vec3(0.09, 0.12, 0.17);
      vec3 shadowCol = mix(shadowDay, shadowStorm, uCloudDarkness);
      shadowCol = mix(shadowCol, vec3(0.04, 0.065, 0.12), uNightFactor * 0.94);

      // Warm golden-apricot bounce under sunlit clouds at sunrise/sunset
      vec3 warmBase = uMistWarmColor * 0.95 * uMieStrength * (1.0 - uRainIntensity * 0.82) * (1.0 - uNightFactor);
      float hg = hgPhase(cosSun, 0.60);
      float silverLining = clamp(hg * 0.68, 0.0, 1.35) * (1.0 - uNightFactor) * (1.0 - uRainIntensity * 0.52);

      // Thunderstorm internal sheet lightning flash
      vec3 boltCol = vec3(0.76, 0.86, 1.0) * uLightning * 2.1;

      vec2 sunStep2D = sunDir.xz * 0.18;
      float stepThick = 0.55 + uCloudCover * 0.35;

      for (int i = 0; i < 6; i++) {
        if (i >= steps) break;
        float hLayer = (float(i) + 0.5) / float(steps);
        vec2 sampleP = baseProj * (1.0 + hLayer * 0.18);
        float d = sampleCumulusDensity(sampleP, hLayer, uCloudCover, morph);
        if (d > 0.01) {
          // 2-tap directional sun optical depth self-shadowing
          float sh1 = sampleCumulusDensity(sampleP + sunStep2D * 0.6, min(1.0, hLayer + 0.22), uCloudCover, morph);
          float sh2 = sampleCumulusDensity(sampleP + sunStep2D * 1.4, min(1.0, hLayer + 0.45), uCloudCover, morph);
          float lightTrans = exp(-(sh1 + sh2) * (1.95 + uCloudDarkness * 1.35));

          float powder = 1.0 - exp(-d * 4.5);
          float heightLight = mix(0.22, 1.0, pow(hLayer, 0.85));
          float sunTerm = clamp(lightTrans * heightLight * (0.72 + 0.58 * powder) + silverLining * exp(-sh1 * 2.2) * 0.6, 0.0, 1.5);

          vec3 cSample = mix(shadowCol, sunlit, clamp(sunTerm, 0.0, 1.0));
          // Golden/pink twilight underside glow on sculpted cumulus puffs
          cSample += warmBase * (1.0 - hLayer * 0.78) * (0.38 + 0.62 * powder);
          // Subtle silver-blue moonlit rim at night so night clouds are sculpted & atmospheric
          float moonRim = pow(max(0.0, dot(dir, moonDir)), 4.0) * uMoonOpacity * (1.0 - sh1 * 0.75);
          cSample += vec3(0.46, 0.58, 0.80) * moonRim * 0.42;
          // Thunderstorm internal lightning glow
          cSample += boltCol * smoothstep(0.25, 0.82, d) * (0.4 + 0.6 * (1.0 - hLayer));

          // Subtle aerial perspective fade only near far horizon
          cSample = mix(uHorizonColor, cSample, clamp(distAtten * 1.25, 0.35, 1.0));

          float alphaStep = (1.0 - exp(-d * stepThick * (2.9 + uCloudCover * 1.5))) * horizonSoft * mix(0.58, 1.0, distAtten);
          cloudAccum += cSample * alphaStep * cloudTrans;
          cloudTrans *= (1.0 - alphaStep);
          if (cloudTrans < 0.03) break;
        }
      }
      totalCloudAlpha = 1.0 - cloudTrans;
    }

    // Crisp solar disc & atmospheric corona behind clouds (occluded naturally by cloudTrans!)
    float sunDisc = smoothstep(0.9988, 0.9995, cosSun) * sunAbove * cloudTrans * (1.0 - uRainIntensity * 0.85);
    float sunHalo = pow(cosSun, 96.0) * 0.85 * sunAbove * mix(0.22, 1.0, cloudTrans) * (1.0 - uRainIntensity * 0.8);
    sky += uSunColor * sunHalo + vec3(1.0, 0.96, 0.86) * sunDisc * 2.2;

    // Crisp pinpoint stars, Milky Way & detailed Moon
    sky += renderStars(dir, h, cloudTrans * (1.0 - cirrusAlpha * 0.65));
    sky += renderMoon(dir, moonDir, sunDir, cloudTrans * (1.0 - cirrusAlpha * 0.42));

    // Composite wispy high cirrus behind lower 3D volumetric cumulus
    sky = mix(sky, cirrusCol, cirrusAlpha);
    // Composite lower 3D volumetric cloud deck in front
    sky = sky * (1.0 - totalCloudAlpha) + cloudAccum;

    // Subtle distant monsoon rain curtain darkening low on the horizon during heavy rain
    if (uRainIntensity > 0.05 && dir.y > -0.02 && dir.y < 0.34) {
      float virgaBand = smoothstep(0.34, 0.06, dir.y) * smoothstep(-0.02, 0.06, dir.y);
      float streak = 0.72 + 0.28 * vnoise(vec2(atan(dir.z, dir.x) * 20.0 + uTime * 0.08, dir.y * 4.0));
      vec3 rainHaze = mix(vec3(0.28, 0.35, 0.42), vec3(0.06, 0.09, 0.14), uNightFactor);
      sky = mix(sky, rainHaze, virgaBand * streak * uRainIntensity * 0.46);
    }

    // Gentle sheet lightning overall horizon glow on peak bolts
    sky += vec3(0.72, 0.82, 0.98) * uLightning * 0.24;

    gl_FragColor = vec4(sky, 1.0);
  }
`;

const MIST_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const MIST_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  uniform float uDriftSpeed;
  uniform float uPhase;
  uniform vec3 uColor;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 31.7);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    float x = vUv.x * 12.0 + uTime * uDriftSpeed + uPhase;
    float w1 = vnoise(vec2(x, vUv.y * 2.4));
    float w2 = vnoise(vec2(x * 2.3 - uTime * uDriftSpeed * 0.6, vUv.y * 4.5 + uPhase));
    float band = smoothstep(0.0, 0.30, vUv.y) * smoothstep(1.0, 0.24, vUv.y);
    float wisp = smoothstep(0.28, 0.86, w1 * 0.65 + w2 * 0.42);
    float alpha = band * wisp * uOpacity;
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(uColor, alpha);
  }
`;

export function createRealisticSky(isSoftwareGl: boolean): RealisticSkyRig {
  const skyGeo = new THREE.SphereGeometry(950, isSoftwareGl ? 36 : 48, isSoftwareGl ? 22 : 28);
  const uniforms = {
    uSunDir: { value: new THREE.Vector3(0.74, 0.58, -0.34).normalize() },
    uMoonDir: { value: new THREE.Vector3(-0.7, 0.5, 0.25).normalize() },
    uZenithColor: { value: new THREE.Color('#2762a3') },
    uHorizonColor: { value: new THREE.Color('#c8dce6') },
    uMistWarmColor: { value: new THREE.Color('#f4d6a4') },
    uSunColor: { value: new THREE.Color('#fff0cf') },
    uGroundBounce: { value: new THREE.Color('#384736') },
    uStarOpacity: { value: 0.0 },
    uMoonOpacity: { value: 0.0 },
    uCloudCover: { value: 0.36 },
    uCloudDarkness: { value: 0.1 },
    uCirrusAmount: { value: 0.48 },
    uRainIntensity: { value: 0.0 },
    uLightning: { value: 0.0 },
    uNightFactor: { value: 0.0 },
    uMieStrength: { value: 0.25 },
    uBeltStrength: { value: 0.0 },
    uMilkyWayOpacity: { value: 0.0 },
    uTime: { value: 0.0 },
    uCloudSteps: { value: isSoftwareGl ? 4.0 : 6.0 },
  };

  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -100;

  // --- Drifting Distant Valley Mist Shells (subtle Munnar aerial perspective around horizon hills) ---
  const valleyMistGroup = new THREE.Group();
  const mistMats: THREE.ShaderMaterial[] = [];
  const mistGeos: THREE.BufferGeometry[] = [];
  const mistConfigs = [
    { radius: 385, height: 82, y: 26, speed: 0.018, phase: 0.0, scaleOp: 0.34 },
    { radius: 520, height: 112, y: 38, speed: -0.012, phase: 4.3, scaleOp: 0.42 },
  ];
  for (const cfg of mistConfigs) {
    const geo = new THREE.CylinderGeometry(cfg.radius, cfg.radius, cfg.height, 48, 1, true);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTime: { value: 0.0 },
        uOpacity: { value: 0.14 },
        uDriftSpeed: { value: cfg.speed },
        uPhase: { value: cfg.phase },
        uColor: { value: new THREE.Color('#d2e0e4') },
      },
      vertexShader: MIST_VERT,
      fragmentShader: MIST_FRAG,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = cfg.y;
    mesh.renderOrder = -1;
    mesh.frustumCulled = false;
    valleyMistGroup.add(mesh);
    mistGeos.push(geo);
    mistMats.push(mat);
  }

  const _mistCol = new THREE.Color();
  const _warmCol = new THREE.Color();

  const update: RealisticSkyRig['update'] = ({
    vx,
    vz,
    elapsed,
    palette,
    sunDir,
    moonDir,
    rainIntensity,
    lightningFlash,
    cloudCover,
    morningMistFactor,
  }) => {
    skyMesh.position.set(vx, 0, vz);
    valleyMistGroup.position.set(vx, 0, vz);

    const blend = evaluateAtmosphereBlend(
      sunDir.y,
      rainIntensity,
      cloudCover,
      palette.nightFactor,
      palette.dawnFactor,
      palette.duskFactor,
      lightningFlash,
      morningMistFactor
    );

    uniforms.uTime.value = elapsed;
    uniforms.uSunDir.value.copy(sunDir);
    uniforms.uMoonDir.value.copy(moonDir);
    uniforms.uZenithColor.value.set(palette.zenithColor);
    uniforms.uHorizonColor.value.set(palette.horizonColor);
    uniforms.uMistWarmColor.value.set(palette.mistWarmColor);
    uniforms.uSunColor.value.set(palette.sunColor);
    uniforms.uGroundBounce.value.setRGB(
      blend.groundBounceColor[0],
      blend.groundBounceColor[1],
      blend.groundBounceColor[2]
    );
    uniforms.uStarOpacity.value = palette.starOpacity;
    uniforms.uMoonOpacity.value = palette.moonOpacity;
    uniforms.uCloudCover.value = blend.cloudDensity;
    uniforms.uCloudDarkness.value = blend.cloudDarkness;
    uniforms.uCirrusAmount.value = blend.cirrusAmount;
    uniforms.uRainIntensity.value = rainIntensity;
    uniforms.uLightning.value = blend.lightningGlow;
    uniforms.uNightFactor.value = palette.nightFactor;
    uniforms.uMieStrength.value = blend.mieStrength;
    uniforms.uBeltStrength.value = blend.beltOfVenusStrength;
    uniforms.uMilkyWayOpacity.value = blend.milkyWayOpacity;

    // Tint valley mist shells smoothly between horizon haze & sunrise/sunset warm scatter
    _mistCol.set(palette.horizonColor);
    _warmCol.set(palette.mistWarmColor);
    _mistCol.lerp(_warmCol, blend.mieStrength * 0.35 * (1 - rainIntensity * 0.7));

    for (let i = 0; i < mistMats.length; i++) {
      const m = mistMats[i];
      const scaleOp = mistConfigs[i].scaleOp;
      m.uniforms.uTime.value = elapsed;
      m.uniforms.uColor.value.copy(_mistCol);
      m.uniforms.uOpacity.value = blend.mistDensity * scaleOp * (1 - palette.nightFactor * 0.42);
    }

    return blend;
  };

  return {
    skyMesh,
    valleyMistGroup,
    update,
    dispose: () => {
      skyGeo.dispose();
      skyMat.dispose();
      for (const g of mistGeos) g.dispose();
      for (const m of mistMats) m.dispose();
    },
  };
}

/**
 * Lightweight procedural equirectangular sky reflection texture (128x64).
 * Ensures water, puddles, wet roads, glass & glossy vehicle paint reflect the live
 * sky palette (sunrise amber, blue noon, stormy monsoon, moonlit night) immediately
 * on frame 1 and in software WebGL — dirty-checked to avoid per-frame allocations!
 */
export interface DynamicSkyEnvMap {
  texture: THREE.CanvasTexture;
  update: (params: {
    skyHour: number;
    palette: LightingPalette;
    sunDir: THREE.Vector3;
    rainIntensity: number;
    cloudCover: number;
    lightningFlash: number;
    force?: boolean;
  }) => boolean;
  dispose: () => void;
}

export function createDynamicSkyEnvMap(): DynamicSkyEnvMap {
  const w = 128;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;

  let lastHour = -999;
  let lastRain = -1;
  let lastCloud = -1;
  let lastLightning = -1;

  const update: DynamicSkyEnvMap['update'] = ({
    skyHour,
    palette,
    sunDir,
    rainIntensity,
    cloudCover,
    lightningFlash,
    force = false,
  }) => {
    const hourDelta = Math.abs(skyHour - lastHour);
    const wrappedDelta = Math.min(hourDelta, 24 - hourDelta);
    const dirty =
      force ||
      wrappedDelta > 0.25 ||
      Math.abs(rainIntensity - lastRain) > 0.08 ||
      Math.abs(cloudCover - lastCloud) > 0.08 ||
      Math.abs(lightningFlash - lastLightning) > 0.2;
    if (!dirty) return false;

    lastHour = skyHour;
    lastRain = rainIntensity;
    lastCloud = cloudCover;
    lastLightning = lightningFlash;

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0.0, palette.zenithColor);
    grad.addColorStop(0.45, palette.horizonColor);
    grad.addColorStop(0.52, palette.nightFactor > 0.5 ? '#1b2638' : '#738275');
    grad.addColorStop(1.0, palette.nightFactor > 0.5 ? '#0b1018' : '#2f3d2e');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle soft cloud band modulation for glossy vehicle hood/roof reflections
    const cloudAlpha = Math.min(0.65, 0.16 + cloudCover * 0.48);
    ctx.fillStyle =
      palette.nightFactor > 0.5
        ? `rgba(22, 32, 48, ${cloudAlpha})`
        : rainIntensity > 0.35
        ? `rgba(54, 66, 78, ${cloudAlpha})`
        : `rgba(248, 249, 252, ${cloudAlpha * 0.6})`;
    ctx.beginPath();
    ctx.ellipse(w * 0.28, h * 0.28, w * 0.24, h * 0.09, 0, 0, Math.PI * 2);
    ctx.ellipse(w * 0.72, h * 0.22, w * 0.22, h * 0.08, 0, 0, Math.PI * 2);
    ctx.ellipse(w * 0.52, h * 0.34, w * 0.26, h * 0.07, 0, 0, Math.PI * 2);
    ctx.fill();

    // Sun specular lobe for natural clearcoat paint & water glints
    if (palette.nightFactor < 0.85 && rainIntensity < 0.65) {
      const sunAz = Math.atan2(sunDir.z, sunDir.x);
      const sx = ((sunAz / (Math.PI * 2)) + 0.5) * w;
      const sy = (0.5 - Math.asin(Math.max(-1, Math.min(1, sunDir.y))) / Math.PI) * h;
      const r = 14 + (1 - Math.abs(sunDir.y)) * 12;
      const sg = ctx.createRadialGradient(sx, sy, 1, sx, sy, r);
      const sOp = (1 - palette.nightFactor) * (1 - rainIntensity * 0.75);
      sg.addColorStop(0, `rgba(255, 248, 224, ${0.9 * sOp})`);
      sg.addColorStop(0.45, `rgba(255, 214, 152, ${0.38 * sOp})`);
      sg.addColorStop(1, 'rgba(255, 214, 152, 0)');
      ctx.fillStyle = sg;
      ctx.fillRect(0, 0, w, h);
    }

    if (lightningFlash > 0.1) {
      ctx.fillStyle = `rgba(198, 220, 255, ${Math.min(0.45, lightningFlash * 0.45)})`;
      ctx.fillRect(0, 0, w, h * 0.5);
    }

    texture.needsUpdate = true;
    return true;
  };

  return {
    texture,
    update,
    dispose: () => {
      texture.dispose();
    },
  };
}
