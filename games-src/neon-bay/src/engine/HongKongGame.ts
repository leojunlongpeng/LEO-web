import * as THREE from 'three';
import { EnvironmentSystem } from '../rendering/environment';
import { HarbourWaterSystem } from '../rendering/water';
import { PostProcessingPipeline } from '../rendering/postProcessing';
import { createHkTextures, HkTexturePack } from '../world/hongkong/hkTextures';
import { getHkStreetAt, HK_PAY_N_SPRAYS, HK_PLAYER_SPAWN, HK_ROAD_X, HkOsmOverride } from '../world/hongkong/hkMapData';
import { buildHongKongCity, HkCityRefs, SignalPhase } from '../world/hongkong/hkCityBuilder';
import { createHkPhysicsWorld, HkPhysicsContext } from '../physics/hkPhysicsWorld';
import { RaycastVehicleController } from '../physics/raycastVehicle';
import {
  buildDrivableHkRig,
  buildParametricRollsRoyce,
  loadCustomRollsRoyceGlb,
  RR_BESPOKE_SCHEMES,
  VehicleRigParts,
} from '../vehicles/rolls-royce/rollsRoyceBuilder';
import { HK_VEHICLE_SPECS } from '../vehicles/rolls-royce/rollsRoyceSpec';
import { PlayerCharacterController } from '../ai/playerCharacter';
import { HijackTarget, HkTrafficManager } from '../ai/trafficManager';
import { HkPedestrianManager } from '../ai/pedestrianManager';
import { HkPoliceManager } from '../ai/policeManager';
import { WantedSystem } from '../systems/wantedSystem';
import { ParticleSystem } from '../entities/particles';
import { CameraController } from '../systems/cameraController';
import { ProceduralAudioEngine } from '../systems/audioEngine';
import { DrivableVehicleKind, MinimapSnapshot, useGameStore } from '../store/gameStore';

