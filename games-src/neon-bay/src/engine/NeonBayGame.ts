import * as THREE from 'three';
import { createPhysicsWorld, PhysicsContext } from '../physics/physicsWorld';
import { RaycastVehicleController } from '../physics/raycastVehicle';
import { DestructibleManager } from '../physics/destructibles';
import { createProceduralTextures, ProceduralTexturePack } from '../world/textures';
import { buildCityWorld, CityWorldRefs } from '../world/cityBuilder';
import {
  getDistrictAt,
  PAINT_SWATCHES,
  PAY_N_SPRAYS,
  VehiclePresetId,
} from '../world/cityConfig';
import { VehicleMeshRig } from '../entities/vehicleMesh';
import { ParticleSystem } from '../entities/particles';
import { DayNightWeatherSystem } from '../systems/dayNightWeather';
import { CameraController } from '../systems/cameraController';
import { ProceduralAudioEngine } from '../systems/audioEngine';
import { MinimapSnapshot, useGameStore } from '../store/gameStore';

export class NeonBayGame {
  private container: HTMLElement;
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private physics!: PhysicsContext;
  private tex!: ProceduralTexturePack;
  private city!: CityWorldRefs;
  private vehicle!: RaycastVehicleController;
  private vehicleRig!: VehicleMeshRig;
  private destructibles!: DestructibleManager;
  private particles!: ParticleSystem;
  private dayNight!: DayNightWeatherSystem;
  private camCtrl!: CameraController;
  private audio = new ProceduralAudioEngine();

  private keys = new Set<string>();
  private rafId = 0;
  private lastTs = 0;
  private accumulator = 0;
  private disposed = false;
  private elapsedSec = 0;
  private uiTick = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private lastSprayAt = 0;
  private skidEmitAcc = 0;
  private hydrantEmitAcc = 0;

  private isDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private touchControls = { throttle: 0, steer: 0, handbrake: false, nitro: false };

  public minimapRef: MinimapSnapshot = { x: 0, z: 140, heading: 0, speedKmh: 0 };

  constructor(container: HTMLElement) {
    this.container = container;
  }

  async init(): Promise<void> {
    const store = useGameStore.getState();
    store.setReady(false, '正在构建 960m 霓虹海岸城市…');

    this.scene = new THREE.Scene();
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;

    this.camera = new THREE.PerspectiveCamera(60, w / h, 0.3, 1400);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.container.innerHTML = '';
    this.container.appendChild(this.renderer.domElement);

    this.tex = createProceduralTextures();
    this.city = buildCityWorld(this.tex);
    this.scene.add(this.city.group);

    this.dayNight = new DayNightWeatherSystem(this.scene);
    this.camCtrl = new CameraController(this.camera);

    store.setReady(false, '正在加载 Rapier3D WASM 刚体物理引擎…');
    this.physics = await createPhysicsWorld();
    if (this.disposed) {
      this.physics.dispose();
      this.tex.dispose();
      this.city.dispose();
      this.renderer.dispose();
      return;
    }

    this.destructibles = new DestructibleManager(this.physics.rapier, this.physics.world);
    this.scene.add(this.destructibles.group);

    this.particles = new ParticleSystem();
    this.scene.add(this.particles.group);

    const initPreset = store.vehiclePreset;
    this.vehicle = new RaycastVehicleController(this.physics.rapier, this.physics.world, initPreset);
    this.vehicleRig = new VehicleMeshRig(initPreset, store.vehicleColor);
    this.scene.add(this.vehicleRig.root);

    this.bindEvents();
    this.lastTs = performance.now();

    store.setReady(true, '');
    store.pushToast('欢迎来到 霓虹湾 NEON BAY', 'WASD 驾驶 · Space 手刹漂移 · Shift 氮气冲刺 · R 扶正', 'pink');

    this.loop(this.lastTs);
  }

  public switchVehicle(presetId: VehiclePresetId): void {
    const store = useGameStore.getState();
    this.vehicle.switchPreset(presetId);
    const defaultCol = this.vehicle.spec.defaultColor;
    this.vehicleRig.rebuild(presetId, defaultCol);
    store.setVehiclePreset(presetId);
    store.setVehicleColor(defaultCol);
    store.pushToast(`已切换：${this.vehicle.spec.name}`, `重量 ${this.vehicle.spec.mass} kg · 极速 ${this.vehicle.spec.maxSpeedKmh} km/h`, 'cyan');
  }

