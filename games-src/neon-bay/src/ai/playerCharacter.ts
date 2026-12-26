import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';

export interface PlayerMoveInput {
  forward: number; // -1..1
  right: number;   // -1..1
  sprint: boolean;
  jump: boolean;
  cameraYaw: number;
}

export class PlayerCharacterController {
  private rapier: typeof RAPIER;
  private world: RAPIER.World;
  public mesh = new THREE.Group();
  private body: RAPIER.RigidBody | null = null;
  private armL: THREE.Mesh;
  private armR: THREE.Mesh;
  private legL: THREE.Mesh;
  private legR: THREE.Mesh;
  private walkPhase = 0;
  private heading = 0;
  public active = false;
  public position = new THREE.Vector3();
  private disposables: Array<{ dispose: () => void }> = [];

  constructor(rapier: typeof RAPIER, world: RAPIER.World) {
    this.rapier = rapier;
    this.world = world;
    const reg = <T extends { dispose: () => void }>(x: T): T => { this.disposables.push(x); return x; };

    // Articulated suited character (charcoal bespoke double-breasted suit matching Leo!)
    const suit = reg(new THREE.MeshStandardMaterial({ color: '#1f232c', roughness: 0.72, metalness: 0.08 }));
    const shirt = reg(new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.8 }));
    const skin = reg(new THREE.MeshStandardMaterial({ color: '#e8c4a8', roughness: 0.68 }));
    const hair = reg(new THREE.MeshStandardMaterial({ color: '#111318', roughness: 0.9 }));

    const torso = new THREE.Mesh(reg(new THREE.BoxGeometry(0.46, 0.62, 0.26)), suit);
    torso.position.y = 1.12;
    torso.castShadow = true;

    const collar = new THREE.Mesh(reg(new THREE.BoxGeometry(0.18, 0.14, 0.27)), shirt);
    collar.position.set(0, 1.36, -0.01);

    const head = new THREE.Mesh(reg(new THREE.SphereGeometry(0.16, 12, 10)), skin);
    head.position.y = 1.62;
    head.castShadow = true;

    const hairCap = new THREE.Mesh(reg(new THREE.SphereGeometry(0.168, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.56)), hair);
    hairCap.position.y = 1.65;

    const armGeo = reg(new THREE.BoxGeometry(0.13, 0.56, 0.14));
    this.armL = new THREE.Mesh(armGeo, suit);
    this.armL.position.set(-0.31, 1.12, 0);
    this.armR = new THREE.Mesh(armGeo, suit);
    this.armR.position.set(0.31, 1.12, 0);

    const legGeo = reg(new THREE.BoxGeometry(0.17, 0.76, 0.18));
    this.legL = new THREE.Mesh(legGeo, suit);
    this.legL.position.set(-0.13, 0.42, 0);
    this.legR = new THREE.Mesh(legGeo, suit);
    this.legR.position.set(0.13, 0.42, 0);

    this.mesh.add(torso, collar, head, hairCap, this.armL, this.armR, this.legL, this.legR);
    this.mesh.visible = false;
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
    const moveDir = new THREE.Vector3()
      .addScaledVector(fwd, input.forward)
      .addScaledVector(right, input.right);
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

    // Smooth swinging limbs driven by walk/sprint cadence
    if (moving) {
      this.walkPhase += dt * (input.sprint ? 14 : 9);
      const amp = input.sprint ? 0.65 : 0.42;
      this.armL.rotation.x = Math.sin(this.walkPhase) * amp;
      this.armR.rotation.x = -Math.sin(this.walkPhase) * amp;
      this.legL.rotation.x = -Math.sin(this.walkPhase) * amp;
      this.legR.rotation.x = Math.sin(this.walkPhase) * amp;
    } else {
      this.armL.rotation.x *= 0.85;
      this.armR.rotation.x *= 0.85;
      this.legL.rotation.x *= 0.85;
      this.legR.rotation.x *= 0.85;
    }

    return { position: this.position, heading: this.heading, moving };
  }

  dispose(): void {
    this.exit();
    this.disposables.forEach((d) => d.dispose());
  }
}
