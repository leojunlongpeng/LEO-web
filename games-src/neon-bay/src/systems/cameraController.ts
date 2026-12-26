import * as THREE from 'three';
import { CameraMode } from '../store/gameStore';

export class CameraController {
  private camera: THREE.PerspectiveCamera;
  private smoothPos = new THREE.Vector3(-110, 3.0, -130);
  private smoothLook = new THREE.Vector3(-75, 2.2, -168);
  private orbitYaw = 0.68; // Wide 3/4 view across Phantom VIII -> open steel railings -> shimmering Victoria Harbour & Observation Wheel!
  private orbitPitch = 0.11;
  private walkYaw = -Math.PI * 0.5;
  private lastDragAt = performance.now() + 2600; // hold hero framing for first ~5s before easing behind car!
  private shakeAmp = 0;
  private currentFov = 58;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  public addOrbit(dx: number, dy: number, onFoot: boolean): void {
    if (onFoot) {
      this.walkYaw -= dx * 0.006;
    } else {
      this.orbitYaw -= dx * 0.0055;
      this.lastDragAt = performance.now();
    }
    this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.004, 0.05, 0.88);
  }

  public syncWalkYaw(heading: number): void {
    this.walkYaw = heading;
  }

  public getWalkYaw(): number {
    return this.walkYaw;
  }

  public triggerShake(amount: number): void {
    this.shakeAmp = Math.max(this.shakeAmp, Math.min(1.2, amount));
  }

  updateDriving(
    dt: number,
    carPos: THREE.Vector3,
    carQuat: THREE.Quaternion,
    heading: number,
    speedKmh: number,
    nitroActive: boolean,
    mode: CameraMode,
    isTall: boolean
  ): void {
    if (speedKmh > 6 || performance.now() - this.lastDragAt > 2400) {
      this.orbitYaw = THREE.MathUtils.lerp(this.orbitYaw, 0, Math.min(1, dt * 3.0));
      this.orbitPitch = THREE.MathUtils.lerp(this.orbitPitch, isTall ? 0.24 : 0.20, Math.min(1, dt * 2.2));
    }

    const targetFov = THREE.MathUtils.clamp(56 + (speedKmh / 240) * 12 + (nitroActive ? 6 : 0), 54, 74);
    this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, Math.min(1, dt * 6));
    if (Math.abs(this.camera.fov - this.currentFov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(carQuat).normalize();
    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();

    if (mode === 'hood') {
      desiredPos.copy(carPos).addScaledVector(fwd, isTall ? 2.8 : 1.0).add(new THREE.Vector3(0, isTall ? 2.4 : 1.25, 0));
      desiredLook.copy(carPos).addScaledVector(fwd, 28).add(new THREE.Vector3(0, isTall ? 2.0 : 0.9, 0));
      this.smoothPos.lerp(desiredPos, Math.min(1, dt * 22));
      this.smoothLook.lerp(desiredLook, Math.min(1, dt * 24));
    } else {
      const dist = isTall ? (mode === 'far' ? 18.5 : 14.2) : mode === 'far' ? 13.5 : 9.4;
      const height = isTall ? 6.2 : mode === 'far' ? 4.8 : 3.1;
      const yaw = heading + this.orbitYaw;
      desiredPos.set(
        carPos.x + Math.sin(yaw) * dist * Math.cos(this.orbitPitch),
        Math.max(1.4, carPos.y + height + Math.sin(this.orbitPitch) * dist * 0.52),
        carPos.z + Math.cos(yaw) * dist * Math.cos(this.orbitPitch)
      );
      desiredLook.set(carPos.x, carPos.y + (isTall ? 2.0 : 1.1), carPos.z).addScaledVector(fwd, 5.2);
      this.smoothPos.lerp(desiredPos, Math.min(1, dt * 8.5));
      this.smoothLook.lerp(desiredLook, Math.min(1, dt * 12));
    }
    this.applyWithShake(dt);
  }

  updateOnFoot(dt: number, playerPos: THREE.Vector3): void {
    const targetFov = 58;
    this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, Math.min(1, dt * 6));
    if (Math.abs(this.camera.fov - this.currentFov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    const dist = 5.4;
    const desiredPos = new THREE.Vector3(
      playerPos.x + Math.sin(this.walkYaw) * dist * Math.cos(this.orbitPitch),
      Math.max(1.2, playerPos.y + 1.45 + Math.sin(this.orbitPitch) * dist * 0.55),
      playerPos.z + Math.cos(this.walkYaw) * dist * Math.cos(this.orbitPitch)
    );
    const desiredLook = new THREE.Vector3(playerPos.x, playerPos.y + 0.95, playerPos.z);
    this.smoothPos.lerp(desiredPos, Math.min(1, dt * 10));
    this.smoothLook.lerp(desiredLook, Math.min(1, dt * 12));
    this.applyWithShake(dt);
  }

  private applyWithShake(dt: number): void {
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