interface ParkedCarState {
  kind: DrivableVehicleKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export class HongKongGame {
  private container: HTMLElement;
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private env!: EnvironmentSystem;
  private water!: HarbourWaterSystem;
  private post!: PostProcessingPipeline;
  private tex!: HkTexturePack;
  private city!: HkCityRefs;
  private physics!: HkPhysicsContext;

  private activeVehicle!: RaycastVehicleController;
  private activeRig!: VehicleRigParts;
  private wheelMount = new THREE.Group();

  // Parked Rolls-Royce visual marker when player hijacks another car or walks away!
  private parkedRig: VehicleRigParts | null = null;
  private parkedState: ParkedCarState | null = null;

  private playerChar!: PlayerCharacterController;
  private traffic!: HkTrafficManager;
  private pedestrians!: HkPedestrianManager;
  private police!: HkPoliceManager;
  private wanted = new WantedSystem();
  private particles!: ParticleSystem;
  private camCtrl!: CameraController;
  private audio = new ProceduralAudioEngine();

  private hasCustomGlb = false;
  private paintIdx = 0;
  private lastSprayAt = 0;
  private prevWitnessActive = false;
  private autoRespawnTimer = 0;
  private keys = new Set<string>();
  private rafId = 0;
  private lastTs = 0;
  private accumulator = 0;
  private elapsedSec = 0;
  private disposed = false;
  private uiTick = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private skidAcc = 0;
  private currentSignal: SignalPhase = 'EW_GREEN';

  private isDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private touchControls = { throttle: 0, steer: 0, handbrake: false, nitro: false };
  private nearbyHijack: HijackTarget | null = null;
  private nearParkedCar = false;

  public minimapRef: MinimapSnapshot = {
    x: HK_PLAYER_SPAWN.x,
    z: HK_PLAYER_SPAWN.z,
    heading: HK_PLAYER_SPAWN.yaw,
    speedKmh: 0,
    mode: 'driving',
    rrX: HK_PLAYER_SPAWN.x,
    rrZ: HK_PLAYER_SPAWN.z,
    traffic: [],
    cops: [],
    roadblocks: [],
    witnessPos: null,
  };

  constructor(container: HTMLElement) {
    this.container = container;
  }

  async init(): Promise<void> {
    const store = useGameStore.getState();
    store.setReady(false, '正在检测本地高精度 3D 资产与 OSM 地图…');

    // Probe backend manifest first so optional Colab files produce ZERO 404 errors!
    let hkOsm: HkOsmOverride | null = null;
    let hasPlayerGlb = false;
    let hasHkHdr = false;
    try {
      const mRes = await fetch('/api/neon-bay/assets');
      if (mRes.ok) {
        const manifest = (await mRes.json()) as {
          rollsRoyceGlb?: boolean;
          playerGlb?: boolean;
          hkNightHdr?: boolean;
          hkOsmMap?: boolean;
        };
        this.hasCustomGlb = Boolean(manifest.rollsRoyceGlb);
        hasPlayerGlb = Boolean(manifest.playerGlb);
        hasHkHdr = Boolean(manifest.hkNightHdr);
        if (manifest.hkOsmMap) {
          const oRes = await fetch('/neon-bay/data/hk_central_map.json');
          if (oRes.ok) {
            hkOsm = (await oRes.json()) as HkOsmOverride;
            store.setTelemetry({ hkOsmLoaded: true });
          }
        }
      }
    } catch {
      // gracefully run with curated built-in Central map & procedural PBR Phantom
    }

    if (this.disposed) return;

    store.setReady(false, '正在构建维多利亚港实景 PBR 光影管线…');
    this.scene = new THREE.Scene();
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(56, w / h, 0.35, 2800);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.88;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.container.innerHTML = '';
    this.container.appendChild(this.renderer.domElement);

    this.env = new EnvironmentSystem(this.scene, this.renderer);
    if (hasHkHdr) {
      await this.env.loadHdri('/neon-bay/hdr/hk_night.hdr');
    }
    this.water = new HarbourWaterSystem();
    this.scene.add(this.water.group);
    this.post = new PostProcessingPipeline(this.renderer, this.scene, this.camera);

    this.tex = createHkTextures();
    this.city = buildHongKongCity(this.tex, hkOsm);
    this.scene.add(this.city.group);
    this.scene.add(this.wheelMount);

    store.setReady(false, '正在启动 Rapier3D 魔毯四轮独立悬架物理引擎…');
    this.physics = await createHkPhysicsWorld(this.city.colliders);
    if (this.disposed) {
      this.cleanupCore();
      return;
    }

    // Spawn player's Rolls-Royce Phantom VIII on Connaught Rd Central (left-hand lane!)
    this.activeVehicle = new RaycastVehicleController(
      this.physics.rapier,
      this.physics.world,
      'rolls_royce',
      HK_PLAYER_SPAWN
    );
    await this.mountVehicleRig('rolls_royce');
    if (this.disposed) {
      this.cleanupCore();
      return;
    }

    // Stage 3 Living Hong Kong AI & Rigged Skeletal Player Character
    this.playerChar = new PlayerCharacterController(this.physics.rapier, this.physics.world);
    if (hasPlayerGlb) {
      void this.playerChar.loadModel('/neon-bay/models/player.glb');
    }
    this.scene.add(this.playerChar.mesh);

    this.traffic = new HkTrafficManager(this.physics.rapier, this.physics.world);
    this.scene.add(this.traffic.group);

    this.pedestrians = new HkPedestrianManager();
    this.scene.add(this.pedestrians.group);

    this.police = new HkPoliceManager(this.physics.rapier, this.physics.world, this.city.colliders);
    this.scene.add(this.police.group);

    this.particles = new ParticleSystem();
    this.scene.add(this.particles.group);

    this.camCtrl = new CameraController(this.camera);

    this.bindEvents();
    this.lastTs = performance.now();
    store.setTelemetry({
      trafficCount: this.traffic.getCount(),
      pedCount: this.pedestrians.getCount(),
      rollsRoyceGlbLoaded: this.activeRig.isCustomGlb,
    });
    store.setReady(true, '');
    store.pushToast(
      '欢迎来到 香港 · 维多利亚港',
      'WASD 驾驶劳斯莱斯幻影 · 按 F 下车步行 / 抢占红的与双层巴士',
      'gold'
    );

    this.loop(this.lastTs);
  }

  private async mountVehicleRig(kind: DrivableVehicleKind): Promise<void> {
    if (this.activeRig) {
      this.scene.remove(this.activeRig.bodyGroup);
      this.activeRig.dispose();
    }
    if (kind === 'rolls_royce') {
      if (this.hasCustomGlb) {
        try {
          this.activeRig = await loadCustomRollsRoyceGlb('/neon-bay/models/rolls_royce_phantom.glb', this.wheelMount);
        } catch {
          this.activeRig = buildParametricRollsRoyce(this.wheelMount);
        }
      } else {
        this.activeRig = buildParametricRollsRoyce(this.wheelMount);
      }
    } else {
      this.activeRig = buildDrivableHkRig(kind, this.wheelMount);
    }
    this.scene.add(this.activeRig.bodyGroup);
    useGameStore.getState().setTelemetry({
      activeVehicleKind: kind,
      vehicleLabel: HK_VEHICLE_SPECS[kind].name,
      rollsRoyceGlbLoaded: kind === 'rolls_royce' && this.activeRig.isCustomGlb,
    });
  }

  private clearParkedRig(): void {
    if (this.parkedRig) {
      this.scene.remove(this.parkedRig.bodyGroup);
      this.parkedRig.dispose();
      this.parkedRig = null;
    }
    this.parkedState = null;
  }

  public async summonRollsRoyce(): Promise<void> {
    this.clearParkedRig();
    const pos =
      useGameStore.getState().mode === 'on_foot'
        ? {
            x: this.playerChar.position.x + 3.2,
            y: 1.05,
            z: this.playerChar.position.z,
            yaw: this.camCtrl.getWalkYaw(),
          }
        : {
            x: this.activeVehicle.chassisBody.translation().x,
            y: 1.15,
            z: this.activeVehicle.chassisBody.translation().z,
            yaw: this.minimapRef.heading,
          };
    this.activeVehicle.replaceAt('rolls_royce', pos);
    await this.mountVehicleRig('rolls_royce');
    if (useGameStore.getState().mode === 'on_foot') {
      this.playerChar.exit();
      useGameStore.getState().setTelemetry({ mode: 'driving', interactPrompt: null });
    }
    useGameStore.getState().pushToast('专属司机已送达', '劳斯莱斯幻影 Phantom VIII 已就绪', 'gold');
  }

  public resetVehicle(): void {
    if (useGameStore.getState().mode === 'driving') {
      this.activeVehicle.resetUpright();
      useGameStore.getState().pushToast('车辆已扶正复位', '继续沿维港巡航', 'gold');
    }
  }

  public triggerHorn(): void {
    this.audio.unlock();
    this.audio.playHorn(this.activeVehicle.kind === 'hk_tram');
  }

  public triggerTestCrime(): void {
    this.audio.unlock();
    const stars = this.wanted.forceAddStar();
    this.audio.playAlertChime();
    useGameStore.getState().setTelemetry({ wantedStars: stars, wantedSpotted: true, evadeProgress: 0, gameOverState: null });
    useGameStore.getState().pushToast(
      `香港警队通缉升级：${'★'.repeat(stars)}`,
      stars >= 3 ? '警告：前方已设立战术路障！可驶入绿色喷漆站消星' : '逃出警车红色视锥或驶入 Pay \'n\' Spray 消星',
      'red'
    );
  }

  public async respawnAfterEnd(): Promise<void> {
    this.autoRespawnTimer = 0;
    this.wanted.clearStars();
    this.police.resetAll();
    this.clearParkedRig();
    this.playerChar.exit();
    this.activeVehicle.replaceAt('rolls_royce', HK_PLAYER_SPAWN);
    await this.mountVehicleRig('rolls_royce');
    const scheme = RR_BESPOKE_SCHEMES[this.paintIdx];
    this.activeRig.setPaintScheme?.(scheme.lower, scheme.upper);
    useGameStore.getState().setTelemetry({
      mode: 'driving',
      wantedStars: 0,
      wantedSpotted: false,
      evadeProgress: 0,
      bustProgress: 0,
      gameOverState: null,
      interactPrompt: null,
      durability: 100,
    });
    useGameStore.getState().pushToast('已重返中环干诺道中', '劳斯莱斯幻影已修复就绪，通缉已清零', 'gold');
  }

  public toggleMute(): void {
    const next = !useGameStore.getState().muted;
    useGameStore.getState().setMuted(next);
    this.audio.setMuted(next);
  }

  public setTouchInput(patch: Partial<typeof this.touchControls>): void {
    Object.assign(this.touchControls, patch);
  }

  public toggleEnterExit(): void {
    this.audio.unlock();
    const store = useGameStore.getState();

    if (store.mode === 'driving') {
      // Exit vehicle smoothly onto left side sidewalk door!
      const t = this.activeVehicle.chassisBody.translation();
      const r = this.activeVehicle.chassisBody.rotation();
      const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
      const leftVec = new THREE.Vector3(-2.15, 0, 0).applyQuaternion(q);
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
      const heading = Math.atan2(-fwd.x, -fwd.z);

      this.playerChar.enter(new THREE.Vector3(t.x + leftVec.x, 1.0, t.z + leftVec.z), heading);
      this.camCtrl.syncWalkYaw(heading);
      store.setTelemetry({ mode: 'on_foot', speedKmh: 0, gear: 'P', interactPrompt: null });
      store.pushToast('已下车步行', 'WASD 漫步 · Shift 奔跑 · 靠近车辆按 F 上车/接管', 'cyan');
    } else {
      // On foot: either re-enter parked/current vehicle OR hijack nearby HK traffic!
      const pPos = this.playerChar.position;
      const curT = this.activeVehicle.chassisBody.translation();
      const distCurrent = Math.hypot(pPos.x - curT.x, pPos.z - curT.z);

      if (this.nearbyHijack && (!this.nearParkedCar || Math.hypot(pPos.x - this.nearbyHijack.position.x, pPos.z - this.nearbyHijack.position.z) < distCurrent)) {
        const grabbed = this.traffic.hijackCar(this.nearbyHijack.id);
        if (grabbed) {
          // Preserve Rolls-Royce parked marker if switching away from it
          if (this.activeVehicle.kind === 'rolls_royce') {
            this.clearParkedRig();
            const rrT = this.activeVehicle.chassisBody.translation();
            const rrQ = new THREE.Quaternion().set(
              this.activeVehicle.chassisBody.rotation().x,
              this.activeVehicle.chassisBody.rotation().y,
              this.activeVehicle.chassisBody.rotation().z,
              this.activeVehicle.chassisBody.rotation().w
            );
            const rrE = new THREE.Euler().setFromQuaternion(rrQ, 'YXZ');
            this.parkedState = { kind: 'rolls_royce', x: rrT.x, y: rrT.y, z: rrT.z, yaw: rrE.y };
            this.parkedRig = buildParametricRollsRoyce(this.wheelMount);
            this.parkedRig.bodyGroup.position.set(rrT.x, rrT.y, rrT.z);
            this.parkedRig.bodyGroup.rotation.y = rrE.y;
            this.parkedRig.wheelGroups.forEach((wg, i) => {
              const s = HK_VEHICLE_SPECS.rolls_royce;
              const ox = i % 2 === 0 ? -s.trackWidth * 0.5 : s.trackWidth * 0.5;
              const oz = i < 2 ? -s.wheelBase * 0.5 : s.wheelBase * 0.5;
              const off = new THREE.Vector3(ox, -0.34, oz).applyAxisAngle(new THREE.Vector3(0, 1, 0), rrE.y);
              wg.position.set(rrT.x + off.x, 0.39, rrT.z + off.z);
              wg.rotation.y = rrE.y;
            });
            this.scene.add(this.parkedRig.bodyGroup);
          }

          this.playerChar.exit();
          this.activeVehicle.replaceAt(grabbed.kind, {
            x: grabbed.position.x,
            y: grabbed.position.y,
            z: grabbed.position.z,
            yaw: grabbed.yaw,
          });
          void this.mountVehicleRig(grabbed.kind);
          this.pedestrians.triggerIncident(grabbed.position, true);
          const rep = this.wanted.reportCrime(1);
          this.audio.playAlertChime();
          store.setTelemetry({ mode: 'driving', interactPrompt: null, wantedStars: rep.stars, wantedSpotted: true });
          store.pushToast(
            `已接管驾驶：${grabbed.name}`,
            `目击者报警！当前通缉 ${'★'.repeat(rep.stars)} — 可驶入 Pay 'n' Spray 喷漆消星`,
            'red'
          );
          return;
        }
      }

      if (this.parkedState && Math.hypot(pPos.x - this.parkedState.x, pPos.z - this.parkedState.z) < 6.5) {
        const ps = this.parkedState;
        this.clearParkedRig();
        this.playerChar.exit();
        this.activeVehicle.replaceAt('rolls_royce', ps);
        void this.mountVehicleRig('rolls_royce');
        store.setTelemetry({ mode: 'driving', interactPrompt: null });
        store.pushToast('已返回劳斯莱斯幻影', '魔毯悬架准备就绪', 'gold');
        return;
      }

      if (distCurrent < 6.5) {
        this.playerChar.exit();
        store.setTelemetry({ mode: 'driving', interactPrompt: null });
        store.pushToast(`已返回：${HK_VEHICLE_SPECS[this.activeVehicle.kind].name}`, 'WASD 启动出发', 'gold');
      }
    }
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
    this.post.resize(w, h);
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    this.audio.unlock();
    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) e.preventDefault();
    this.keys.add(code);

    if (code === 'KeyF') this.toggleEnterExit();
    if (code === 'KeyR') this.resetVehicle();
    if (code === 'KeyH') this.triggerHorn();
    if (code === 'KeyM') this.toggleMute();
    if (code === 'KeyC') {
      const s = useGameStore.getState();
      const order: Array<'chase' | 'far' | 'hood'> = ['chase', 'far', 'hood'];
      s.setCameraMode(order[(order.indexOf(s.cameraMode) + 1) % order.length]);
    }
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
    this.camCtrl.addOrbit(dx, dy, useGameStore.getState().mode === 'on_foot');
  };

