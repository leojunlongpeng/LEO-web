import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CombatEventType, GTAO_EXCLUDE_TAG } from './contracts.js';

const CinemaLensShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAberration: { value: 0 },
    uVignette: { value: 0.34 },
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
    uniform float uAberration;
    uniform float uVignette;
    varying vec2 vUv;

    float rand(vec2 co) {
      return fract(sin(dot(co.xy, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec2 dir = vUv - 0.5;
      float dist = length(dir);
      vec2 off = dir * uAberration * 0.012;
      float r = texture2D(tDiffuse, vUv + off).r;
      float g = texture2D(tDiffuse, vUv).g;
      float b = texture2D(tDiffuse, vUv - off).b;
      vec3 col = vec3(r, g, b);

      float vig = 1.0 - smoothstep(0.32, 0.92, dist) * uVignette;
      col *= vig;
      col += (rand(vUv + fract(uTime)) - 0.5) * 0.014;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export function createPostPipeline(renderer, scene, camera) {
  const width = window.innerWidth || 1280;
  const height = window.innerHeight || 720;

  let excludedObjects = [];
  let quality = 'ULTRA';
  let aberration = 0;

  // 4x MSAA HalfFloatType render target
  const rt = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    samples: 4,
  });
  const composer = new EffectComposer(renderer, rt);
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  let gtaoPass = null;
  try {
    gtaoPass = new GTAOPass(scene, camera, width, height);
    gtaoPass.output = GTAOPass.OUTPUT.Default;
    gtaoPass.blendIntensity = 0.62;
    gtaoPass.updateGtaoMaterial({
      radius: 0.32,
      distanceExponent: 1.4,
      thickness: 1.2,
      samples: 12,
      distanceFallOff: 0.85,
    });
    gtaoPass.updatePdMaterial({
      lumaPhi: 10,
      depthPhi: 2,
      normalPhi: 3,
      rings: 2,
      samples: 12,
    });

    // Patch E: hide transparent/excluded objects during GTAO pass
    const origRender = gtaoPass.render.bind(gtaoPass);
    gtaoPass.render = (...args) => {
      const saved = [];
      for (const obj of excludedObjects) {
        if (obj && obj.userData?.[GTAO_EXCLUDE_TAG]) {
          saved.push([obj, obj.visible]);
          obj.visible = false;
        }
      }
      try {
        origRender(...args);
      } finally {
        for (const [obj, vis] of saved) {
          obj.visible = vis;
        }
      }
    };
    composer.addPass(gtaoPass);
  } catch {
    gtaoPass = null;
  }

  const bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.35, 0.42, 1.08);
  composer.addPass(bloomPass);

  const lensPass = new ShaderPass(CinemaLensShader);
  composer.addPass(lensPass);

  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  function setSize(w, h) {
    composer.setSize(w, h);
    if (gtaoPass) gtaoPass.setSize(w, h);
    bloomPass.resolution.set(w, h);
  }

  function setQuality(level) {
    quality = level;
    if (gtaoPass) gtaoPass.enabled = level === 'ULTRA';
    bloomPass.enabled = level !== 'LOW';
  }

  function setGtaoExcludedObjects(list) {
    excludedObjects = Array.isArray(list) ? list : [];
  }

  function render(dt, snapshot) {
    lensPass.uniforms.uTime.value += dt;
    if (snapshot?.events?.length) {
      for (const ev of snapshot.events) {
        if (ev.type === CombatEventType.HIT_COUNTER) aberration = 1.0;
        else if (ev.type === CombatEventType.HIT_CLEAN && ev.who === 'player') aberration = 0.85;
      }
    }
    aberration = Math.max(0, aberration - dt * 5.2);
    lensPass.uniforms.uAberration.value = aberration;
    composer.render();
  }

  function dispose() {
    rt.dispose();
    composer.dispose();
  }

  return {
    render,
    setSize,
    setQuality,
    setGtaoExcludedObjects,
    dispose,
  };
}
