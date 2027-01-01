import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import type { GraphicsPreset } from './settings';

export interface PostProcessingRig {
  composer: EffectComposer;
  aoPass: ShaderPass;
  bloomPass: UnrealBloomPass;
  gradePass: ShaderPass;
  smaaPass: SMAAPass;
  outputPass: OutputPass;
  sharpenPass: ShaderPass;
  setPreset: (preset: GraphicsPreset) => void;
  resize: (width: number, height: number, pixelRatio: number) => void;
  update: (opts: {
    time: number;
    bloom: boolean;
    godRays: boolean;
    motionBlur: boolean;
    heatHaze: boolean;
    cockpitMode?: boolean;
    speedNorm: number;
    sunScreenX: number;
    sunScreenY: number;
    sunVisible: number;
  }) => void;
  render: () => void;
  dispose: () => void;
}

// Fast zero-extra-geometry screen-space crevice AO reading the composer's hardware DepthTexture.
// Clamps depth delta strictly to avoid halos around tree silhouettes against the sky.
const DepthAoShader = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uResolution: { value: new THREE.Vector2(3840, 2160) },
    uCameraNear: { value: 0.25 },
    uCameraFar: { value: 1050.0 },
    uAoStrength: { value: 0.42 },
    uSamples: { value: 6 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform vec2 uResolution;
    uniform float uCameraNear;
    uniform float uCameraFar;
    uniform float uAoStrength;
    uniform int uSamples;
    varying vec2 vUv;

    float linearViewDepth(float rawDepth) {
      float z = rawDepth * 2.0 - 1.0;
      return (2.0 * uCameraNear * uCameraFar) / max(0.0001, (uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear)));
    }

    void main() {
      vec4 baseCol = texture2D(tDiffuse, vUv);
      float rawD = texture2D(tDepth, vUv).r;
      // Do not darken sky, ultra-distant haze, or near cockpit screens (< 1.2m)
      if (rawD >= 0.9994 || uAoStrength <= 0.001) {
        gl_FragColor = baseCol;
        return;
      }

      float centerZ = linearViewDepth(rawD);
      if (centerZ > 85.0 || centerZ < 1.15) {
        gl_FragColor = baseCol;
        return;
      }

      // Fade AO gracefully with distance so far hills stay crisp and airy
      float distFade = 1.0 - smoothstep(24.0, 82.0, centerZ);
      float nearFade = smoothstep(1.15, 2.1, centerZ);
      float radiusPx = clamp(24.0 / max(1.0, centerZ * 0.45), 3.0, 12.0);
      vec2 texel = radiusPx / max(vec2(1.0), uResolution);

      vec2 dirs[8];
      dirs[0] = vec2( 1.0,  0.0);
      dirs[1] = vec2(-1.0,  0.0);
      dirs[2] = vec2( 0.0,  1.0);
      dirs[3] = vec2( 0.0, -1.0);
      dirs[4] = vec2( 0.707,  0.707);
      dirs[5] = vec2(-0.707,  0.707);
      dirs[6] = vec2( 0.707, -0.707);
      dirs[7] = vec2(-0.707, -0.707);

      float occ = 0.0;
      float weightSum = 0.0001;
      for (int i = 0; i < 8; i++) {
        if (i >= uSamples) break;
        float ring = (i < 4) ? 0.65 : 1.0;
        float sd = texture2D(tDepth, clamp(vUv + dirs[i] * texel * ring, 0.0, 1.0)).r;
        float sampleZ = linearViewDepth(sd);
        float dz = centerZ - sampleZ;
        float rangeMask = smoothstep(0.05, 0.18, dz) * (1.0 - smoothstep(0.55, 1.8, dz));
        rangeMask *= step(sd, 0.9992);
        occ += rangeMask;
        weightSum += 1.0;
      }

      float ao = 1.0 - (occ / weightSum) * uAoStrength * distFade * nearFade;
      ao = clamp(ao, 0.80, 1.0);
      float lum = dot(baseCol.rgb, vec3(0.299, 0.587, 0.114));
      float emissiveKeep = smoothstep(1.05, 1.85, lum);
      float finalAo = mix(ao, 1.0, emissiveKeep);
      gl_FragColor = vec4(baseCol.rgb * finalAo, baseCol.a);
    }
  `,
};

const CinematicGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uBlurAmount: { value: 0 },
    uHeatHaze: { value: 0 },
    uGodRayAmount: { value: 0 },
    uCockpitMask: { value: 0 },
    uSunUv: { value: new THREE.Vector2(0.7, 0.72) },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uBlurAmount;
    uniform float uHeatHaze;
    uniform float uGodRayAmount;
    uniform float uCockpitMask;
    uniform vec2 uSunUv;
    varying vec2 vUv;

    void main() {
      vec2 uv = vUv;

      // Keep the entire dashboard, cluster and touchscreen free of haze, blur & sun glare in cockpit mode
      float dashProtect = uCockpitMask * (1.0 - smoothstep(0.50, 0.64, uv.y));
      float fxWeight = 1.0 - dashProtect;

      // Gentle, low-frequency warm horizon air shimmer (never touches dashboard or distant strobing)
      if (uHeatHaze > 0.001 && fxWeight > 0.01) {
        float hazeBand = smoothstep(0.66, 0.50, uv.y) * smoothstep(0.38, 0.52, uv.y);
        float ripple = sin(uv.y * 42.0 - uTime * 3.8 + uv.x * 12.0) * 0.00016;
        uv.x += ripple * hazeBand * uHeatHaze * fxWeight;
      }

      vec3 col = texture2D(tDiffuse, uv).rgb;

      // Subtle speed-based radial motion blur at outer screen edges only (never on cockpit screens)
      if (uBlurAmount > 0.002 && fxWeight > 0.01 && uCockpitMask < 0.5) {
        vec2 dir = uv - vec2(0.5, 0.48);
        float edge = clamp(length(dir) * 1.4, 0.0, 1.0);
        vec2 stepUv = dir * (uBlurAmount * 0.010 * edge * edge);
        vec3 acc = col * 0.48;
        acc += texture2D(tDiffuse, uv - stepUv * 1.0).rgb * 0.24;
        acc += texture2D(tDiffuse, uv - stepUv * 2.0).rgb * 0.16;
        acc += texture2D(tDiffuse, uv - stepUv * 3.0).rgb * 0.12;
        col = acc;
      }

      // Thin, distant screen-space god-ray scatter strictly from bright sun pixels (zero glare on dash screens)
      if (uGodRayAmount > 0.001 && fxWeight > 0.01) {
        vec2 rayDelta = (uSunUv - uv) * 0.042;
        vec2 sampleUv = uv;
        float glow = 0.0;
        for (int i = 0; i < 6; i++) {
          sampleUv += rayDelta;
          vec3 s = texture2D(tDiffuse, clamp(sampleUv, 0.0, 1.0)).rgb;
          float lum = min(dot(s, vec3(0.299, 0.587, 0.114)), 2.2);
          glow += smoothstep(1.08, 1.85, lum) * (1.0 - float(i) / 6.0);
        }
        col += vec3(1.0, 0.89, 0.68) * glow * 0.010 * uGodRayAmount * fxWeight;
      }

      // Gentle linear-space contrast around 18% mid-grey (strictly positive base avoids GLSL pow(0.0, y) NaN!)
      col = clamp(col, vec3(1e-5), vec3(32.0));
      vec3 graded = pow(col / 0.18, vec3(1.05)) * 0.18;
      // Preserve untouched contrast & color accuracy on cockpit digital screens
      col = mix(graded, col, dashProtect);

      // Subtle optical edge vignette (kept off lower dashboard edges in cockpit view)
      float vig = 1.0 - smoothstep(0.70, 1.34, length((uv - 0.5) * vec2(1.08, 1.04)));
      col *= mix(1.0, mix(0.94, 1.0, vig), fxWeight);

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

// Light contrast-aware sharpening (CAS-style unsharp mask) in sRGB after SMAA + OutputPass.
// Enhances foliage, terrain grit, and digital gauge edges without ringing or halos.
const SharpenShader = {
  uniforms: {
    tDiffuse: { value: null },
    uResolution: { value: new THREE.Vector2(3840, 2160) },
    uStrength: { value: 0.28 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uStrength;
    varying vec2 vUv;

    void main() {
      vec2 texel = 1.0 / max(vec2(1.0), uResolution);
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      if (uStrength <= 0.001) {
        gl_FragColor = vec4(c, 1.0);
        return;
      }

      vec3 n = texture2D(tDiffuse, vUv + vec2(0.0, texel.y)).rgb;
      vec3 s = texture2D(tDiffuse, vUv - vec2(0.0, texel.y)).rgb;
      vec3 e = texture2D(tDiffuse, vUv + vec2(texel.x, 0.0)).rgb;
      vec3 w = texture2D(tDiffuse, vUv - vec2(texel.x, 0.0)).rgb;

      vec3 mn = min(c, min(min(n, s), min(e, w)));
      vec3 mx = max(c, max(max(n, s), max(e, w)));
      vec3 blur = (n + s + e + w) * 0.25;
      vec3 sharp = c + (c - blur) * uStrength;

      // Clamp to local 5-tap neighborhood to guarantee zero white/dark ringing halos
      gl_FragColor = vec4(clamp(sharp, mn, mx), 1.0);
    }
  `,
};

