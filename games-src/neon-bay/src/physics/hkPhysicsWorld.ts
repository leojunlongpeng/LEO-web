import RAPIER from '@dimforge/rapier3d-compat';
import {
  HK_HARBOUR_EDGE_Z,
  HK_PEAK_START_Z,
  HK_WORLD_HALF_X,
  HkBoxDef,
} from '../world/hongkong/hkMapData';

export interface HkPhysicsContext {
  rapier: typeof RAPIER;
  world: RAPIER.World;
  step: (dt: number) => void;
  dispose: () => void;
}

export async function createHkPhysicsWorld(colliders: HkBoxDef[]): Promise<HkPhysicsContext> {
  await RAPIER.init();
  const world = new RAPIER.World(new RAPIER.Vector3(0.0, -9.81, 0.0));

  // Main Central ground slab (top face at y = 0)
  const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1.0, 60));
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(HK_WORLD_HALF_X + 120, 1.0, 340).setFriction(0.95).setRestitution(0.04),
    groundBody
  );

  // Invisible seawall / foothills / island bounds so neither Rolls-Royce nor player falls off!
  const bounds: Array<[number, number, number, number, number, number]> = [
    [0, 10, HK_HARBOUR_EDGE_Z + 1, HK_WORLD_HALF_X + 60, 12, 1.2],
    [0, 10, HK_PEAK_START_Z - 14, HK_WORLD_HALF_X + 60, 12, 2.0],
    [-HK_WORLD_HALF_X + 10, 10, 50, 2, 12, 260],
    [HK_WORLD_HALF_X - 10, 10, 50, 2, 12, 260],
  ];
  for (const [x, y, z, hx, hy, hz] of bounds) {
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y, z));
    world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setFriction(0.25), rb);
  }

  // Static building AABBs (matching hkCityBuilder exactly)
  for (const b of colliders) {
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(b.x, b.h * 0.5, b.z));
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(b.w * 0.5, b.h * 0.5, b.d * 0.5).setFriction(0.35).setRestitution(0.06),
      rb
    );
  }

  return {
    rapier: RAPIER,
    world,
    step: (dt: number) => {
      world.timestep = dt;
      world.step();
    },
    dispose: () => world.free(),
  };
}
