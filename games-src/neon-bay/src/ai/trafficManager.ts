import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { DrivableVehicleKind, MinimapVehicleDot } from '../store/gameStore';
import { buildHkVehicleBody } from '../vehicles/rolls-royce/rollsRoyceBuilder';
import { HK_VEHICLE_SPECS } from '../vehicles/rolls-royce/rollsRoyceSpec';
import {
  HK_LANE_OFFSET,
  HK_ROAD_X,
  HK_ROAD_Z,
  HK_TRAM_Z,
  HK_WORLD_HALF_X,
} from '../world/hongkong/hkMapData';
import { SignalPhase } from '../world/hongkong/hkCityBuilder';

type TrafficAxis = 'EW' | 'NS';

interface TrafficCar {
  id: number;
  kind: Exclude<DrivableVehicleKind, 'rolls_royce'>;
  mesh: THREE.Group;
  body: RAPIER.RigidBody;
  axis: TrafficAxis;
  dir: 1 | -1; // +1 = +X or +Z; -1 = -X or -Z
  laneCoord: number; // fixed z for EW, fixed x for NS
  x: number;
  z: number;
  speed: number;
  cruiseSpeed: number;
  honkCd: number;
}

export interface HijackTarget {
  id: number;
  kind: Exclude<DrivableVehicleKind, 'rolls_royce'>;
  name: string;
  position: THREE.Vector3;
  yaw: number;
}

export class HkTrafficManager {
  private rapier: typeof RAPIER;
  private world: RAPIER.World;
  public group = new THREE.Group();
  private cars: TrafficCar[] = [];
  private disposables: Array<{ dispose: () => void }> = [];
  private nextId = 1;

  constructor(rapier: typeof RAPIER, world: RAPIER.World) {
    this.rapier = rapier;
    this.world = world;
    this.spawnInitialPool();
  }

  private spawnInitialPool(): void {
    // 20 authentic HK vehicles cruising strictly LEFT-HAND lanes!
    const roster: Array<{ kind: Exclude<DrivableVehicleKind, 'rolls_royce'>; axis: TrafficAxis; dir: 1 | -1; road: number; offset: number }> = [
      // Connaught Rd Central (z=0) — hero boulevard!
      { kind: 'hk_taxi', axis: 'EW', dir: 1, road: 0, offset: -40 },
      { kind: 'hk_bus',  axis: 'EW', dir: -1, road: 0, offset: 60 },
      { kind: 'hk_mpv',  axis: 'EW', dir: 1, road: 0, offset: 140 },
      { kind: 'hk_taxi', axis: 'EW', dir: -1, road: 0, offset: -210 },
      { kind: 'hk_taxi', axis: 'EW', dir: 1, road: 0, offset: -290 },
      // Man Kwong St waterfront (z=-102)
      { kind: 'hk_taxi', axis: 'EW', dir: -1, road: -102, offset: 10 },
      { kind: 'hk_bus',  axis: 'EW', dir: 1, road: -102, offset: -160 },
      { kind: 'hk_mpv',  axis: 'EW', dir: 1, road: -102, offset: 190 },
      // Des Voeux Rd Central (z=110) + Iconic Ding-Ding Trams!
      { kind: 'hk_tram', axis: 'EW', dir: 1, road: HK_TRAM_Z, offset: -180 },
      { kind: 'hk_tram', axis: 'EW', dir: -1, road: HK_TRAM_Z, offset: 165 },
      { kind: 'hk_bus',  axis: 'EW', dir: 1, road: HK_TRAM_Z, offset: 40 },
      { kind: 'hk_taxi', axis: 'EW', dir: -1, road: HK_TRAM_Z, offset: -95 },
      // Queen's Rd Central (z=220)
      { kind: 'hk_taxi', axis: 'EW', dir: 1, road: 220, offset: -120 },
      { kind: 'hk_mpv',  axis: 'EW', dir: -1, road: 220, offset: 120 },
      { kind: 'hk_bus',  axis: 'EW', dir: 1, road: 220, offset: 220 },
      // North-South Cross Streets (Left-hand lanes!)
      { kind: 'hk_taxi', axis: 'NS', dir: 1, road: -150, offset: -50 },
      { kind: 'hk_bus',  axis: 'NS', dir: -1, road: 0, offset: 170 },
      { kind: 'hk_taxi', axis: 'NS', dir: 1, road: 150, offset: -60 },
      { kind: 'hk_mpv',  axis: 'NS', dir: -1, road: 150, offset: 80 },
      { kind: 'hk_taxi', axis: 'NS', dir: 1, road: -300, offset: 40 },
    ];

    for (const r of roster) {
      this.createCar(r.kind, r.axis, r.dir, r.road, r.offset);
    }
  }

