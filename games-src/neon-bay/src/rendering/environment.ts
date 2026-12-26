import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { LightingPreset } from '../store/gameStore';

export class EnvironmentSystem {
  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private pmrem: THREE.PMREMGenerator;
  private sky: Sky;
  private skyUniforms: Record<string, THREE.IUniform>;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private rimLight: THREE.DirectionalLight;
  private fog: THREE.FogExp2;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private sunDir = new THREE.Vector3();

  private lastKey = '';
  public nightFactor = 0.72;
  public rainFactor = 0.0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();

    this.sky = new Sky();
    this.sky.scale.setScalar(2600);
    this.skyUniforms = this.sky.material.uniforms;
    scene.add(this.sky);

    this.fog = new THREE.FogExp2('#152442', 0.00072);
    scene.fog = this.fog;

    this.hemiLight = new THREE.HemisphereLight('#8ec5ff', '#2c364c', 1.25);
    scene.add(this.hemiLight);

    // Primary shadow-casting sunlight/moonlight
    this.sunLight = new THREE.DirectionalLight('#ffd7a8', 1.85);
    this.sunLight.position.set(-140, 110, -160);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 15;
    this.sunLight.shadow.camera.far = 480;
    const d = 130;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.00045;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    // Subtle cool harbour rim light so Rolls-Royce Midnight Blue & Silver pop crisply
    this.rimLight = new THREE.DirectionalLight('#7dd3fc', 0.85);
    this.rimLight.position.set(140, 75, 110);
    scene.add(this.rimLight);

    this.applyPreset('bluehour', false);
  }

  public getSunDirection(): THREE.Vector3 {
    return this.sunDir;
  }

  private applyPreset(preset: LightingPreset, rain: boolean): void {
    const u = this.skyUniforms;
    let elevDeg = 3.5;
    let azimDeg = 165;

    if (preset === 'day') {
      u['turbidity'].value = rain ? 14 : 3.2;
      u['rayleigh'].value = rain ? 1.0 : 1.5;
      u['mieCoefficient'].value = 0.004;
      u['mieDirectionalG'].value = 0.8;
      elevDeg = rain ? 34 : 48;
      azimDeg = 148;
      this.sunLight.color.set(rain ? '#cbd5e1' : '#fff7ed');
      this.sunLight.intensity = rain ? 1.35 : 2.95;
      this.hemiLight.color.set(rain ? '#94a3b8' : '#e0f2fe');
      this.hemiLight.groundColor.set(rain ? '#334155' : '#475569');
      this.hemiLight.intensity = rain ? 1.15 : 1.25;
      this.rimLight.intensity = rain ? 0.5 : 0.45;
      this.fog.color.set(rain ? '#64748b' : '#b8d9f8');
      this.fog.density = rain ? 0.00145 : 0.00052;
      this.renderer.toneMappingExposure = rain ? 0.96 : 1.05;
    } else if (preset === 'sunset') {
      u['turbidity'].value = rain ? 16 : 9.5;
      u['rayleigh'].value = 3.4;
      u['mieCoefficient'].value = 0.012;
      u['mieDirectionalG'].value = 0.84;
      elevDeg = 3.8;
      azimDeg = 248; // Warm golden sunset glow over western Victoria Harbour
      this.sunLight.color.set('#ffaa75');
      this.sunLight.intensity = rain ? 1.3 : 2.45;
      this.hemiLight.color.set('#ffd2b8');
      this.hemiLight.groundColor.set('#3d2c4a');
      this.hemiLight.intensity = rain ? 1.05 : 1.18;
      this.rimLight.color.set('#93c5fd');
      this.rimLight.intensity = 0.72;
      this.fog.color.set(rain ? '#3d3048' : '#b87a82');
      this.fog.density = rain ? 0.0016 : 0.00068;
      this.renderer.toneMappingExposure = 1.02;
    } else {
      // Blue Hour Victoria Harbour ("东方之珠夜景")
      u['turbidity'].value = 10;
      u['rayleigh'].value = 2.1;
      u['mieCoefficient'].value = 0.008;
      u['mieDirectionalG'].value = 0.78;
      elevDeg = -2.2;
      azimDeg = 215;
      this.sunLight.color.set('#9bc9ff');
      this.sunLight.intensity = rain ? 1.05 : 1.35;
      this.hemiLight.color.set('#7aaeff');
      this.hemiLight.groundColor.set('#28334d');
      this.hemiLight.intensity = rain ? 1.15 : 1.28;
      this.rimLight.color.set('#ffd29d');
      this.rimLight.intensity = 0.92;
      this.fog.color.set(rain ? '#10192e' : '#122242');
      this.fog.density = rain ? 0.00165 : 0.00072;
      this.renderer.toneMappingExposure = 1.08;
    }

    const phi = THREE.MathUtils.degToRad(90 - elevDeg);
    const theta = THREE.MathUtils.degToRad(azimDeg);
    this.sunDir.setFromSphericalCoords(1, phi, theta);
    u['sunPosition'].value.copy(this.sunDir);

    // Bake realistic HDR cube environment map from Sky shader for PBR clearcoat & glass reflections!
    const bakeScene = new THREE.Scene();
    const skyClone = new Sky();
    skyClone.scale.setScalar(100);
    Object.keys(u).forEach((k) => {
      skyClone.material.uniforms[k].value = u[k].value;
    });
    bakeScene.add(skyClone);
    if (preset === 'bluehour') {
      // Add subtle warm harbour bounce hemisphere inside bake so car paint mirrors HK city lights!
      const glow = new THREE.Mesh(
        new THREE.CylinderGeometry(80, 80, 12, 24, 1, true),
        new THREE.MeshBasicMaterial({ color: '#ffcf91', side: THREE.BackSide, transparent: true, opacity: 0.28 })
      );
      glow.position.y = 4;
      bakeScene.add(glow);
    }

    const prevEnv = this.envRT;
    this.envRT = this.pmrem.fromScene(bakeScene, 0.03);
    this.scene.environment = this.envRT.texture;
    if (prevEnv) prevEnv.dispose();
    skyClone.geometry.dispose();
    skyClone.material.dispose();
  }

  update(dt: number, preset: LightingPreset, rainEnabled: boolean, focusPos: THREE.Vector3): void {
    const key = `${preset}_${rainEnabled}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.applyPreset(preset, rainEnabled);
    }

    const targetNight = preset === 'day' ? (rainEnabled ? 0.32 : 0.0) : preset === 'sunset' ? 0.48 : 0.92;
    const targetRain = rainEnabled ? 1.0 : 0.0;
    this.nightFactor = THREE.MathUtils.lerp(this.nightFactor, targetNight, Math.min(1, dt * 3));
    this.rainFactor = THREE.MathUtils.lerp(this.rainFactor, targetRain, Math.min(1, dt * 3));

    // Keep shadow frustum locked tightly around player
    this.sunLight.position.set(
      focusPos.x + this.sunDir.x * 160,
      Math.max(45, focusPos.y + Math.abs(this.sunDir.y) * 140 + 60),
      focusPos.z + this.sunDir.z * 160
    );
    this.sunLight.target.position.copy(focusPos);
  }

  dispose(): void {
    this.envRT?.dispose();
    this.pmrem.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
  }
}
