import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { LightingPreset } from '../store/gameStore';

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uMid;
  uniform vec3 uHorizon;
  uniform vec3 uGlow;
  uniform float uStarAmount;
  uniform float uTime;
  varying vec3 vWorldDir;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float h = clamp(dir.y, 0.0, 1.0);

    // Smooth vertical blue-hour / sunset / daytime gradient (zero muddy grey!)
    vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.28, h));
    col = mix(col, uZenith, smoothstep(0.18, 0.85, h));

    // Horizon atmospheric band glow toward the harbour sunset / Kowloon skyline
    float glowAz = pow(max(0.0, dot(normalize(vec2(dir.x, dir.z)), normalize(vec2(-0.35, -0.94)))), 2.5);
    col += uGlow * glowAz * exp(-h * 7.5) * 0.65;

    // Subtle wispy high-altitude clouds catching ambient twilight
    if (h > 0.02) {
      vec2 cuv = dir.xz / (h + 0.22) * 1.4 + vec2(uTime * 0.004, 0.0);
      float c = noise(cuv) * 0.6 + noise(cuv * 2.3) * 0.4;
      float cloudMask = smoothstep(0.54, 0.82, c) * smoothstep(0.02, 0.16, h) * (1.0 - smoothstep(0.55, 0.95, h));
      col = mix(col, uHorizon * 1.18 + uGlow * 0.22, cloudMask * 0.38);
    }

    // Crisp subtle night stars high above Victoria Harbour
    if (uStarAmount > 0.01 && h > 0.18) {
      vec2 suv = floor(dir.xz / (h + 0.1) * 130.0);
      float s = hash(suv);
      if (s > 0.996) {
        col += vec3(0.85, 0.92, 1.0) * (s - 0.996) * 240.0 * uStarAmount * smoothstep(0.18, 0.45, h);
      }
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

export class EnvironmentSystem {
  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private pmrem: THREE.PMREMGenerator;
  private skyMat: THREE.ShaderMaterial;
  private skyMesh: THREE.Mesh;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private rimLight: THREE.DirectionalLight;
  private fog: THREE.FogExp2;
  private hdrEnvRT: THREE.WebGLRenderTarget | null = null;
  private sunDir = new THREE.Vector3(-0.35, 0.28, -0.89).normalize();

  private lastKey = '';
  private timeSec = 0;
  public nightFactor = 0.88;
  public rainFactor = 0.0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();

    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uZenith: { value: new THREE.Color('#040c20') },
        uMid: { value: new THREE.Color('#0c2248') },
        uHorizon: { value: new THREE.Color('#2d3766') },
        uGlow: { value: new THREE.Color('#7a4b7d') },
        uStarAmount: { value: 0.9 },
        uTime: { value: 0 },
      },
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(2200, 32, 20), this.skyMat);
    scene.add(this.skyMesh);

    this.fog = new THREE.FogExp2('#0c1b33', 0.00105);
    scene.fog = this.fog;

    this.hemiLight = new THREE.HemisphereLight('#7bb3ff', '#1e2c45', 1.15);
    scene.add(this.hemiLight);

    // Shadow-casting key light
    this.sunLight = new THREE.DirectionalLight('#b9d8ff', 1.55);
    this.sunLight.position.set(-140, 120, -140);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 15;
    this.sunLight.shadow.camera.far = 480;
    const d = 135;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    // Warm Victoria Harbour skyline bounce rim light (makes Midnight Blue & Silver clearcoat sing!)
    this.rimLight = new THREE.DirectionalLight('#ffd199', 1.05);
    this.rimLight.position.set(160, 72, 110);
    scene.add(this.rimLight);

    this.applyPreset('bluehour', false);
  }

  /** Load real Poly Haven CC0 waterfront city HDRI for photographic PBR reflections! */
  async loadHdri(url: string): Promise<boolean> {
    try {
      const loader = new RGBELoader();
      const hdr = await loader.loadAsync(url);
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      const rt = this.pmrem.fromEquirectangular(hdr);
      this.hdrEnvRT?.dispose();
      this.hdrEnvRT = rt;
      this.scene.environment = rt.texture;
      (this.scene as unknown as { environmentIntensity?: number }).environmentIntensity = 0.36;
      hdr.dispose();
      return true;
    } catch {
      return false;
    }
  }

  public getSunDirection(): THREE.Vector3 {
    return this.sunDir;
  }

  private applyPreset(preset: LightingPreset, rain: boolean): void {
    const u = this.skyMat.uniforms;
    const envTarget = this.scene as unknown as { environmentIntensity?: number };

    if (preset === 'day') {
      u['uZenith'].value.set(rain ? '#3c4c63' : '#1d69c2');
      u['uMid'].value.set(rain ? '#5e7087' : '#58a6ed');
      u['uHorizon'].value.set(rain ? '#8c9eb5' : '#cce8ff');
      u['uGlow'].value.set(rain ? '#94a3b8' : '#fff5e0');
      u['uStarAmount'].value = 0.0;
      this.sunDir.set(0.45, 0.78, -0.43).normalize();
      this.sunLight.color.set(rain ? '#dbeafe' : '#fff8ed');
      this.sunLight.intensity = rain ? 1.0 : 1.75;
      this.hemiLight.color.set(rain ? '#cbd5e1' : '#e0f2fe');
      this.hemiLight.groundColor.set('#475569');
      this.hemiLight.intensity = 0.72;
      this.rimLight.intensity = 0.25;
      this.fog.color.set(rain ? '#6e8199' : '#b7d9f7');
      this.fog.density = rain ? 0.0014 : 0.00055;
      this.renderer.toneMappingExposure = 0.9;
      envTarget.environmentIntensity = 0.45;
    } else if (preset === 'sunset') {
      u['uZenith'].value.set('#14163d');
      u['uMid'].value.set('#5e2d6e');
      u['uHorizon'].value.set('#d97062');
      u['uGlow'].value.set('#ffb36b');
      u['uStarAmount'].value = 0.25;
      this.sunDir.set(-0.78, 0.16, -0.6).normalize();
      this.sunLight.color.set('#ffb078');
      this.sunLight.intensity = rain ? 0.9 : 1.35;
      this.hemiLight.color.set('#ffc9b8');
      this.hemiLight.groundColor.set('#2c2542');
      this.hemiLight.intensity = 0.65;
      this.rimLight.color.set('#7dd3fc');
      this.rimLight.intensity = 0.35;
      this.fog.color.set(rain ? '#312b48' : '#734a6e');
      this.fog.density = rain ? 0.0015 : 0.0008;
      this.renderer.toneMappingExposure = 0.92;
      envTarget.environmentIntensity = 0.42;
    } else {
      // Classic Hong Kong Blue Hour ("东方之珠" rich deep cobalt, ZERO washed-out blowout!)
      u['uZenith'].value.set('#040c20');
      u['uMid'].value.set('#0c2248');
      u['uHorizon'].value.set(rain ? '#14203b' : '#263868');
      u['uGlow'].value.set(rain ? '#2d3f66' : '#6c4982');
      u['uStarAmount'].value = rain ? 0.0 : 0.85;
      this.sunDir.set(-0.4, 0.22, -0.89).normalize();
      this.sunLight.color.set('#8abfff');
      this.sunLight.intensity = rain ? 0.55 : 0.72;
      this.hemiLight.color.set('#6ca8ff');
      this.hemiLight.groundColor.set('#1a2840');
      this.hemiLight.intensity = 0.58;
      this.rimLight.color.set('#ffd29d');
      this.rimLight.intensity = 0.34;
      this.fog.color.set('#0c1b33');
      this.fog.density = rain ? 0.00155 : 0.00105;
      this.renderer.toneMappingExposure = 0.88;
      envTarget.environmentIntensity = 0.36;
    }

    // If real HDRI hasn't loaded yet, bake procedural sky dome into PMREM immediately
    if (!this.hdrEnvRT) {
      const bakeScene = new THREE.Scene();
      const sClone = new THREE.Mesh(new THREE.SphereGeometry(40, 16, 12), this.skyMat);
      bakeScene.add(sClone);
      const rt = this.pmrem.fromScene(bakeScene, 0.04);
      this.scene.environment = rt.texture;
      sClone.geometry.dispose();
    }
  }

  update(dt: number, preset: LightingPreset, rainEnabled: boolean, focusPos: THREE.Vector3): void {
    this.timeSec += dt;
    this.skyMat.uniforms['uTime'].value = this.timeSec;
    this.skyMesh.position.copy(focusPos);

    const key = `${preset}_${rainEnabled}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.applyPreset(preset, rainEnabled);
    }

    const targetNight = preset === 'day' ? (rainEnabled ? 0.3 : 0.0) : preset === 'sunset' ? 0.55 : 1.0;
    const targetRain = rainEnabled ? 1.0 : 0.0;
    this.nightFactor = THREE.MathUtils.lerp(this.nightFactor, targetNight, Math.min(1, dt * 3));
    this.rainFactor = THREE.MathUtils.lerp(this.rainFactor, targetRain, Math.min(1, dt * 3));

    this.sunLight.position.set(
      focusPos.x + this.sunDir.x * 165,
      Math.max(55, focusPos.y + Math.abs(this.sunDir.y) * 145 + 60),
      focusPos.z + this.sunDir.z * 165
    );
    this.sunLight.target.position.copy(focusPos);
  }

  dispose(): void {
    this.hdrEnvRT?.dispose();
    this.pmrem.dispose();
    this.skyMesh.geometry.dispose();
    this.skyMat.dispose();
  }
}