  private createCar(
    kind: Exclude<DrivableVehicleKind, 'rolls_royce'>,
    axis: TrafficAxis,
    dir: 1 | -1,
    roadCoord: number,
    along: number
  ): void {
    const s = HK_VEHICLE_SPECS[kind];
    // STRICT Hong Kong Left-Hand Traffic lane offsets:
    // EW +1 (East): roadZ - offset (north side); EW -1 (West): roadZ + offset (south side)
    // NS +1 (South): roadX + offset (east side); NS -1 (North): roadX - offset (west side)
    const laneCoord =
      axis === 'EW'
        ? roadCoord + (dir === 1 ? -HK_LANE_OFFSET : HK_LANE_OFFSET)
        : roadCoord + (dir === 1 ? HK_LANE_OFFSET : -HK_LANE_OFFSET);

    const x = axis === 'EW' ? along : laneCoord;
    const z = axis === 'EW' ? laneCoord : along;
    const yaw = axis === 'EW' ? (dir === 1 ? -Math.PI * 0.5 : Math.PI * 0.5) : (dir === 1 ? Math.PI : 0);

    const mesh = buildHkVehicleBody(kind, this.disposables);
    const yBase = kind === 'hk_bus' || kind === 'hk_tram' ? 0.92 : 0.62;
    mesh.position.set(x, yBase, z);
    mesh.rotation.y = yaw;
    this.group.add(mesh);

    const hy = yaw * 0.5;
    const body = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(x, yBase, z)
        .setRotation({ x: 0, y: Math.sin(hy), z: 0, w: Math.cos(hy) })
    );
    this.world.createCollider(
      this.rapier.ColliderDesc.cuboid(s.chassisW * 0.48, s.chassisH * 0.48, s.chassisL * 0.48).setFriction(0.4),
      body
    );

