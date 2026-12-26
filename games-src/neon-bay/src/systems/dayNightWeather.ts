import * as THREE from 'three';
import { WeatherMode } from '../store/gameStore';

export class DayNightWeatherSystem {
  private scene: THREE.Scene;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private fog: THREE.FogExp2;
  private skyColor = new THREE.Color();
  private fogColor = new THREE.Color();

  public nightFactor = 0.25;
  public rainFactor = 0.0;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.fog = new THREE.FogExp2('#241638', 0.0014);
    scene.fog = this.fog;
    scene.background = new THREE.Color('#241638');

    this.hemiLight = new THREE.HemisphereLight('#a8dadc', '#2b1b3d', 0.85);
    scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#ffd6a5', 2.1);
    this.sunLight.position.set(160, 110, 90);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 480;
    const d = 140;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);
  }

  update(dt: number, timeOfDay: number, weather: WeatherMode, focusPos: THREE.Vector3): void {
    const targetRain = weather === 'rain' ? 1.0 : 0.0;
    this.rainFactor = THREE.MathUtils.lerp(this.rainFactor, targetRain, Math.min(1, dt * 2.5));

    // Compute sun arc (0 = midnight, 6 = dawn, 12 = noon, 18.5 = iconic pink-gold Vice-City sunset!)
    const sunAngle = ((timeOfDay - 6) / 24) * Math.PI * 2;
    const elev = Math.sin(sunAngle); // -1..1
    const isSunset = Math.abs(timeOfDay - 18.4) < 1.8 || Math.abs(timeOfDay - 6.2) < 1.3;

    // Smooth night factor (0 in full day, 1 at deep night)
    const rawNight = THREE.MathUtils.clamp((0.25 - elev) / 0.55, 0, 1);
    this.nightFactor = weather === 'rain' ? Math.max(rawNight, 0.72) : rawNight;

    // Follow player shadow frustum so shadows stay crisp across the entire 960m city!
    this.sunLight.position.set(
      focusPos.x + Math.cos(sunAngle) * 140,
      Math.max(40, elev * 160 + 50),
      focusPos.z + 85
    );
    this.sunLight.target.position.copy(focusPos);

    if (weather === 'rain') {
      this.skyColor.set('#0e172a');
      this.fogColor.set('#142038');
      this.sunLight.color.set('#94a3b8');
      this.sunLight.intensity = 1.05;
      this.hemiLight.color.set('#7dd3fc');
      this.hemiLight.groundColor.set('#334155');
      this.hemiLight.intensity = 1.15;
      this.fog.density = 0.0024;
    } else if (isSunset || weather === 'sunset') {
      // Iconic Vice-City coral-violet sunset palette
      const t = weather === 'sunset' ? 1 : THREE.MathUtils.clamp(1 - Math.abs(timeOfDay - 18.5) / 2, 0, 1);
      this.skyColor.set('#221542').lerp(new THREE.Color('#ff6b8b'), t * 0.48);
      this.fogColor.set('#341c4e').lerp(new THREE.Color('#c85a7c'), t * 0.36);
      this.sunLight.color.set('#ffb08e');
      this.sunLight.intensity = 2.05;
      this.hemiLight.color.set('#ffd1c1');
      this.hemiLight.groundColor.set('#47335c');
      this.hemiLight.intensity = 1.35;
      this.fog.density = 0.00135;
    } else if (this.nightFactor > 0.65) {
      this.skyColor.set('#070b1d');
      this.fogColor.set('#0d1530');
      this.sunLight.color.set('#93c5fd');
      this.sunLight.intensity = 0.95;
      this.hemiLight.color.set('#60a5fa');
      this.hemiLight.groundColor.set('#28334e');
      this.hemiLight.intensity = 1.05;
      this.fog.density = 0.0017;
    } else {
      // Crisp bright Miami coastal daytime
      this.skyColor.set('#38bdf8').lerp(new THREE.Color('#7dd3fc'), 0.45);
      this.fogColor.set('#93c5fd');
      this.sunLight.color.set('#fff7ed');
      this.sunLight.intensity = 2.4;
      this.hemiLight.color.set('#e0f2fe');
      this.hemiLight.groundColor.set('#475569');
      this.hemiLight.intensity = 1.1;
      this.fog.density = 0.00085;
    }

    (this.scene.background as THREE.Color).copy(this.skyColor);
    this.fog.color.copy(this.fogColor);
  }
}
