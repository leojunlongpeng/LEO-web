import * as THREE from 'three';
import { Water } from 'three/examples/jsm/objects/Water.js';
import { LightingPreset, QualityTier } from '../store/gameStore';

const WATER_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// Photorealistic Victoria Harbour GLSL Water Shader:
// Deep sapphire-blue sea (#041022 -> #0A2240) + animated dual-layer wave ripples
// + Fresnel twilight sky reflection + STRETCHED VERTICAL GOLDEN / CYAN / AMBER SKYLINE LIGHT TRAILS!
const WATER_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;
  uniform vec3 uSkyColor;
  uniform float uNightFactor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  varying vec3 vWorldPos;
  varying vec2 vUv;

  float waveHeight(vec2 p, float t) {
    float w = sin(p.x * 0.08 + t * 1.1) * cos(p.y * 0.14 + t * 0.85) * 0.45;
    w += sin(p.x * 0.21 - p.y * 0.16 + t * 1.65) * 0.28;
    w += cos(p.x * 0.42 + p.y * 0.38 - t * 2.1) * 0.15;
    w += sin(p.y * 0.85 + t * 2.6) * 0.10;
    return w;
  }

  float hash(float n) { return fract(sin(n) * 43758.5453123); }

  void main() {
    vec2 p = vWorldPos.xz;
    float eps = 0.55;
    float h0 = waveHeight(p, uTime);
    float hx = waveHeight(p + vec2(eps, 0.0), uTime);
    float hz = waveHeight(p + vec2(0.0, eps), uTime);
    vec3 N = normalize(vec3(h0 - hx, 2.2, h0 - hz));

    vec3 V = normalize(cameraPosition - vWorldPos);
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6);

    vec3 baseCol = mix(uDeepColor, uShallowColor, 0.5 + h0 * 0.35);
    vec3 col = mix(baseCol, uSkyColor, fresnel * 0.78);

    // Subtle crisp wave crest sheen
    vec3 moonDir = normalize(vec3(-0.35, 0.25, -0.9));
    vec3 H = normalize(moonDir + V);
    float spec = pow(max(dot(N, H), 0.0), 110.0);
    col += vec3(0.75, 0.88, 1.0) * spec * 0.65;

    // Signature Victoria Harbour stretched vertical city skyline light reflections!
    if (uNightFactor > 0.1) {
      float distortX = p.x + N.x * 16.0;
      float bandIdx = floor(distortX / 24.0);
      float bandCenter = (bandIdx + 0.5) * 24.0;
      float distToCol = abs(distortX - bandCenter);
      float h1 = hash(bandIdx * 1.37);
      float h2 = hash(bandIdx * 3.91);

      vec3 lightCol = vec3(1.0, 0.78, 0.42); // warm champagne gold
      if (h2 > 0.66) lightCol = vec3(0.28, 0.85, 1.0);       // neon cyan
      else if (h2 > 0.45) lightCol = vec3(1.0, 0.42, 0.58);  // harbour magenta/red
      else if (h2 > 0.28) lightCol = vec3(0.85, 0.94, 1.0);  // crisp cool white

      float rippleMod = smoothstep(0.05, 0.85, abs(sin(p.y * 0.34 + uTime * 2.2 + h1 * 6.28)));
      float width = 3.2 + h1 * 4.5;
      float trail = exp(-pow(distToCol / width, 2.0)) * rippleMod;
      float distFade = smoothstep(-168.0, -240.0, p.y) * smoothstep(-690.0, -340.0, p.y);
      col += lightCol * trail * distFade * (0.45 + fresnel * 1.35) * uNightFactor;

      // Extra golden sparkle glint across the central harbour channel
      float glint = pow(max(0.0, sin(p.x * 0.65 + N.z * 8.0 + uTime * 2.8) * cos(p.y * 0.52 - uTime * 1.9)), 14.0);
      col += vec3(1.0, 0.84, 0.55) * glint * 0.55 * uNightFactor;
    }

    // Distance harbour mist fog matching scene FogExp2
    float dist = length(cameraPosition - vWorldPos);
    float fogFactor = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
    col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(col, 1.0);
  }