export function createPostProcessingRig(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number
): PostProcessingRig {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const gl = renderer.getContext();
  const supportsHalfFloatRT =
    !gl ||
    renderer.capabilities.isWebGL2
      ? !!(
          gl?.getExtension('EXT_color_buffer_float') ||
          gl?.getExtension('EXT_color_buffer_half_float')
        )
      : !!gl.getExtension('EXT_color_buffer_half_float');
  const rtType = supportsHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType;

  // Separate DepthTextures on ping-pong targets prevent WebGL framebuffer/texture feedback loops.
  const depthTexture1 = new THREE.DepthTexture(safeW, safeH);
  depthTexture1.type = THREE.UnsignedIntType;
  const depthTexture2 = new THREE.DepthTexture(safeW, safeH);
  depthTexture2.type = THREE.UnsignedIntType;

  const renderTarget = new THREE.WebGLRenderTarget(safeW, safeH, {
    type: rtType,
    depthBuffer: true,
    depthTexture: depthTexture1,
  });

  const composer = new EffectComposer(renderer, renderTarget);
  composer.renderTarget2.depthTexture = depthTexture2;

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  // Crisp crevice ambient occlusion applied BEFORE bloom so HDR lamps stay bright & un-darkened
  const aoPass = new ShaderPass(DepthAoShader);
  aoPass.uniforms.tDepth.value = null;
  aoPass.uniforms.uResolution.value.set(safeW, safeH);
  aoPass.uniforms.uCameraNear.value = camera.near;
  aoPass.uniforms.uCameraFar.value = camera.far;
  const origAoRender = aoPass.render.bind(aoPass);
  aoPass.render = (r, writeBuffer, readBuffer, deltaTime, maskActive) => {
    const srcDepth = readBuffer.depthTexture ?? null;
    if (!srcDepth || srcDepth === writeBuffer.depthTexture) {
      aoPass.uniforms.uAoStrength.value = 0;
      aoPass.uniforms.tDepth.value = null;
    } else {
      aoPass.uniforms.tDepth.value = srcDepth;
    }
    origAoRender(r, writeBuffer, readBuffer, deltaTime, maskActive);
    aoPass.uniforms.tDepth.value = null;
  };
  composer.addPass(aoPass);

  // Quarter-resolution high-threshold bloom: cuts 4K bloom fill-rate by 75% while keeping HDR lamps glowing softly.
  // Screens use toneMapped: false so they never cross the 1.90 threshold and never bloom.
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(1, Math.floor(safeW * 0.25)), Math.max(1, Math.floor(safeH * 0.25))),
    0.08,
    0.20,
    1.90
  );
  composer.addPass(bloomPass);

  const gradePass = new ShaderPass(CinematicGradeShader);
  composer.addPass(gradePass);

  // True morphological anti-aliasing (SMAA) in linear-sRGB before OutputPass (replaces blurry FXAA)
  const smaaPass = new SMAAPass();
  smaaPass.setSize(safeW, safeH);
  composer.addPass(smaaPass);

  // Single authoritative ACES Filmic tone mapping + linear->sRGB output pass
  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  // Subtle ringing-free adaptive sharpening in sRGB space for razor-sharp foliage, road texture & cockpit text
  const sharpenPass = new ShaderPass(SharpenShader);
  sharpenPass.uniforms.uResolution.value.set(safeW, safeH);
  sharpenPass.uniforms.uStrength.value = 0.28;
  composer.addPass(sharpenPass);

  const setPreset = (preset: GraphicsPreset) => {
    if (preset === 'low') {
      aoPass.uniforms.uSamples.value = 4;
      aoPass.uniforms.uAoStrength.value = 0.26;
      sharpenPass.uniforms.uStrength.value = 0.24;
    } else if (preset === 'medium') {
      aoPass.uniforms.uSamples.value = 6;
      aoPass.uniforms.uAoStrength.value = 0.34;
      sharpenPass.uniforms.uStrength.value = 0.28;
    } else {
      aoPass.uniforms.uSamples.value = 6;
      aoPass.uniforms.uAoStrength.value = 0.40;
      sharpenPass.uniforms.uStrength.value = 0.30;
    }
  };

  return {
    composer,
    aoPass,
    bloomPass,
    gradePass,
    smaaPass,
    outputPass,
    sharpenPass,
    setPreset,
    resize: (w: number, h: number, pr: number) => {
      const rw = Math.max(1, w);
      const rh = Math.max(1, h);
      const pw = Math.max(1, Math.round(rw * pr));
      const ph = Math.max(1, Math.round(rh * pr));
      composer.setPixelRatio(pr);
      composer.setSize(rw, rh);
      aoPass.uniforms.uResolution.value.set(pw, ph);
      bloomPass.resolution.set(Math.max(1, Math.floor(pw * 0.25)), Math.max(1, Math.floor(ph * 0.25)));
      smaaPass.setSize(pw, ph);
      sharpenPass.uniforms.uResolution.value.set(pw, ph);
    },
    update: (opts) => {
      aoPass.uniforms.uCameraNear.value = camera.near;
      aoPass.uniforms.uCameraFar.value = camera.far;
      bloomPass.enabled = opts.bloom;
      gradePass.uniforms.uTime.value = opts.time;
      gradePass.uniforms.uCockpitMask.value = opts.cockpitMode ? 1 : 0;
      gradePass.uniforms.uBlurAmount.value = opts.motionBlur && !opts.cockpitMode ? Math.min(1, opts.speedNorm) : 0;
      gradePass.uniforms.uHeatHaze.value = opts.heatHaze ? 1 : 0;
      gradePass.uniforms.uGodRayAmount.value = opts.godRays ? opts.sunVisible : 0;
      gradePass.uniforms.uSunUv.value.set(opts.sunScreenX, opts.sunScreenY);
    },
    render: () => {
      composer.render();
    },
    dispose: () => {
      depthTexture1.dispose();
      depthTexture2.dispose();
      renderTarget.dispose();
      composer.renderTarget2.dispose();
      aoPass.material.dispose();
      gradePass.material.dispose();
      sharpenPass.material.dispose();
      smaaPass.dispose();
      bloomPass.dispose();
      outputPass.dispose();
      composer.dispose();
    },
  };
}
