import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import type { GraphicsPreset } from './settings';

export interface PostProcessingRig {
  composer: EffectComposer;
  aoPass: ShaderPass;
  bloomPass: UnrealBloomPass;
  gradePass: ShaderPass;
  outputPass: OutputPass;
  fxaaPass: ShaderPass;
  setPreset: (preset: GraphicsPreset) => void;
  resize: (width: number, height: number, pixelRatio: number) => void;
  update: (opts: {
    time: number;
    bloom: boolean;
    godRays: boolean;
    motionBlur: boolean;
    heatHaze: boolean;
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
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uCameraNear: { value: 0.12 },
    uCameraFar: { value: 1200.0 },
    uAoStrength: { value: 0.42 },
    uSamples: { value: 8 },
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
      // Do not darken sky or ultra-distant haze
      if (rawD >= 0.9994 || uAoStrength <= 0.001) {
        gl_FragColor = baseCol;
        return;
      }

      float centerZ = linearViewDepth(rawD);
      if (centerZ > 110.0) {
        gl_FragColor = baseCol;
        return;
      }

      // Fade AO gracefully with distance so far hills stay crisp and airy
      float distFade = 1.0 - smoothstep(28.0, 105.0, centerZ);
      float radiusPx = clamp(24.0 / max(1.0, centerZ * 0.45), 3.0, 12.0);
      vec2 texel = radiusPx / max(vec2(1.0), uResolution);

      // 8-direction Poisson-like disk offsets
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
        // Tight contact range: closer occluder inside 0.05m..1.8m darkens crevice; ignore huge sky/tree jumps & grazing noise
        float rangeMask = smoothstep(0.05, 0.18, dz) * (1.0 - smoothstep(0.55, 1.8, dz));
        // Ignore background sky pixels completely
        rangeMask *= step(sd, 0.9992);
        occ += rangeMask;
        weightSum += 1.0;
      }

      float ao = 1.0 - (occ / weightSum) * uAoStrength * distFade;
      ao = clamp(ao, 0.78, 1.0);
      // Do not crush emissive HDR lamp pixels
      float lum = dot(baseCol.rgb, vec3(0.299, 0.587, 0.114));
      float emissiveKeep = smoothstep(1.15, 2.0, lum);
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
    uniform vec2 uSunUv;
    varying vec2 vUv;

    void main() {
      vec2 uv = vUv;

      // Gentle, low-frequency warm horizon air shimmer (never strobes distant foliage)
      if (uHeatHaze > 0.001) {
        float hazeBand = smoothstep(0.66, 0.50, uv.y) * smoothstep(0.38, 0.52, uv.y);
        float ripple = sin(uv.y * 42.0 - uTime * 3.8 + uv.x * 12.0) * 0.00018;
        uv.x += ripple * hazeBand * uHeatHaze;
      }

      vec3 col = texture2D(tDiffuse, uv).rgb;

      // Very subtle speed-based radial motion blur at outer screen edges only
      if (uBlurAmount > 0.002) {
        vec2 dir = uv - vec2(0.5, 0.48);
        float edge = clamp(length(dir) * 1.4, 0.0, 1.0);
        vec2 stepUv = dir * (uBlurAmount * 0.011 * edge * edge);
        vec3 acc = col * 0.48;
        acc += texture2D(tDiffuse, uv - stepUv * 1.0).rgb * 0.24;
        acc += texture2D(tDiffuse, uv - stepUv * 2.0).rgb * 0.16;
        acc += texture2D(tDiffuse, uv - stepUv * 3.0).rgb * 0.12;
        col = acc;
      }

      // Thin, distant screen-space god-ray scatter strictly from bright sun pixels (clamped to prevent edge flashing)
      if (uGodRayAmount > 0.001) {
        vec2 rayDelta = (uSunUv - uv) * 0.042;
        vec2 sampleUv = uv;
        float glow = 0.0;
        for (int i = 0; i < 6; i++) {
          sampleUv += rayDelta;
          vec3 s = texture2D(tDiffuse, clamp(sampleUv, 0.0, 1.0)).rgb;
          float lum = min(dot(s, vec3(0.299, 0.587, 0.114)), 2.2);
          glow += smoothstep(1.02, 1.75, lum) * (1.0 - float(i) / 6.0);
        }
        col += vec3(1.0, 0.89, 0.68) * glow * 0.011 * uGodRayAmount;
      }

      // Gentle linear-space contrast around 18% mid-grey (strictly positive base avoids GLSL pow(0.0, y) NaN!)
      col = clamp(col, vec3(1e-5), vec3(32.0));
      col = pow(col / 0.18, vec3(1.06)) * 0.18;

      // Subtle optical edge vignette
      float vig = 1.0 - smoothstep(0.68, 1.32, length((uv - 0.5) * vec2(1.08, 1.04)));
      col *= mix(0.93, 1.0, vig);

      gl_FragColor = vec4(col, 1.0);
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

  // Separate DepthTextures on ping-pong targets prevent WebGL framebuffer/texture feedback loops!
  // (EffectComposer clones renderTarget1 -> renderTarget2 and shares depthTexture by reference if left alone.)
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
      // Safety guard: never allow a depth texture feedback loop
      aoPass.uniforms.uAoStrength.value = 0;
      aoPass.uniforms.tDepth.value = null;
    } else {
      aoPass.uniforms.tDepth.value = srcDepth;
    }
    origAoRender(r, writeBuffer, readBuffer, deltaTime, maskActive);
    aoPass.uniforms.tDepth.value = null;
  };
  composer.addPass(aoPass);