`;

function createWaterNormalTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const h = (x: number, y: number) => {
    const u = (x / size) * Math.PI * 2;
    const v = (y / size) * Math.PI * 2;
    return (
      Math.sin(u * 2 + Math.cos(v * 3)) * 0.4 +
      Math.cos(v * 4 - Math.sin(u * 5)) * 0.3 +
      Math.sin(u * 9 + v * 7) * 0.18 +
      Math.cos(u * 14 - v * 12) * 0.12
    );
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h((x + 1) % size, y) - h((x - 1 + size) % size, y)) * 1.6;
      const dy = (h(x, (y + 1) % size) - h(x, (y - 1 + size) % size)) * 1.6;
      const len = Math.hypot(dx, dy, 1.0);
      const idx = (y * size + x) * 4;
      d[idx] = Math.round(((dx / len) * 0.5 + 0.5) * 255);
      d[idx + 1] = Math.round(((dy / len) * 0.5 + 0.5) * 255);
      d[idx + 2] = Math.round(((1.0 / len) * 0.5 + 0.5) * 255);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

export class HarbourWaterSystem {
  public group = new THREE.Group();
  private geo: THREE.PlaneGeometry;
  private shaderMat: THREE.ShaderMaterial;
  private fastWater: THREE.Mesh;
  private ultraWater: Water | null = null;
  private normalMap: THREE.CanvasTexture;
  private currentQuality: QualityTier = 'balanced';

  constructor() {
    this.geo = new THREE.PlaneGeometry(2400, 620, 1, 1);
    this.normalMap = createWaterNormalTexture();

    this.shaderMat = new THREE.ShaderMaterial({
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uDeepColor: { value: new THREE.Color('#041022') },
        uShallowColor: { value: new THREE.Color('#0a2240') },
        uSkyColor: { value: new THREE.Color('#1d3560') },
        uNightFactor: { value: 1.0 },
        uFogColor: { value: new THREE.Color('#0c1b33') },
        uFogDensity: { value: 0.00105 },
      },
    });
    this.fastWater = new THREE.Mesh(this.geo, this.shaderMat);
    this.fastWater.rotation.x = -Math.PI / 2;
    this.fastWater.position.set(0, -1.3, -460);
    this.group.add(this.fastWater);
  }

  private ensureUltraWater(): Water {
    if (!this.ultraWater) {
      this.ultraWater = new Water(this.geo, {
        textureWidth: 512,
        textureHeight: 512,
        waterNormals: this.normalMap,
        sunDirection: new THREE.Vector3(-0.35, 0.25, -0.9),
        sunColor: 0xffd2a0,
        waterColor: 0x051830,
        distortionScale: 2.8,
        fog: true,
      });
      this.ultraWater.rotation.x = -Math.PI / 2;
      this.ultraWater.position.set(0, -1.3, -460);
      this.group.add(this.ultraWater);
    }
    return this.ultraWater;
  }

  update(dt: number, quality: QualityTier, preset: LightingPreset, sunDir: THREE.Vector3): void {
    const u = this.shaderMat.uniforms;
    u['uTime'].value += dt;

    if (quality !== this.currentQuality) {
      this.currentQuality = quality;
      if (quality === 'ultra') {
        const uw = this.ensureUltraWater();
        uw.visible = true;
        this.fastWater.visible = false;
      } else {
        if (this.ultraWater) this.ultraWater.visible = false;
        this.fastWater.visible = true;
      }
    }

    if (preset === 'day') {
      u['uDeepColor'].value.set('#083b63');
      u['uShallowColor'].value.set('#0f638a');
      u['uSkyColor'].value.set('#8ec5f5');
      u['uNightFactor'].value = 0.0;
      u['uFogColor'].value.set('#b7d9f7');
      u['uFogDensity'].value = 0.00055;
    } else if (preset === 'sunset') {
      u['uDeepColor'].value.set('#0b1630');
      u['uShallowColor'].value.set('#223054');
      u['uSkyColor'].value.set('#cf7268');
      u['uNightFactor'].value = 0.72;
      u['uFogColor'].value.set('#734a6e');
      u['uFogDensity'].value = 0.0008;
    } else {
      u['uDeepColor'].value.set('#041022');
      u['uShallowColor'].value.set('#0a2240');
      u['uSkyColor'].value.set('#1f3768');
      u['uNightFactor'].value = 1.0;
      u['uFogColor'].value.set('#0c1b33');
      u['uFogDensity'].value = 0.00105;
    }

    if (quality === 'ultra' && this.ultraWater) {
      const uu = this.ultraWater.material.uniforms;
      uu['time'].value += dt * 0.6;
      uu['sunDirection'].value.copy(sunDir).normalize();
      uu['waterColor'].value.set(preset === 'day' ? 0x0b4c73 : 0x041226);
      uu['sunColor'].value.set(preset === 'day' ? 0xffffff : preset === 'sunset' ? 0xffaa70 : 0x7cb8ff);
    }
  }

  dispose(): void {
    this.ultraWater?.material.dispose();
    this.shaderMat.dispose();
    this.geo.dispose();
    this.normalMap.dispose();
  }
}
