import RAPIER from '@dimforge/rapier3d-compat';
import {
  BUILDINGS,
  OCEAN_START_X,
  OVERPASS_DECKS,
  OVERPASS_PILLARS,
  STUNT_RAMPS,
  WORLD_HALF,
} from '../world/cityConfig';
import { buildRampVertices } from '../world/cityBuilder';

export interface PhysicsContext {
  rapier: typeof RAPIER;
  world: RAPIER.World;
  groundCollider: RAPIER.Collider;
  step: (dt: number) => void;
  dispose: () => void;
}

export async function createPhysicsWorld(): Promise<PhysicsContext> {
  await RAPIER.init();
  const gravity = new RAPIER.Vector3(0.0, -9.81, 0.0);
  const world = new RAPIER.World(gravity);

  // Main static ground slab aligned to y = 0
  const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0));
  const groundCollider = world.createCollider(
    RAPIER.ColliderDesc.cuboid(WORLD_HALF + 120, 1.0, WORLD_HALF + 120).setFriction(0.95).setRestitution(0.05),
    groundBody
  );

  // Invisible ocean shoreline & island perimeter walls so cars never fall off the world
  const walls: Array<[number, number, number, number, number, number]> = [
    [-WORLD_HALF, 15, 0, 2, 16, WORLD_HALF + 40],
    [OCEAN_START_X - 4, 15, 0, 2, 16, WORLD_HALF + 40],
    [0, 15, -WORLD_HALF, WORLD_HALF + 40, 16, 2],
    [0, 15, WORLD_HALF, WORLD_HALF + 40, 16, 2],
  ];
  for (const [x, y, z, hx, hy, hz] of walls) {
    const wb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y, z));
    world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setFriction(0.2), wb);
  }

  // Static building AABBs (matching cityBuilder exactly)
  for (const b of BUILDINGS) {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(b.x, b.h * 0.5, b.z));
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(b.w * 0.5, b.h * 0.5, b.d * 0.5).setFriction(0.35).setRestitution(0.1),
      body
    );
  }

  // Elevated overpass decks & pillars
  for (const od of OVERPASS_DECKS) {
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(od.x, od.yTop - od.thickness * 0.5, od.z)
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(od.w * 0.5, od.thickness * 0.5, od.d * 0.5).setFriction(0.9),
      body
    );
  }
  for (const p of OVERPASS_PILLARS) {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(p.x, p.h * 0.5, p.z));
    world.createCollider(RAPIER.ColliderDesc.cylinder(p.h * 0.5, 1.55).setFriction(0.4), body);
  }

  // 6 Convex-hull stunt ramp wedges (100% vertex-exact match with Three.js wedges!)
  for (const sr of STUNT_RAMPS) {
    const verts = buildRampVertices(sr.w, sr.length, sr.height);
    const desc = RAPIER.ColliderDesc.convexHull(verts);
    if (!desc) continue;
    const halfYaw = sr.yaw * 0.5;
    const rb = world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed()
        .setTranslation(sr.x, 0, sr.z)
        .setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) })
    );
    world.createCollider(desc.setFriction(0.95).setRestitution(0.05), rb);
  }

  return {
    rapier: RAPIER,
    world,
    groundCollider,
    step: (dt: number) => {
      world.timestep = dt;
      world.step();
    },
    dispose: () => {
      world.free();
    },
  };
}