  // Subtle high-threshold bloom strictly so ONLY HDR headlight bulbs & tail lights glow
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(1, Math.floor(safeW * 0.5)), Math.max(1, Math.floor(safeH * 0.5))),
    0.09,
    0.22,
    1.85
  );
  composer.addPass(bloomPass);

  const gradePass = new ShaderPass(CinematicGradeShader);
  composer.addPass(gradePass);

  // Single authoritative ACES Filmic tone mapping + linear->sRGB output pass
  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  // Fast perceptual FXAA pass in sRGB space to eliminate foliage & road-edge shimmering
  const fxaaPass = new ShaderPass(FXAAShader);
  const initPr = renderer.getPixelRatio();
  fxaaPass.material.uniforms['resolution'].value.set(1 / (safeW * initPr), 1 / (safeH * initPr));
  composer.addPass(fxaaPass);

  const setPreset = (preset: GraphicsPreset) => {
    if (preset === 'low') {
      aoPass.uniforms.uSamples.value = 4;
      aoPass.uniforms.uAoStrength.value = 0.28;
    } else if (preset === 'medium') {
      aoPass.uniforms.uSamples.value = 6;
      aoPass.uniforms.uAoStrength.value = 0.36;
    } else {
      aoPass.uniforms.uSamples.value = 8;
      aoPass.uniforms.uAoStrength.value = 0.44;
    }
  };

  return {
    composer,
    aoPass,
    bloomPass,
    gradePass,
    outputPass,
    fxaaPass,
    setPreset,
    resize: (w: number, h: number, pr: number) => {
      const rw = Math.max(1, w);
      const rh = Math.max(1, h);
      composer.setPixelRatio(pr);
      composer.setSize(rw, rh);
      aoPass.uniforms.uResolution.value.set(rw * pr, rh * pr);
      bloomPass.resolution.set(Math.max(1, Math.floor(rw * 0.5)), Math.max(1, Math.floor(rh * 0.5)));
      fxaaPass.material.uniforms['resolution'].value.set(1 / (rw * pr), 1 / (rh * pr));
    },
    update: (opts) => {
      aoPass.uniforms.uCameraNear.value = camera.near;
      aoPass.uniforms.uCameraFar.value = camera.far;
      bloomPass.enabled = opts.bloom;
      gradePass.uniforms.uTime.value = opts.time;
      gradePass.uniforms.uBlurAmount.value = opts.motionBlur ? Math.min(1, opts.speedNorm) : 0;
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
      fxaaPass.material.dispose();
      bloomPass.dispose();
      outputPass.dispose();
      composer.dispose();
    },
  };
}
