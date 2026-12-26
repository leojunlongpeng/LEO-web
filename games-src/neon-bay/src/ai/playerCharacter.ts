import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface PlayerMoveInput {
  forward: number;
  right: number;
  sprint: boolean;
  jump: boolean;
  cameraYaw: number;
}

export class PlayerCharacterController {
  private rapier: typeof RAPIER;
  private world: RAPIER.World;
  public mesh = new THREE.Group();
  private fallbackGroup = new THREE.Group();
  private glbRoot: THREE.Group | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actions: { idle?: THREE.AnimationAction; walk?: THREE.AnimationAction; run?: THREE.AnimationAction } = {};
  private currentAction: THREE.AnimationAction | null = null;

  private body: RAPIER.RigidBody | null = null;
  private armL!: THREE.Object3D;
  private armR!: THREE.Object3D;
  private legL!: THREE.Object3D;
  private legR!: THREE.Object3D;
  private walkPhase = 0;
  private heading = 0;
  public active = false;
  public position = new THREE.Vector3();
  private disposables: Array<{ dispose: () => void }> = [];

  constructor(rapier: typeof RAPIER, world: RAPIER.World) {
    this.rapier = rapier;
    this.world = world;
    this.buildSculptedFallback();
    this.mesh.add(this.fallbackGroup);
    this.mesh.visible = false;
  }

