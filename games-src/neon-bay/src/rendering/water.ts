import * as THREE from 'three';
import { Water } from 'three/examples/jsm/objects/Water.js';
import { LightingPreset, QualityTier } from '../store/gameStore';

function createWaterNormalTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  // Seamless tileable multi-octave wave height -> tangent normal map
  const h = (x: number, y: number) => {
    const u = (x / size) * Math.PI * 2;
    const v = (y / size) * Math.PI * 2;
    return (
      Math.sin(u * 2 + Math.cos(v * 3)) * 0.4 +
      Math.cos(v * 4 - Math.sin(u * 5)) * 0.3 +
      Math.sin(u * 8 + v * 6) * 0.18 +
      Math.cos(u * 13 - v * 11) * 0.12
    );
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h((x + 1) % size, y) - h((x - 1 + size) % size, y)) * 1.4;
      const dy = (h(x, (y + 1) % size) - h(x, (y - 1 + size) % size)) * 1.4;
      const dz = 1.0;
      const len = Math.hypot(dx, dy, dz);
      const idx = (y * size + x) * 4;
      d[idx] = Math.round(((dx / len) * 0.5 + 0.5) * 255);
      d[idx + 1] = Math.round(((dy / len) * 0.5 + 0.5) * 255);
      d[idx + 2] = Math.round(((dz / len) * 0.5 + 0.5) * 255);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 6);
  return tex;
}

export class HarbourWaterSystem {
  public group = new THREE.Group();
  private normalMap: THREE.CanvasTexture;
  private fastWater: THREE.Mesh;
  private fastMat: THREE.MeshStandardMaterial;
  private ultraWater: Water | null = null;
  private geo: THREE.PlaneGeometry;
  private currentQuality: QualityTier = 'balanced';

  constructor() {
    this.normalMap = createWaterNormalTexture();
    // Victoria Harbour spans north of Central Waterfront (z = -168..-620)
    this.geo = new THREE.PlaneGeometry(1800, 520, 1, 1);

    this.fastMat = new THREE.MeshStandardMaterial({
      color: '#0a334e',
      emissive: '#081f38',
      emissiveIntensity: 0.25,
      normalMap: this.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.14,
      metalness: 0.86,
      envMapIntensity: 1.5,
    });
    this.fastWater = new THREE.Mesh(this.geo, this.fastMat);
    this.fastWater.rotation.x = -Math.PI / 2;
    this.fastWater.position.set(0, -1.3, -420);
    this.group.add(this.fastWater);
  }

  private ensureUltraWater(): Water {
    if (!this.ultraWater) {
      this.ultraWater = new Water(this.geo, {
        textureWidth: 512,
        textureHeight: 512,
        waterNormals: this.normalMap,
        sunDirection: new THREE.Vector3(-0.3, 0.25, -0.9),
        sunColor: 0xffd2a0,
        waterColor: 0x06253c,
        distortionScale: 2.2,
        fog: true,
      });
      this.ultraWater.rotation.x = -Math.PI / 2;
      this.ultraWater.position.set(0, -1.3, -420);
      this.group.add(this.ultraWater);
    }
    return this.ultraWater;
  }

  update(dt: number, quality: QualityTier, preset: LightingPreset, sunDir: THREE.Vector3): void {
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

    this.normalMap.offset.x = (this.normalMap.offset.x + dt * 0.018) % 1;
    this.normalMap.offset.y = (this.normalMap.offset.y + dt * 0.011) % 1;

    if (quality === 'ultra' && this.ultraWater) {
      const uniforms = this.ultraWater.material.uniforms;
      uniforms['time'].value += dt * 0.55;
      uniforms['sunDirection'].value.copy(sunDir).normalize();
      uniforms['waterColor'].value.set(
        preset === 'day' ? 0x0c4a6e : preset === 'sunset' ? 0x1e2b45 : 0x051d36
      );
      uniforms['sunColor'].value.set(
        preset === 'day' ? 0xffffff : preset === 'sunset' ? 0xffa873 : 0x8cc2ff
      );
    } else {
      this.fastMat.color.set(
        preset === 'day' ? '#0e527a' : preset === 'sunset' ? '#1c2f4f' : '#06203a'
      );
      this.fastMat.emissive.set(
        preset === 'day' ? '#072a42' : preset === 'sunset' ? '#2c1c36' : '#061a33'
      );
      this.fastMat.emissiveIntensity = preset === 'bluehour' ? 0.35 : 0.22;
    }
  }

  dispose(): void {
    this.ultraWater?.material.dispose();
    this.fastMat.dispose();
    this.geo.dispose();
    this.normalMap.dispose();
  }
}