  private onPointerUp = (): void => {
    this.isDragging = false;
  };

  private loop = (ts: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const frameDt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
    this.lastTs = ts;
    this.elapsedSec += frameDt;
    this.fpsAccum += frameDt;
    this.fpsFrames++;

    const store = useGameStore.getState();
    const isDriving = store.mode === 'driving';

    let throttle = this.touchControls.throttle;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) throttle = 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) throttle = -1;

    let steer = this.touchControls.steer;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) steer = -1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) steer = 1;

    const handbrake = this.touchControls.handbrake || this.keys.has('Space');
    const nitro = this.touchControls.nitro || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

    // Step Rapier3D physics at fixed 60Hz
    const fixedDt = 1 / 60;
    this.accumulator += frameDt;
    let lastTel = null;

    while (this.accumulator >= fixedDt) {
      lastTel = this.activeVehicle.step(
        fixedDt,
        isDriving ? { throttle, steer, handbrake, nitro } : { throttle: 0, steer: 0, handbrake: true, nitro: false },
        this.env.rainFactor
      );
      if (!isDriving) {
        this.playerChar.step(fixedDt, {
          forward: throttle,
          right: steer,
          sprint: nitro,
          jump: handbrake,
          cameraYaw: this.camCtrl.getWalkYaw(),
        });
      }
      this.physics.step(fixedDt);
      this.accumulator -= fixedDt;
    }

    if (!lastTel) return;

    // Sync active vehicle 3D rig (chassis + 4 independent suspension wheels!)
    this.activeRig.bodyGroup.position.copy(lastTel.position);
    this.activeRig.bodyGroup.quaternion.copy(lastTel.quaternion);
    this.activeRig.wheelGroups.forEach((wg, i) => {
      const w = lastTel!.wheels[i];
      const sg = this.activeRig.wheelSpinGroups[i];
      if (!w || !sg) return;
      wg.position.copy(w.worldCenter);
      wg.quaternion.copy(lastTel!.quaternion);
      if (w.isFront) wg.rotateY(w.steerAngle);
      sg.rotation.x = -w.spinAngle;
    });

    const braking = isDriving && throttle < -0.1 && lastTel.signedSpeedMs > 1.5;
    this.activeRig.tailLightMat.color.set(braking ? '#ff1a33' : this.env.nightFactor > 0.2 ? '#ff2c42' : '#991b1b');
    this.activeRig.headBeams.forEach((b) => {
      b.intensity = this.env.nightFactor > 0.12 ? 56 * this.env.nightFactor : 0;
    });

    const focusPos = isDriving ? lastTel.position : this.playerChar.position;

    // Update sky, HDRI reflections, Victoria Harbour water, landmarks & signals
    this.env.update(frameDt, store.lightingPreset, store.rainEnabled, focusPos);
    this.currentSignal = this.city.updateVisuals(frameDt, this.env.nightFactor, this.env.rainFactor, this.elapsedSec);
    this.water.update(frameDt, store.quality, store.lightingPreset, this.env.getSunDirection());

    // Update HK Left-Hand Traffic AI + Pedestrians FSM + Stage 4 HKPF Police Pursuit!
    this.traffic.update(frameDt, this.currentSignal, focusPos, (kind) => {
      this.audio.playHorn(kind === 'hk_tram');
    });
    this.pedestrians.update(frameDt, this.camera.position);

    // Witness countdown completion escalates Wanted level
    const witness = this.pedestrians.getWitnessAlert();
    if (this.prevWitnessActive && !witness.active && this.wanted.getStars() < 5) {
      const rep = this.wanted.reportCrime(1);
      if (rep.escalated) {
        this.audio.playAlertChime();
        store.pushToast(`目击者已报警！通缉 ${'★'.repeat(rep.stars)}`, '香港警队已出动巡逻车拦截', 'red');
      }
    }
    this.prevWitnessActive = witness.active;

    const pol = this.police.update(frameDt, this.wanted.getStars(), focusPos);
    const wSnap = this.wanted.update(frameDt, {
      isSpotted: pol.isSpotted,
      nearestCopDist: pol.nearestCopDist,
      playerSpeedKmh: isDriving ? lastTel.speedKmh : 0,
      durability: lastTel.durability,
      onFoot: !isDriving,
    });
    this.audio.updateSiren(frameDt, wSnap.stars, pol.nearestCopDist);

    if (wSnap.event === 'escaped') {
      this.police.resetAll();
      this.audio.playSprayChime();
      store.pushToast('成功摆脱香港警队追缉！', '通缉已清零，保持低调', 'green');
    } else if (wSnap.event === 'busted' || wSnap.event === 'wasted') {
      const fine = wSnap.event === 'busted' ? 5000 : 8500;
      this.audio.playBustedThud();
      this.autoRespawnTimer = 4.5;
      store.setTelemetry({
        gameOverState: wSnap.event,
        lastFine: fine,
        cash: Math.max(0, store.cash - fine),
      });
    }
    if (this.wanted.isEnded() && this.autoRespawnTimer > 0) {
      this.autoRespawnTimer -= frameDt;
      if (this.autoRespawnTimer <= 0) {
        void this.respawnAfterEnd();
      }
    }

    // Pay 'n' Spray drive-through repair + bespoke Rolls-Royce respray + clear stars!
    const nowMs = performance.now();
    if (isDriving && nowMs - this.lastSprayAt > 5000 && lastTel.speedKmh < 75) {
      for (const pns of HK_PAY_N_SPRAYS) {
        if (Math.abs(lastTel.position.x - pns.x) < pns.w * 0.48 && Math.abs(lastTel.position.z - pns.z) < pns.d * 0.48) {
          this.lastSprayAt = nowMs;
          this.wanted.clearStars();
          this.police.resetAll();
          this.activeVehicle.replaceAt(this.activeVehicle.kind, {
            x: lastTel.position.x,
            y: Math.max(1.0, lastTel.position.y),
            z: lastTel.position.z,
            yaw: lastTel.heading,
          });
          if (this.activeVehicle.kind === 'rolls_royce') {
            this.paintIdx = (this.paintIdx + 1) % RR_BESPOKE_SCHEMES.length;
            const sc = RR_BESPOKE_SCHEMES[this.paintIdx];
            this.activeRig.setPaintScheme?.(sc.lower, sc.upper);
            store.setTelemetry({ paintName: sc.name });
            store.pushToast("Pay 'n' Spray 喷漆消星完成！", `全新涂装：${sc.name} · 车体 100%`, 'green');
          } else {
            store.pushToast("Pay 'n' Spray 维修消星完成！", '通缉已清零 · 车体修复至 100%', 'green');
          }
          this.audio.playSprayChime();
          break;
        }
      }
    }

    // Drift marks & rain streaks
    this.skidAcc += frameDt;
    if (isDriving && lastTel.isDrifting && this.skidAcc > 0.032) {
      this.skidAcc = 0;
      for (const i of [2, 3]) {
        if (lastTel.wheels[i].grounded) {
          this.particles.emitTireSmoke(lastTel.wheels[i].worldContact);
          this.particles.emitSkidMark(lastTel.wheels[i].worldContact, lastTel.heading);
        }
      }
    }
    if (isDriving && lastTel.impactStrength > 0.12) {
      this.camCtrl.triggerShake(lastTel.impactStrength * 0.9);
      this.audio.playImpact(lastTel.impactStrength);
      this.pedestrians.triggerIncident(lastTel.position, false);
      if (lastTel.impactStrength > 0.42 && pol.nearestCopDist < 85) {
        this.wanted.reportCrime(1);
      }
    }
    this.particles.update(frameDt, focusPos, this.env.rainFactor);

    // Camera update
    const isTall = this.activeVehicle.kind === 'hk_bus' || this.activeVehicle.kind === 'hk_tram';
    if (isDriving) {
      this.camCtrl.updateDriving(
        frameDt,
        lastTel.position,
        lastTel.quaternion,
        lastTel.heading,
        lastTel.speedKmh,
        nitro && throttle > 0.1,
        store.cameraMode,
        isTall
      );
    } else {
      this.camCtrl.updateOnFoot(frameDt, this.playerChar.position);
    }

    // Audio including authentic HK crosswalk sound near Central junctions!
    const nearCrosswalk = HK_ROAD_X.some((rx) => Math.abs(focusPos.x - rx) < 20);
    this.audio.update(frameDt, isDriving, lastTel.rpm, lastTel.isDrifting, lastTel.speedKmh, nearCrosswalk, this.currentSignal === 'EW_GREEN');

    // Update interact prompt while on foot
    let prompt: string | null = null;
    if (!isDriving) {
      this.nearbyHijack = this.traffic.findNearestHijackable(this.playerChar.position, 6.2);
      const curD = Math.hypot(this.playerChar.position.x - lastTel.position.x, this.playerChar.position.z - lastTel.position.z);
      this.nearParkedCar = Boolean(this.parkedState && Math.hypot(this.playerChar.position.x - this.parkedState.x, this.playerChar.position.z - this.parkedState.z) < 6.5);
      if (this.nearParkedCar) {
        prompt = '[F] 驾驶 劳斯莱斯幻影';
      } else if (this.nearbyHijack) {
        prompt = `[F] 接管驾驶 ${this.nearbyHijack.name}`;
      } else if (curD < 6.5) {
        prompt = `[F] 返回驾驶 ${HK_VEHICLE_SPECS[this.activeVehicle.kind].name}`;
      }
    }

    // Render with restrained HDR Bloom in ultra mode, crisp ACESFilmic in balanced!
    this.post.render(store.quality, this.env.nightFactor);

    // Zero-React-overhead GPS minimap ref
    this.minimapRef.x = focusPos.x;
    this.minimapRef.z = focusPos.z;
    this.minimapRef.heading = isDriving ? lastTel.heading : this.camCtrl.getWalkYaw();
    this.minimapRef.speedKmh = isDriving ? lastTel.speedKmh : 0;
    this.minimapRef.mode = store.mode;
    this.minimapRef.rrX = this.parkedState ? this.parkedState.x : this.activeVehicle.kind === 'rolls_royce' ? lastTel.position.x : 0;
    this.minimapRef.rrZ = this.parkedState ? this.parkedState.z : this.activeVehicle.kind === 'rolls_royce' ? lastTel.position.z : 0;
    this.minimapRef.traffic = this.traffic.getMinimapDots();
    this.minimapRef.cops = pol.minimapCops;
    this.minimapRef.roadblocks = pol.roadblocks;
    this.minimapRef.witnessPos = witness.pos;

    this.uiTick += frameDt;
    if (this.uiTick >= 0.08) {
      this.uiTick = 0;
      const st = getHkStreetAt(focusPos.x, focusPos.z);
      const fps = this.fpsAccum > 0.25 ? Math.round(this.fpsFrames / this.fpsAccum) : store.fps;
      if (this.fpsAccum > 0.25) {
        this.fpsAccum = 0;
        this.fpsFrames = 0;
      }
      store.setTelemetry({
        speedKmh: isDriving ? lastTel.speedKmh : 0,
        gear: isDriving ? lastTel.gear : 'P',
        rpm: isDriving ? lastTel.rpm : 0,
        nitro: lastTel.nitro,
        durability: lastTel.durability,
        isDrifting: isDriving && lastTel.isDrifting,
        isAirborne: isDriving && lastTel.isAirborne,
        streetName: st.zh,
        streetEn: st.en,
        interactPrompt: prompt,
        witnessAlert: { active: witness.active, progress: witness.progress },
        wantedStars: wSnap.stars,
        wantedSpotted: wSnap.spotted,
        evadeProgress: wSnap.evadeProgress,
        bustProgress: wSnap.bustProgress,
        trafficCount: this.traffic.getCount(),
        fps,
      });
    }
  };

  private cleanupCore(): void {
    this.clearParkedRig();
    this.activeRig?.dispose();
    this.activeVehicle?.dispose();
    this.playerChar?.dispose();
    this.traffic?.dispose();
    this.pedestrians?.dispose();
    this.police?.dispose();
    this.particles?.dispose();
    this.city?.dispose();
    this.tex?.dispose();
    this.water?.dispose();
    this.post?.dispose();
    this.env?.dispose();
    this.physics?.dispose();
    this.audio?.dispose();
    this.renderer?.dispose();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.renderer?.domElement?.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.cleanupCore();
  }
}
