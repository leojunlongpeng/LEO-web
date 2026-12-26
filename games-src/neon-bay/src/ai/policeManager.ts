import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { MinimapCopDot } from '../store/gameStore';
import { HK_ROAD_WIDTH, HK_ROAD_X, HK_ROAD_Z, HK_WORLD_HALF_X, HkBoxDef } from '../world/hongkong/hkMapData';

interface CopUnit {
  mesh: THREE.Group;
  body: RAPIER.RigidBody;
  redBar: THREE.MeshBasicMaterial;
  blueBar: THREE.MeshBasicMaterial;
  x: number;
  z: number;
  heading: number; // 0 = -Z
  speed: number;
  patrolDir: 1 | -1;
  patrolZ: number;
  active: boolean;
}

interface RoadblockUnit {
  group: THREE.Group;
  bodies: RAPIER.RigidBody[];
  x: number;
  z: number;
}

export interface PoliceTickResult {
  isSpotted: boolean;
  nearestCopDist: number;
  minimapCops: MinimapCopDot[];
  roadblocks: Array<{ x: number; z: number }>;
  activePursuers: number;
}

function makeBattenburgTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 256, 64);
  // Iconic HKPF blue & white checkered side stripe + subtle red waist accent
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#003893' : '#f8fafc';
    ctx.fillRect(i * 32, 18, 32, 22);
    ctx.fillStyle = i % 2 === 1 ? '#003893' : '#f8fafc';
    ctx.fillRect(i * 32, 40, 32, 14);
  }
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 54, 256, 10);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class HkPoliceManager {
  private rapier: typeof RAPIER;
  private world: RAPIER.World;
  private buildings: HkBoxDef[];
  public group = new THREE.Group();
  private cops: CopUnit[] = [];
  private roadblocks: RoadblockUnit[] = [];
  private disposables: Array<{ dispose: () => void }> = [];
  private battenburg: THREE.CanvasTexture;
  private lightPhase = 0;
  private roadblockSpawnedForStars = 0;

  constructor(rapier: typeof RAPIER, world: RAPIER.World, buildings: HkBoxDef[]) {
    this.rapier = rapier;
    this.world = world;
    this.buildings = buildings;
    this.battenburg = makeBattenburgTexture();
    this.disposables.push(this.battenburg);
    this.initPool();
  }

  private createCruiserMesh(): { g: THREE.Group; redBar: THREE.MeshBasicMaterial; blueBar: THREE.MeshBasicMaterial } {
    const g = new THREE.Group();
    const reg = <T extends { dispose: () => void }>(x: T): T => { this.disposables.push(x); return x; };
    const whiteMat = reg(new THREE.MeshPhysicalMaterial({ color: '#f1f5f9', roughness: 0.22, metalness: 0.3, clearcoat: 0.85 }));
    const stripeMat = reg(new THREE.MeshStandardMaterial({ map: this.battenburg, roughness: 0.3 }));
    const glassMat = reg(new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.1, metalness: 0.9 }));
    const darkMat = reg(new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.85 }));
    const redBar = reg(new THREE.MeshBasicMaterial({ color: '#450a0a' }));
    const blueBar = reg(new THREE.MeshBasicMaterial({ color: '#172554' }));

    const chassis = new THREE.Mesh(reg(new THREE.BoxGeometry(1.94, 0.68, 4.78)), whiteMat);
    chassis.position.y = 0.05;
    chassis.castShadow = true;
    const band = new THREE.Mesh(reg(new THREE.BoxGeometry(1.98, 0.34, 4.4)), stripeMat);
    band.position.y = 0.06;
    const cab = new THREE.Mesh(reg(new THREE.BoxGeometry(1.72, 0.56, 2.28)), glassMat);
    cab.position.set(0, 0.64, 0.12);
    const roof = new THREE.Mesh(reg(new THREE.BoxGeometry(1.7, 0.1, 2.15)), whiteMat);
    roof.position.set(0, 0.96, 0.12);

    // Flashing red/blue HKPF LED lightbar
    const barGeo = reg(new THREE.BoxGeometry(0.56, 0.16, 0.28));
    const rMesh = new THREE.Mesh(barGeo, redBar);
    rMesh.position.set(-0.34, 1.09, -0.05);
    const bMesh = new THREE.Mesh(barGeo, blueBar);
    bMesh.position.set(0.34, 1.09, -0.05);

    const hl = new THREE.Mesh(reg(new THREE.BoxGeometry(1.4, 0.14, 0.08)), reg(new THREE.MeshBasicMaterial({ color: '#eef6ff' })));
    hl.position.set(0, 0.14, -2.41);
    const tl = new THREE.Mesh(reg(new THREE.BoxGeometry(1.4, 0.14, 0.08)), reg(new THREE.MeshBasicMaterial({ color: '#ef4444' })));
    tl.position.set(0, 0.14, 2.41);

    const wGeo = reg(new THREE.CylinderGeometry(0.36, 0.36, 0.26, 12));
    wGeo.rotateZ(Math.PI / 2);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const w = new THREE.Mesh(wGeo, darkMat);
        w.position.set(sx * 0.86, -0.26, sz * 1.44);
        g.add(w);
      }
    }

    g.add(chassis, band, cab, roof, rMesh, bMesh, hl, tl);
    return { g, redBar, blueBar };
  }

  private initPool(): void {
    const startSpots: Array<{ x: number; z: number; heading: number; dir: 1 | -1 }> = [
      { x: 110, z: 4.2, heading: Math.PI * 0.5, dir: -1 },
      { x: -160, z: -106.2, heading: -Math.PI * 0.5, dir: 1 },
      { x: 260, z: -4.2, heading: Math.PI * 0.5, dir: -1 },
      { x: -240, z: 106, heading: -Math.PI * 0.5, dir: 1 },
      { x: 180, z: 224, heading: Math.PI * 0.5, dir: -1 },
      { x: -60, z: 216, heading: -Math.PI * 0.5, dir: 1 },
    ];

    startSpots.forEach((sp, idx) => {
      const { g, redBar, blueBar } = this.createCruiserMesh();
      const visible = idx < 2;
      g.visible = visible;
      g.position.set(sp.x, visible ? 0.64 : -40, sp.z);
      g.rotation.y = sp.heading;
      this.group.add(g);

      const body = this.world.createRigidBody(
        this.rapier.RigidBodyDesc.kinematicPositionBased()
          .setTranslation(sp.x, visible ? 0.64 : -40, sp.z)
      );
      this.world.createCollider(this.rapier.ColliderDesc.cuboid(0.95, 0.55, 2.35).setFriction(0.4), body);

      this.cops.push({
        mesh: g,
        body,
        redBar,
        blueBar,
        x: sp.x,
        z: sp.z,
        heading: sp.heading,
        speed: 0,
        patrolDir: sp.dir,
        patrolZ: sp.z,
        active: visible,
      });
    });
  }

  private clearRoadblocks(): void {
    for (const rb of this.roadblocks) {
      this.group.remove(rb.group);
      for (const b of rb.bodies) this.world.removeRigidBody(b);
    }
    this.roadblocks = [];
    this.roadblockSpawnedForStars = 0;
  }

  private spawnRoadblockAhead(playerX: number, playerZ: number): void {
    this.clearRoadblocks();
    // Place up to 2 tactical HKPF roadblocks along Connaught Rd / Des Voeux Rd east of player
    const targets: Array<[number, number]> = [
      [Math.min(280, Math.max(-280, playerX + 125)), 0],
    ];
    if (this.roadblockSpawnedForStars >= 4) {
      targets.push([Math.min(280, Math.max(-280, playerX - 140)), 110]);
    }
    const coneMat = new THREE.MeshBasicMaterial({ color: '#f59e0b' });
    const coneGeo = new THREE.ConeGeometry(0.32, 0.85, 8);
    this.disposables.push(coneMat, coneGeo);

    for (const [rx, rz] of targets) {
      const grp = new THREE.Group();
      const bodies: RAPIER.RigidBody[] = [];
      for (const oz of [-4.6, 4.6]) {
        const { g, redBar, blueBar } = this.createCruiserMesh();
        redBar.color.set('#ff1e3c');
        blueBar.color.set('#2563eb');
        g.position.set(rx, 0.64, rz + oz);
        g.rotation.y = 0.25 * Math.sign(oz);
        grp.add(g);
        const body = this.world.createRigidBody(
          this.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(rx, 0.64, rz + oz)
        );
        this.world.createCollider(this.rapier.ColliderDesc.cuboid(0.98, 0.55, 2.3), body);
        bodies.push(body);
      }
      for (let i = -2; i <= 2; i++) {
        const cone = new THREE.Mesh(coneGeo, coneMat);
        cone.position.set(rx - 4.2, 0.42, rz + i * 2.8);
        grp.add(cone);
      }
      this.group.add(grp);
      this.roadblocks.push({ group: grp, bodies, x: rx, z: rz });
    }
  }

  private pushOutOfBuildings(x: number, z: number): [number, number] {
    let nx = x;
    let nz = z;
    for (const b of this.buildings) {
      const hw = b.w * 0.5 + 2.6;
      const hd = b.d * 0.5 + 2.6;
      const dx = nx - b.x;
      const dz = nz - b.z;
      if (Math.abs(dx) < hw && Math.abs(dz) < hd) {
        if (hw - Math.abs(dx) < hd - Math.abs(dz)) {
          nx = b.x + (dx >= 0 ? hw : -hw);
        } else {
          nz = b.z + (dz >= 0 ? hd : -hd);
        }
      }
    }
    return [nx, nz];
  }

  public resetAll(): void {
    this.clearRoadblocks();
    this.cops.forEach((c, idx) => {
      c.active = idx < 2;
      c.mesh.visible = c.active;
      c.redBar.color.set('#450a0a');
      c.blueBar.color.set('#172554');
      c.speed = 0;
      if (!c.active) {
        c.body.setNextKinematicTranslation({ x: 0, y: -40, z: 0 });
      }
    });
  }

  update(dt: number, stars: number, playerPos: THREE.Vector3): PoliceTickResult {
    this.lightPhase += dt * 9.2;
    const flash = Math.floor(this.lightPhase) % 2 === 0;
    const targetActive = stars === 0 ? 2 : Math.min(this.cops.length, stars + 1);

    // Spawn tactical roadblocks at 3★+
    if (stars >= 3 && this.roadblockSpawnedForStars < stars) {
      this.roadblockSpawnedForStars = stars;
      this.spawnRoadblockAhead(playerPos.x, playerPos.z);
    } else if (stars < 3 && this.roadblocks.length > 0) {
      this.clearRoadblocks();
    }

    let isSpotted = false;
    let nearestCopDist = Infinity;
    const minimapCops: MinimapCopDot[] = [];
    const maxChaseSpeed = stars === 0 ? 9.5 : 15.5 + stars * 2.9; // 18.4 -> 30.0 m/s!

    this.cops.forEach((c, idx) => {
      const shouldBeActive = idx < targetActive;
      if (shouldBeActive && !c.active) {
        c.active = true;
        // Spawn cleanly along nearest main avenue outside close proximity
        const roadZ = HK_ROAD_Z[idx % HK_ROAD_Z.length];
        const spawnDir = idx % 2 === 0 ? -1 : 1;
        c.x = THREE.MathUtils.clamp(playerPos.x + spawnDir * (85 + idx * 18), -HK_WORLD_HALF_X + 40, HK_WORLD_HALF_X - 40);
        c.z = roadZ;
        c.mesh.visible = true;
      } else if (!shouldBeActive && c.active) {
        c.active = false;
        c.mesh.visible = false;
        c.body.setNextKinematicTranslation({ x: 0, y: -40, z: 0 });
      }
      if (!c.active) return;

      if (stars === 0) {
        // Calm patrol along assigned central avenue
        c.redBar.color.set('#450a0a');
        c.blueBar.color.set('#172554');
        c.speed = 8.5;
        c.x += c.patrolDir * c.speed * dt;
        if (c.x > HK_WORLD_HALF_X - 40) c.patrolDir = -1;
        if (c.x < -HK_WORLD_HALF_X + 40) c.patrolDir = 1;
        c.heading = c.patrolDir === 1 ? -Math.PI * 0.5 : Math.PI * 0.5;
      } else {
        // Aggressive flashing pursuit toward player!
        c.redBar.color.set(flash ? '#ff1e3c' : '#3b0812');
        c.blueBar.color.set(flash ? '#0f1d3d' : '#2563eb');

        let dx = playerPos.x - c.x;
        let dz = playerPos.z - c.z;
        const dist = Math.hypot(dx, dz);
        nearestCopDist = Math.min(nearestCopDist, dist);

        // Soft separation so police cruisers fan out like real Hong Kong chase units!
        for (const o of this.cops) {
          if (o === c || !o.active) continue;
          const sx = c.x - o.x;
          const sz = c.z - o.z;
          const sd = Math.hypot(sx, sz);
          if (sd > 0.1 && sd < 8.5) {
            dx += (sx / sd) * 14;
            dz += (sz / sd) * 14;
          }
        }

        const desiredYaw = Math.atan2(-dx, -dz);
        let diff = desiredYaw - c.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        c.heading += diff * Math.min(1, dt * 4.2);

        const targetSpd = dist < 6.4 ? 0 : dist < 9.5 ? maxChaseSpeed * 0.42 : maxChaseSpeed;
        c.speed = THREE.MathUtils.lerp(c.speed, targetSpd, Math.min(1, dt * 5.2));

        const fwdX = -Math.sin(c.heading);
        const fwdZ = -Math.cos(c.heading);
        let nextX = c.x + fwdX * c.speed * dt;
        let nextZ = c.z + fwdZ * c.speed * dt;

        // Tactical box-in hard standoff (6.0m): prevents kinematic depenetration launch explosions!
        const ndx = nextX - playerPos.x;
        const ndz = nextZ - playerPos.z;
        const nDist = Math.hypot(ndx, ndz);
        if (nDist > 0.01 && nDist < 6.0) {
          nextX = playerPos.x + (ndx / nDist) * 6.0;
          nextZ = playerPos.z + (ndz / nDist) * 6.0;
          c.speed = 0;
        }

        const [nx, nz] = this.pushOutOfBuildings(nextX, nextZ);
        c.x = THREE.MathUtils.clamp(nx, -HK_WORLD_HALF_X + 20, HK_WORLD_HALF_X - 20);
        c.z = THREE.MathUtils.clamp(nz, -155, 250);

        // Vision cone check (range 72m, halfAngle 38 deg OR close proximity 22m)
        if (dist < 24) {
          isSpotted = true;
        } else if (dist < 76) {
          const dot = ((playerPos.x - c.x) * fwdX + (playerPos.z - c.z) * fwdZ) / Math.max(0.01, dist);
          if (dot > Math.cos(THREE.MathUtils.degToRad(40))) {
            isSpotted = true;
          }
        }
      }

      const hy = c.heading * 0.5;
      c.mesh.position.set(c.x, 0.64, c.z);
      c.mesh.rotation.y = c.heading;
      c.body.setNextKinematicTranslation({ x: c.x, y: 0.64, z: c.z });
      c.body.setNextKinematicRotation({ x: 0, y: Math.sin(hy), z: 0, w: Math.cos(hy) });

      minimapCops.push({ x: c.x, z: c.z, heading: c.heading, pursuing: stars > 0 });
    });

    // Guard unused road/width imports quietly
    void HK_ROAD_X;
    void HK_ROAD_WIDTH;

    return {
      isSpotted,
      nearestCopDist,
      minimapCops,
      roadblocks: this.roadblocks.map((r) => ({ x: r.x, z: r.z })),
      activePursuers: stars === 0 ? 0 : targetActive,
    };
  }

  dispose(): void {
    this.clearRoadblocks();
    for (const c of this.cops) {
      this.group.remove(c.mesh);
      this.world.removeRigidBody(c.body);
    }
    this.cops = [];
    this.disposables.forEach((d) => d.dispose());
  }
}