  private buildSculptedFallback(): void {
    const reg = <T extends { dispose: () => void }>(x: T): T => { this.disposables.push(x); return x; };
    const suit = reg(new THREE.MeshStandardMaterial({ color: '#242b38', roughness: 0.62, metalness: 0.14 }));
    const shirt = reg(new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.7 }));
    const skin = reg(new THREE.MeshStandardMaterial({ color: '#e4bfa0', roughness: 0.65 }));
    const hair = reg(new THREE.MeshStandardMaterial({ color: '#14171f', roughness: 0.85 }));

    // Sculpted proportional torso & shoulders (NOT a black box!)
    const chest = new THREE.Mesh(reg(new THREE.CylinderGeometry(0.24, 0.18, 0.56, 12)), suit);
    chest.position.y = 1.18;
    chest.scale.set(1.1, 1.0, 0.72);
    chest.castShadow = true;

    const shoulders = new THREE.Mesh(reg(new THREE.CapsuleGeometry(0.09, 0.34, 6, 10)), suit);
    shoulders.rotation.z = Math.PI / 2;
    shoulders.position.y = 1.42;

    const lapel = new THREE.Mesh(reg(new THREE.ConeGeometry(0.11, 0.24, 8)), shirt);
    lapel.rotation.x = Math.PI;
    lapel.position.set(0, 1.35, -0.11);

    const neck = new THREE.Mesh(reg(new THREE.CylinderGeometry(0.055, 0.065, 0.1, 8)), skin);
    neck.position.y = 1.5;

    const head = new THREE.Mesh(reg(new THREE.SphereGeometry(0.125, 16, 14)), skin);
    head.position.y = 1.65;
    head.scale.set(0.92, 1.08, 0.96);

    const hairCap = new THREE.Mesh(reg(new THREE.SphereGeometry(0.132, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58)), hair);
    hairCap.position.y = 1.67;

    const armGeo = reg(new THREE.CapsuleGeometry(0.055, 0.48, 6, 10));
    const legGeo = reg(new THREE.CapsuleGeometry(0.072, 0.68, 6, 10));
    this.armL = new THREE.Group(); this.armL.position.set(-0.27, 1.38, 0);
    const alM = new THREE.Mesh(armGeo, suit); alM.position.y = -0.26; this.armL.add(alM);
    this.armR = new THREE.Group(); this.armR.position.set(0.27, 1.38, 0);
    const arM = new THREE.Mesh(armGeo, suit); arM.position.y = -0.26; this.armR.add(arM);
    this.legL = new THREE.Group(); this.legL.position.set(-0.11, 0.88, 0);
    const llM = new THREE.Mesh(legGeo, suit); llM.position.y = -0.4; this.legL.add(llM);
    this.legR = new THREE.Group(); this.legR.position.set(0.11, 0.88, 0);
    const lrM = new THREE.Mesh(legGeo, suit); lrM.position.y = -0.4; this.legR.add(lrM);

    this.fallbackGroup.add(chest, shoulders, lapel, neck, head, hairCap, this.armL, this.armR, this.legL, this.legR);
  }

  /** Load real rigged skeletal humanoid GLB (Soldier.glb or user's Mixamo player.glb!) */
  async loadModel(url: string): Promise<boolean> {
    try {
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(url);
      const model = gltf.scene;

      // Normalize height to 1.78m and align feet to y = 0, facing -Z
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      box.getSize(size);
      const scale = size.y > 0.05 ? 1.78 / size.y : 1.0;
      model.scale.setScalar(scale);
      model.updateMatrixWorld(true);
      const box2 = new THREE.Box3().setFromObject(model);
      model.position.y -= box2.min.y;

      model.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });

      this.glbRoot = model;
      this.fallbackGroup.visible = false;
      this.mesh.add(model);

      if (gltf.animations.length > 0) {
        this.mixer = new THREE.AnimationMixer(model);
        for (const clip of gltf.animations) {
          const n = clip.name.toLowerCase();
          if (n.includes('idle')) this.actions.idle = this.mixer.clipAction(clip);
          else if (n.includes('run')) this.actions.run = this.mixer.clipAction(clip);
          else if (n.includes('walk')) this.actions.walk = this.mixer.clipAction(clip);
        }
        const startAct = this.actions.idle || this.mixer.clipAction(gltf.animations[0]);
        startAct.play();
        this.currentAction = startAct;
      }
      return true;
    } catch {
      return false;
    }
  }

  private switchAction(target?: THREE.AnimationAction): void {
    if (!target || target === this.currentAction) return;
    target.reset().fadeIn(0.22).play();
    this.currentAction?.fadeOut(0.22);
    this.currentAction = target;
  }

  enter(spawnPos: THREE.Vector3, initialHeading: number): void {
    this.active = true;
    this.heading = initialHeading;
    this.position.copy(spawnPos);
    this.position.y = 0.95;
    this.mesh.visible = true;

    if (this.body) this.world.removeRigidBody(this.body);
    this.body = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.dynamic()
        .setTranslation(this.position.x, this.position.y, this.position.z)
        .lockRotations()
        .setLinearDamping(4.0)
    );
    this.world.createCollider(
      this.rapier.ColliderDesc.capsule(0.55, 0.34).setMass(75).setFriction(0.2),
      this.body
    );
  }

  exit(): void {
    this.active = false;
    this.mesh.visible = false;
    if (this.body) {
      this.world.removeRigidBody(this.body);
      this.body = null;
    }
  }

  step(dt: number, input: PlayerMoveInput): { position: THREE.Vector3; heading: number; moving: boolean } {
    if (!this.active || !this.body) {
      return { position: this.position, heading: this.heading, moving: false };
    }

    const fwd = new THREE.Vector3(-Math.sin(input.cameraYaw), 0, -Math.cos(input.cameraYaw));
    const right = new THREE.Vector3(Math.cos(input.cameraYaw), 0, -Math.sin(input.cameraYaw));
    const moveDir = new THREE.Vector3().addScaledVector(fwd, input.forward).addScaledVector(right, input.right);
    const moving = moveDir.lengthSq() > 0.01;
    const speed = input.sprint ? 8.8 : 4.9;
    const lv = this.body.linvel();

    if (moving) {
      moveDir.normalize();
      this.body.setLinvel({ x: moveDir.x * speed, y: lv.y, z: moveDir.z * speed }, true);
      const targetYaw = Math.atan2(-moveDir.x, -moveDir.z);
      let diff = targetYaw - this.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.heading += diff * Math.min(1, dt * 12);
    } else {
      this.body.setLinvel({ x: lv.x * 0.72, y: lv.y, z: lv.z * 0.72 }, true);
    }

    if (input.jump && Math.abs(lv.y) < 0.25 && this.position.y < 1.15) {
      this.body.setLinvel({ x: lv.x, y: 5.8, z: lv.z }, true);
    }

    const t = this.body.translation();
    this.position.set(t.x, t.y, t.z);
    this.mesh.position.set(t.x, t.y - 0.9, t.z);
    this.mesh.rotation.y = this.heading;

    if (this.mixer && this.glbRoot) {
      this.switchAction(moving ? (input.sprint ? this.actions.run || this.actions.walk : this.actions.walk || this.actions.idle) : this.actions.idle);
      this.mixer.update(dt);
    } else if (moving) {
      this.walkPhase += dt * (input.sprint ? 14 : 9);
      const amp = input.sprint ? 0.65 : 0.42;
      this.armL.rotation.x = Math.sin(this.walkPhase) * amp;
      this.armR.rotation.x = -Math.sin(this.walkPhase) * amp;
      this.legL.rotation.x = -Math.sin(this.walkPhase) * amp;
      this.legR.rotation.x = Math.sin(this.walkPhase) * amp;
    } else {
      this.armL.rotation.x *= 0.85; this.armR.rotation.x *= 0.85;
      this.legL.rotation.x *= 0.85; this.legR.rotation.x *= 0.85;
    }

    return { position: this.position, heading: this.heading, moving };
  }

  dispose(): void {
    this.exit();
    this.mixer?.stopAllAction();
    this.disposables.forEach((d) => d.dispose());
  }
}
