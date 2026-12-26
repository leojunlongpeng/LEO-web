import * as THREE from 'three';
import { CameraMode } from '../store/gameStore';

export class CameraController {
  private camera: THREE.PerspectiveCamera;
  private smoothPos = new THREE.Vector3(0, 6, 152);
  private smoothLook = new THREE.Vector3(0, 1.5, 136);
  private orbitYaw = 0;
  private orbitPitch = 0.24;
  private lastDragAt = 0;
  private shakeAmp = 0;
  private currentFov = 60;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  addOrbit(dx: number, dy: number): void {
    this.orbitYaw -= dx * 0.0055;
    this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.004, 0.06, 0.95);
    this.lastDragAt = performance.now();
  }

  triggerShake(amount: number): void {
    this.shakeAmp = Math.max(this.shakeAmp, Math.min(1.4, amount));
  }

  update(
    dt: number,
    carPos: THREE.Vector3,
    carQuat: THREE.Quaternion,
    heading: number,
    speedKmh: number,
    nitroActive: boolean,
    mode: CameraMode
  ): void {
    // Auto-recenter mouse orbit gently after 2.2s idle
    if (performance.now() - this.lastDragAt > 2200) {
      this.orbitYaw = THREE.MathUtils.lerp(this.orbitYaw, 0, Math.min(1, dt * 3.0));
      this.orbitPitch = THREE.MathUtils.lerp(this.orbitPitch, 0.24, Math.min(1, dt * 2.2));
    }

    // Dynamic GTA speed/nitro FOV kick (60 -> 78 deg)
    const targetFov = THREE.MathUtils.clamp(60 + (speedKmh / 240) * 12 + (nitroActive ? 7 : 0), 58, 79);
    this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, Math.min(1, dt * 6));
    if (Math.abs(this.camera.fov - this.currentFov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(carQuat).normalize();
    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();

    if (mode === 'hood') {
      desiredPos.copy(carPos).addScaledVector(forward, 0.9).add(new THREE.Vector3(0, 1.15, 0));
      desiredLook.copy(carPos).addScaledVector(forward, 24).add(new THREE.Vector3(0, 0.85, 0));
      this.smoothPos.lerp(desiredPos, Math.min(1, dt * 22));
      this.smoothLook.lerp(desiredLook, Math.min(1, dt * 24));
    } else {
      const dist = mode === 'far' ? 12.8 : 8.6;
      const height = mode === 'far' ? 4.8 : 3.2;
      const totalYaw = heading + this.orbitYaw;
      desiredPos.set(
        carPos.x + Math.sin(totalYaw) * dist * Math.cos(this.orbitPitch),
        Math.max(1.4, carPos.y + height + Math.sin(this.orbitPitch) * dist * 0.55),
        carPos.z + Math.cos(totalYaw) * dist * Math.cos(this.orbitPitch)
      );
      desiredLook.set(carPos.x, carPos.y + 1.15, carPos.z).addScaledVector(forward, 4.2);
      const posRate = Math.min(1, dt * 8.5);
      const lookRate = Math.min(1, dt * 12);
      this.smoothPos.lerp(desiredPos, posRate);
      this.smoothLook.lerp(desiredLook, lookRate);
    }

    // Screen shake decay
    let sx = 0;
    let sy = 0;
    if (this.shakeAmp > 0.01) {
      sx = (Math.random() - 0.5) * this.shakeAmp;
      sy = (Math.random() - 0.5) * this.shakeAmp;
      this.shakeAmp *= Math.pow(0.05, dt);
    } else {
      this.shakeAmp = 0;
    }

    this.camera.position.set(this.smoothPos.x + sx, this.smoothPos.y + sy, this.smoothPos.z);
    this.camera.lookAt(this.smoothLook);
  }
}
