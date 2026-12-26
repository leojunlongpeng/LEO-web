import * as THREE from 'three';

type PedState = 'WANDER' | 'IDLE' | 'FLEE' | 'WITNESS';

interface PedEntry {
  mesh: THREE.Group;
  legL: THREE.Mesh;
  legR: THREE.Mesh;
  ring: THREE.Mesh;
  state: PedState;
  x: number;
  z: number;
  vx: number;
  vz: number;
  timer: number;
  phase: number;
}

export class HkPedestrianManager {
  public group = new THREE.Group();
  private peds: PedEntry[] = [];
  private disposables: Array<{ dispose: () => void }> = [];
  private activeWitnessPos: { x: number; z: number } | null = null;
  private witnessProgress = 0;

  constructor() {
    this.spawnPool(28);
  }

  private spawnPool(count: number): void {
    const reg = <T extends { dispose: () => void }>(x: T): T => { this.disposables.push(x); return x; };
    const palettes = ['#2d3b54', '#475569', '#1e3a5f', '#7c2d12', '#1f4f42', '#5b3256', '#8b5e3c', '#334155'];
    const skinMat = reg(new THREE.MeshStandardMaterial({ color: '#e2bc9c', roughness: 0.72 }));
    const pantsMat = reg(new THREE.MeshStandardMaterial({ color: '#1f2937', roughness: 0.8 }));
    const hairMat = reg(new THREE.MeshStandardMaterial({ color: '#141821', roughness: 0.88 }));

    // Smooth sculpted capsule/cylinder humanoid silhouettes (NO blocky stick figures!)
    const torsoGeo = reg(new THREE.CapsuleGeometry(0.16, 0.34, 6, 10));
    const headGeo = reg(new THREE.SphereGeometry(0.115, 12, 10));
    const hairGeo = reg(new THREE.SphereGeometry(0.12, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.56));
    const legGeo = reg(new THREE.CapsuleGeometry(0.06, 0.56, 5, 8));
    const ringGeo = reg(new THREE.RingGeometry(0.42, 0.56, 20));
    const ringMat = reg(new THREE.MeshBasicMaterial({ color: '#ef4444', side: THREE.DoubleSide }));

    for (let i = 0; i < count; i++) {
      const g = new THREE.Group();
      const coatMat = reg(new THREE.MeshStandardMaterial({ color: palettes[i % palettes.length], roughness: 0.65 }));
      const torso = new THREE.Mesh(torsoGeo, coatMat);
      torso.position.y = 1.12;
      torso.scale.set(1.15, 1.0, 0.76);
      const head = new THREE.Mesh(headGeo, skinMat);
      head.position.y = 1.56;
      const hair = new THREE.Mesh(hairGeo, hairMat);
      hair.position.y = 1.58;
      const legL = new THREE.Mesh(legGeo, pantsMat);
      legL.position.set(-0.09, 0.42, 0);
      const legR = new THREE.Mesh(legGeo, pantsMat);
      legR.position.set(0.09, 0.42, 0);
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.y = 2.08;
      ring.visible = false;
      g.add(torso, head, hair, legL, legR, ring);

      // Spread naturally along the illuminated granite harbourfront promenade!
      const x = (Math.random() - 0.5) * 560;
      const z = i < 20 ? -142 + (Math.random() - 0.5) * 26 : -15 + (Math.random() - 0.5) * 3;
      g.position.set(x, 0.16, z);
      this.group.add(g);

      const dir = Math.random() > 0.5 ? 1 : -1;
      this.peds.push({
        mesh: g,
        legL,
        legR,
        ring,
        state: i % 4 === 0 ? 'IDLE' : 'WANDER',
        x,
        z,
        vx: dir * (1.2 + Math.random() * 0.5),
        vz: 0,
        timer: 3 + Math.random() * 6,
        phase: Math.random() * 6,
      });
    }
  }

  public getCount(): number { return this.peds.length; }

  public getWitnessAlert(): { active: boolean; progress: number; pos: { x: number; z: number } | null } {
    return { active: this.activeWitnessPos !== null, progress: this.witnessProgress, pos: this.activeWitnessPos };
  }

  public triggerIncident(pos: THREE.Vector3, isHijack: boolean): void {
    let witnessAssigned = false;
    for (const p of this.peds) {
      const dist = Math.hypot(p.x - pos.x, p.z - pos.z);
      if (dist > 34) continue;
      if (isHijack && !witnessAssigned && dist < 28) {
        p.state = 'WITNESS'; p.timer = 5.2; p.vx = 0; p.vz = 0;
        p.ring.visible = true; this.witnessProgress = 0;
        this.activeWitnessPos = { x: p.x, z: p.z }; witnessAssigned = true;
      } else {
        p.state = 'FLEE'; p.timer = 4.5 + Math.random() * 2;
        const dx = p.x - pos.x; const dz = p.z - pos.z;
        const len = Math.max(0.1, Math.hypot(dx, dz));
        p.vx = (dx / len) * 5.2; p.vz = (dz / len) * 5.2;
      }
    }
  }

  update(dt: number, cameraPos: THREE.Vector3): void {
    this.activeWitnessPos = null;
    for (const p of this.peds) {
      p.timer -= dt;
      if (p.state === 'WITNESS') {
        if (p.timer <= 0) {
          p.state = 'WANDER'; p.ring.visible = false; p.vx = 1.4;
        } else {
          this.activeWitnessPos = { x: p.x, z: p.z };
          this.witnessProgress = Math.min(100, Math.round(((5.2 - p.timer) / 5.2) * 100));
          p.ring.visible = true; p.ring.lookAt(cameraPos);
          p.ring.scale.setScalar(0.95 + Math.sin(p.timer * 10) * 0.14);
        }
      } else if (p.state === 'FLEE') {
        p.x += p.vx * dt; p.z += p.vz * dt;
        if (p.timer <= 0) { p.state = 'WANDER'; p.vx = (Math.random() > 0.5 ? 1 : -1) * 1.4; p.vz = 0; }
      } else if (p.state === 'IDLE') {
        p.mesh.rotation.y = 0;
        if (p.timer <= 0) { p.state = 'WANDER'; p.timer = 5 + Math.random() * 6; p.vx = (Math.random() > 0.5 ? 1 : -1) * 1.3; }
      } else {
        p.x += p.vx * dt; p.z += p.vz * dt;
        if (p.x > 390) p.vx = -Math.abs(p.vx);
        if (p.x < -390) p.vx = Math.abs(p.vx);
        if (p.timer <= 0) { p.state = Math.random() < 0.25 ? 'IDLE' : 'WANDER'; p.timer = 4 + Math.random() * 5; }
      }

      p.z = THREE.MathUtils.clamp(p.z, -162, 235);
      p.mesh.position.set(p.x, 0.16, p.z);
      const spd = Math.hypot(p.vx, p.vz);
      if (spd > 0.2) {
        p.mesh.rotation.y = Math.atan2(-p.vx, -p.vz);
        p.phase += dt * (p.state === 'FLEE' ? 14 : 6.5);
        const amp = p.state === 'FLEE' ? 0.56 : 0.34;
        p.legL.rotation.x = Math.sin(p.phase) * amp;
        p.legR.rotation.x = -Math.sin(p.phase) * amp;
      } else {
        p.legL.rotation.x *= 0.85; p.legR.rotation.x *= 0.85;
      }
    }
  }

  dispose(): void {
    this.peds.forEach((p) => this.group.remove(p.mesh));
    this.peds = [];
    this.disposables.forEach((d) => d.dispose());
  }
}
