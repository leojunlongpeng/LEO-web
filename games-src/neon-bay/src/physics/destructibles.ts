import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { DESTRUCTIBLE_SPAWNS } from '../world/cityConfig';

export interface HydrantBurstEvent {
  position: THREE.Vector3;
  normal: THREE.Vector3;
}

export interface ExplosionEvent {
  position: THREE.Vector3;
}

interface PropEntry {
  kind: 'streetlight' | 'hydrant' | 'cone' | 'crate' | 'barrel';
  body: RAPIER.RigidBody;
  mesh: THREE.Object3D;
  origin: THREE.Vector3;
  triggered: boolean;
  waterTimer: number;
}

export class DestructibleManager {
  private rapier: typeof RAPIER;
  private world: RAPIER.World;
  public group = new THREE.Group();
  private props: PropEntry[] = [];
  private disposables: Array<{ dispose: () => void }> = [];
  private lampMaterials: THREE.MeshBasicMaterial[] = [];

  constructor(rapier: typeof RAPIER, world: RAPIER.World) {
    this.rapier = rapier;
    this.world = world;
    this.buildProps();
  }

  private buildProps(): void {
    const poleMat = new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.45, metalness: 0.72 });
    const lampMat = new THREE.MeshBasicMaterial({ color: '#ffe4b5' });
    const hydMat = new THREE.MeshStandardMaterial({ color: '#ef4444', roughness: 0.42, metalness: 0.35 });
    const coneMat = new THREE.MeshStandardMaterial({ color: '#f97316', roughness: 0.65 });
    const crateMat = new THREE.MeshStandardMaterial({ color: '#a16207', roughness: 0.9 });
    const barrelMat = new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.4, metalness: 0.48 });
    const bandMat = new THREE.MeshBasicMaterial({ color: '#facc15' });
    this.lampMaterials.push(lampMat);
    this.disposables.push(poleMat, lampMat, hydMat, coneMat, crateMat, barrelMat, bandMat);

    const poleGeo = new THREE.CylinderGeometry(0.14, 0.2, 8.2, 8);
    const armGeo = new THREE.BoxGeometry(2.3, 0.18, 0.22);
    const bulbGeo = new THREE.BoxGeometry(0.9, 0.16, 0.42);
    const hydGeo = new THREE.CylinderGeometry(0.28, 0.34, 1.15, 10);
    const coneGeo = new THREE.ConeGeometry(0.35, 0.9, 8);
    const crateGeo = new THREE.BoxGeometry(1.4, 1.4, 1.4);
    const barrelGeo = new THREE.CylinderGeometry(0.45, 0.45, 1.35, 12);
    const barrelBandGeo = new THREE.CylinderGeometry(0.47, 0.47, 0.22, 12);
    this.disposables.push(poleGeo, armGeo, bulbGeo, hydGeo, coneGeo, crateGeo, barrelGeo, barrelBandGeo);

    for (const sp of DESTRUCTIBLE_SPAWNS) {
      let mesh: THREE.Object3D;
      let colDesc: RAPIER.ColliderDesc;
      let mass = 40;
      let yStart = 0.6;

      if (sp.kind === 'streetlight') {
        const g = new THREE.Group();
        const pole = new THREE.Mesh(poleGeo, poleMat);
        pole.castShadow = true;
        const arm = new THREE.Mesh(armGeo, poleMat);
        arm.position.set(1.1, 4.0, 0);
        const bulb = new THREE.Mesh(bulbGeo, lampMat);
        bulb.position.set(1.9, 3.88, 0);
        g.add(pole, arm, bulb);
        mesh = g;
        yStart = 4.1;
        mass = 85;
        colDesc = this.rapier.ColliderDesc.cylinder(4.1, 0.22).setMass(mass).setFriction(0.6);
      } else if (sp.kind === 'hydrant') {
        mesh = new THREE.Mesh(hydGeo, hydMat);
        mesh.castShadow = true;
        yStart = 0.58;
        mass = 55;
        colDesc = this.rapier.ColliderDesc.cylinder(0.58, 0.32).setMass(mass).setFriction(0.6);
      } else if (sp.kind === 'cone') {
        mesh = new THREE.Mesh(coneGeo, coneMat);
        yStart = 0.45;
        mass = 6;
        colDesc = this.rapier.ColliderDesc.cylinder(0.45, 0.32).setMass(mass).setFriction(0.65);
      } else if (sp.kind === 'crate') {
        mesh = new THREE.Mesh(crateGeo, crateMat);
        mesh.castShadow = true;
        yStart = 0.7;
        mass = 35;
        colDesc = this.rapier.ColliderDesc.cuboid(0.7, 0.7, 0.7).setMass(mass).setFriction(0.7);
      } else {
        const g = new THREE.Group();
        const b = new THREE.Mesh(barrelGeo, barrelMat);
        const band = new THREE.Mesh(barrelBandGeo, bandMat);
        g.add(b, band);
        mesh = g;
        yStart = 0.68;
        mass = 45;
        colDesc = this.rapier.ColliderDesc.cylinder(0.68, 0.45).setMass(mass).setFriction(0.6);
      }

      const yaw = sp.yaw ?? 0;
      const bodyDesc = this.rapier.RigidBodyDesc.dynamic()
        .setTranslation(sp.x, yStart, sp.z)
        .setRotation({ x: 0, y: Math.sin(yaw * 0.5), z: 0, w: Math.cos(yaw * 0.5) })
        .setLinearDamping(0.35)
        .setAngularDamping(0.45)
        .setSleeping(true); // zero CPU cost until car bumps them!
      const body = this.world.createRigidBody(bodyDesc);
      this.world.createCollider(colDesc, body);

      mesh.position.set(sp.x, yStart, sp.z);
      mesh.rotation.y = yaw;
      this.group.add(mesh);

      this.props.push({
        kind: sp.kind,
        body,
        mesh,
        origin: new THREE.Vector3(sp.x, yStart, sp.z),
        triggered: false,
        waterTimer: 0,
      });
    }
  }

  update(
    dt: number,
    nightFactor: number,
    onHydrantBurst: (ev: HydrantBurstEvent) => void,
    onExplosion: (ev: ExplosionEvent) => void
  ): void {
    // Streetlights glow brighter as dusk deepens
    const shade = THREE.MathUtils.lerp(0.6, 1.0, nightFactor);
    for (const m of this.lampMaterials) {
      m.color.setRGB(1.0 * shade, 0.9 * shade, 0.68 * shade);
    }

    for (const p of this.props) {
      const t = p.body.translation();
      const r = p.body.rotation();
      p.mesh.position.set(t.x, t.y, t.z);
      p.mesh.quaternion.set(r.x, r.y, r.z, r.w);

      if (p.body.isSleeping()) continue;

      const displaced = p.mesh.position.distanceTo(p.origin);
      const speed = Math.hypot(p.body.linvel().x, p.body.linvel().y, p.body.linvel().z);

      if (p.kind === 'hydrant' && (displaced > 0.65 || speed > 2.2)) {
        if (!p.triggered) {
          p.triggered = true;
          p.waterTimer = 8.0;
        }
      }
      if (p.kind === 'hydrant' && p.waterTimer > 0) {
        p.waterTimer -= dt;
        onHydrantBurst({
          position: p.origin.clone().setY(0.2),
          normal: new THREE.Vector3(0, 1, 0),
        });
      }

      if (p.kind === 'barrel' && !p.triggered && (displaced > 0.9 || speed > 5.2)) {
        p.triggered = true;
        const pos = new THREE.Vector3(t.x, t.y, t.z);
        p.mesh.visible = false;
        p.body.setTranslation({ x: 0, y: -100, z: 0 }, false);
        p.body.sleep();
        onExplosion({ position: pos });
        this.applyRadialImpulse(pos, 16, 1300);
      }
    }
  }

  applyRadialImpulse(center: THREE.Vector3, radius: number, strength: number): void {
    for (const p of this.props) {
      if (p.kind === 'barrel' && p.triggered) continue;
      const t = p.body.translation();
      const dx = t.x - center.x;
      const dy = t.y - center.y + 0.6;
      const dz = t.z - center.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 0.05 && dist < radius) {
        const scale = (1 - dist / radius) * strength;
        p.body.applyImpulse(
          { x: (dx / dist) * scale, y: Math.abs((dy / dist) * scale) + scale * 0.45, z: (dz / dist) * scale },
          true
        );
      }
    }
  }

  dispose(): void {
    for (const p of this.props) {
      this.world.removeRigidBody(p.body);
    }
    this.disposables.forEach((d) => d.dispose());
  }
}