  public setPaintColor(color: string): void {
    this.vehicleRig.setPaintColor(color);
    useGameStore.getState().setVehicleColor(color);
  }

  public resetVehicle(): void {
    this.vehicle.resetUpright();
    useGameStore.getState().pushToast('车辆已扶正复位', '继续出发！', 'amber');
  }

  public triggerHorn(): void {
    this.audio.unlock();
    this.audio.playHorn();
  }

  public toggleMute(): void {
    const next = !useGameStore.getState().muted;
    useGameStore.getState().setMuted(next);
    this.audio.setMuted(next);
  }

  public setTouchInput(patch: Partial<typeof this.touchControls>): void {
    Object.assign(this.touchControls, patch);
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
  }

  private onResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    this.audio.unlock();
    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
      e.preventDefault();
    }
    this.keys.add(code);

    if (code === 'KeyR') this.resetVehicle();
    if (code === 'KeyH') this.audio.playHorn();
    if (code === 'KeyC') {
      const store = useGameStore.getState();
      const order: Array<'chase' | 'far' | 'hood'> = ['chase', 'far', 'hood'];
      const next = order[(order.indexOf(store.cameraMode) + 1) % order.length];
      store.setCameraMode(next);
    }
    if (code === 'KeyM') this.toggleMute();
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.audio.unlock();
    this.isDragging = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.isDragging) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.camCtrl.addOrbit(dx, dy);
  };

  private onPointerUp = (): void => {
    this.isDragging = false;
  };

  private readInput() {
    let throttle = this.touchControls.throttle;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) throttle = 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) throttle = -1;

    let steer = this.touchControls.steer;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) steer = -1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) steer = 1;

    const handbrake = this.touchControls.handbrake || this.keys.has('Space');
    const nitro = this.touchControls.nitro || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    return { throttle, steer, handbrake, nitro };
  }

  private loop = (ts: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const frameDt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
    this.lastTs = ts;
    this.elapsedSec += frameDt;

    // FPS tracking
    this.fpsAccum += frameDt;
    this.fpsFrames++;

    const store = useGameStore.getState();
    const input = this.readInput();

    // Advance dynamic 24h day/night clock (~4 minutes per full day)
    let hour = store.timeOfDay;
    if (store.autoCycle) {
      hour = (hour + frameDt * 0.1) % 24;
    }

    // Fixed 60Hz Rapier3D physics step for deterministic suspension & drift feel
    const fixedDt = 1 / 60;
    this.accumulator += frameDt;
    let lastTel = null;

    while (this.accumulator >= fixedDt) {
      lastTel = this.vehicle.step(fixedDt, input, this.dayNight.rainFactor);
      this.physics.step(fixedDt);
      this.accumulator -= fixedDt;
    }

    if (!lastTel) return;

    const nitroActive = input.nitro && input.throttle > 0.1 && lastTel.nitro > 2;
    const braking = input.throttle < -0.1 && lastTel.signedSpeedMs > 1.5;

    // Update lighting, city neon windows, rain reflections
    this.dayNight.update(frameDt, hour, store.weather, lastTel.position);
    this.city.updateVisuals(frameDt, this.dayNight.nightFactor, this.dayNight.rainFactor, this.elapsedSec);

    // Sync destructibles + hydrant jets + barrel explosions
    this.hydrantEmitAcc += frameDt;
    const emitHyd = this.hydrantEmitAcc > 0.045;
    if (emitHyd) this.hydrantEmitAcc = 0;

    this.destructibles.update(
      frameDt,
      this.dayNight.nightFactor,
      (ev) => {
        if (emitHyd) this.particles.emitHydrantJet(ev.position);
      },
      (ev) => {
        this.particles.emitExplosion(ev.position);
        this.audio.playExplosion();
        this.camCtrl.triggerShake(1.1);
        store.pushToast('油桶爆炸！', '物理冲击波扩散', 'amber');
      }
    );

    // Drift tire marks & white smoke
    this.skidEmitAcc += frameDt;
    if (lastTel.isDrifting && this.skidEmitAcc > 0.03) {
      this.skidEmitAcc = 0;
      for (const i of [2, 3]) {
        const w = lastTel.wheels[i];
        if (w.grounded) {
          this.particles.emitTireSmoke(w.worldContact);
          this.particles.emitSkidMark(w.worldContact, lastTel.heading);
        }
      }
    }

    // Impact sparks & shake
    if (lastTel.impactStrength > 0.1) {
      this.camCtrl.triggerShake(lastTel.impactStrength * 0.9);
      this.particles.emitSparks(lastTel.position.clone().add(new THREE.Vector3(0, 0.6, 0)), 10);
      this.audio.playImpact(lastTel.impactStrength);
    }

    // Stunt ramp landing cash bonus!
    if (lastTel.landingEvent) {
      const reward = Math.round(lastTel.landingEvent.distance * 25 + lastTel.landingEvent.airTime * 150);
      store.recordStunt(lastTel.landingEvent.distance, lastTel.landingEvent.airTime, reward);
      this.audio.playCashChime();
      store.pushToast(
        `飞跃特技完成！+${reward}$`,
        `距离 ${lastTel.landingEvent.distance} m · 滞空 ${lastTel.landingEvent.airTime} s`,
        'green'
      );
    }

    // Pay 'n' Spray instant repair & random paint respray trigger!
    const nowMs = performance.now();
    if (nowMs - this.lastSprayAt > 5000) {
      for (const pns of PAY_N_SPRAYS) {
        if (
          Math.abs(lastTel.position.x - pns.x) < pns.w * 0.45 &&
          Math.abs(lastTel.position.z - pns.z) < pns.d * 0.45 &&
          lastTel.speedKmh < 65
        ) {
          this.lastSprayAt = nowMs;
          this.vehicle.repair();
          const newCol = PAINT_SWATCHES[Math.floor(Math.random() * PAINT_SWATCHES.length)];
          this.setPaintColor(newCol);
          this.audio.playCashChime();
          store.pushToast("Pay 'n' Spray 维修完成！", '车体耐久 100% · 全新霓虹车漆已喷涂', 'green');
          break;
        }
      }
    }

    // Update vehicle 3D rig, particles, camera & audio
    this.vehicleRig.update(lastTel, braking, nitroActive, this.dayNight.nightFactor, this.elapsedSec);
    this.particles.update(frameDt, lastTel.position, this.dayNight.rainFactor);
    this.camCtrl.update(
      frameDt,
      lastTel.position,
      lastTel.quaternion,
      lastTel.heading,
      lastTel.speedKmh,
      nitroActive,
      store.cameraMode
    );
    this.audio.update(lastTel.rpm, lastTel.isDrifting, lastTel.speedKmh, nitroActive);

    // Zero-React-overhead minimap coordinates ref
    this.minimapRef.x = lastTel.position.x;
    this.minimapRef.z = lastTel.position.z;
    this.minimapRef.heading = lastTel.heading;
    this.minimapRef.speedKmh = lastTel.speedKmh;

    this.renderer.render(this.scene, this.camera);

    // Throttle React telemetry store updates to ~15Hz for silky 60FPS!
    this.uiTick += frameDt;
    if (this.uiTick >= 0.066) {
      this.uiTick = 0;
      const dist = getDistrictAt(lastTel.position.x, lastTel.position.z);
      const fps = this.fpsAccum > 0.25 ? Math.round(this.fpsFrames / this.fpsAccum) : store.fps;
      if (this.fpsAccum > 0.25) {
        this.fpsAccum = 0;
        this.fpsFrames = 0;
      }
      store.setTelemetry({
        speedKmh: lastTel.speedKmh,
        gear: lastTel.gear,
        rpm: lastTel.rpm,
        nitro: lastTel.nitro,
        durability: lastTel.durability,
        isDrifting: lastTel.isDrifting,
        isAirborne: lastTel.isAirborne,
        district: dist.name,
        districtEn: dist.en,
        timeOfDay: hour,
        fps,
      });
    }
  };

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.renderer?.domElement?.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.vehicleRig?.dispose();
    this.vehicle?.dispose();
    this.destructibles?.dispose();
    this.particles?.dispose();
    this.city?.dispose();
    this.tex?.dispose();
    this.physics?.dispose();
    this.audio?.dispose();
    this.renderer?.dispose();
  }
}