    const cruise = kind === 'hk_tram' ? 7.2 : kind === 'hk_bus' ? 9.5 : kind === 'hk_taxi' ? 12.8 : 11.4;
    this.cars.push({
      id: this.nextId++,
      kind,
      mesh,
      body,
      axis,
      dir,
      laneCoord,
      x,
      z,
      speed: cruise * 0.6,
      cruiseSpeed: cruise,
      honkCd: 0,
    });
  }

  public getCount(): number {
    return this.cars.length;
  }

  public getMinimapDots(): MinimapVehicleDot[] {
    return this.cars.map((c) => ({ x: c.x, z: c.z, kind: c.kind }));
  }

  public findNearestHijackable(pos: THREE.Vector3, maxDist = 6.2): HijackTarget | null {
    let best: HijackTarget | null = null;
    let bestD = maxDist;
    for (const c of this.cars) {
      const d = Math.hypot(c.x - pos.x, c.z - pos.z);
      if (d < bestD) {
        bestD = d;
        const yaw = c.axis === 'EW' ? (c.dir === 1 ? -Math.PI * 0.5 : Math.PI * 0.5) : (c.dir === 1 ? Math.PI : 0);
        best = {
          id: c.id,
          kind: c.kind,
          name: HK_VEHICLE_SPECS[c.kind].name,
          position: new THREE.Vector3(c.x, 0.9, c.z),
          yaw,
        };
      }
    }
    return best;
  }

  public hijackCar(id: number): HijackTarget | null {
    const idx = this.cars.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    const c = this.cars[idx];
    const yaw = c.axis === 'EW' ? (c.dir === 1 ? -Math.PI * 0.5 : Math.PI * 0.5) : (c.dir === 1 ? Math.PI : 0);
    const info: HijackTarget = {
      id: c.id,
      kind: c.kind,
      name: HK_VEHICLE_SPECS[c.kind].name,
      position: new THREE.Vector3(c.x, 1.05, c.z),
      yaw,
    };
    this.group.remove(c.mesh);
    this.world.removeRigidBody(c.body);
    this.cars.splice(idx, 1);
    return info;
  }

  update(
    dt: number,
    phase: SignalPhase,
    playerPos: THREE.Vector3,
    onBlockedHonk: (kind: DrivableVehicleKind) => void
  ): void {
    const ewStop = phase !== 'EW_GREEN';
    const nsStop = phase !== 'NS_GREEN';

    for (const c of this.cars) {
      c.honkCd = Math.max(0, c.honkCd - dt);
      let mustStop = false;
      let blockedByPlayer = false;
      const spec = HK_VEHICLE_SPECS[c.kind];
      const safeDist = spec.chassisL * 0.65 + 5.8;

      // 1. Obey HK intersection traffic lights before entering yellow box
      const junctions = c.axis === 'EW' ? HK_ROAD_X : HK_ROAD_Z;
      const along = c.axis === 'EW' ? c.x : c.z;
      const redNow = c.axis === 'EW' ? ewStop : nsStop;
      if (redNow) {
        for (const j of junctions) {
          const distAhead = (j - along) * c.dir;
          if (distAhead > 11 && distAhead < 22) {
            mustStop = true;
            break;
          }
        }
      }

      // 2. Yield to player vehicle/character blocking the lane
      const pdx = playerPos.x - c.x;
      const pdz = playerPos.z - c.z;
      const fwdDistP = c.axis === 'EW' ? pdx * c.dir : pdz * c.dir;
      const latDistP = c.axis === 'EW' ? Math.abs(pdz) : Math.abs(pdx);
      if (fwdDistP > 0 && fwdDistP < safeDist + 2.5 && latDistP < 3.4) {
        mustStop = true;
        blockedByPlayer = true;
      }

      // 3. Yield to leading AI vehicle in same lane
      if (!mustStop) {
        for (const o of this.cars) {
          if (o === c || o.axis !== c.axis || o.dir !== c.dir) continue;
          if (Math.abs(o.laneCoord - c.laneCoord) > 2.2) continue;
          const dist = ((c.axis === 'EW' ? o.x : o.z) - along) * c.dir;
          if (dist > 0 && dist < safeDist + HK_VEHICLE_SPECS[o.kind].chassisL * 0.5) {
            mustStop = true;
            break;
          }
        }
      }

      const targetSpeed = mustStop ? 0 : c.cruiseSpeed;
      c.speed = THREE.MathUtils.lerp(c.speed, targetSpeed, Math.min(1, dt * (mustStop ? 4.8 : 2.1)));

      if (blockedByPlayer && c.speed < 1.5 && c.honkCd <= 0 && Math.hypot(pdx, pdz) < 16) {
        c.honkCd = 4.2 + Math.random() * 2.5;
        onBlockedHonk(c.kind);
      }

      if (c.axis === 'EW') {
        c.x += c.dir * c.speed * dt;
        if (c.x > HK_WORLD_HALF_X - 24) c.x = -HK_WORLD_HALF_X + 26;
        if (c.x < -HK_WORLD_HALF_X + 24) c.x = HK_WORLD_HALF_X - 26;
      } else {
        c.z += c.dir * c.speed * dt;
        if (c.z > 246) c.z = -112;
        if (c.z < -114) c.z = 244;
      }

      const yBase = c.kind === 'hk_bus' || c.kind === 'hk_tram' ? 0.92 : 0.62;
      c.mesh.position.set(c.x, yBase, c.z);
      c.body.setNextKinematicTranslation({ x: c.x, y: yBase, z: c.z });
    }
  }

  dispose(): void {
    for (const c of this.cars) {
      this.group.remove(c.mesh);
      this.world.removeRigidBody(c.body);
    }
    this.cars = [];
    this.disposables.forEach((d) => d.dispose());
  }
}
