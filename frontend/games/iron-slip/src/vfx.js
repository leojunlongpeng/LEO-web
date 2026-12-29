import * as THREE from 'three';
import { CombatEventType, GTAO_EXCLUDE_TAG } from './contracts.js';

const SWEAT_POOL = 96;
const SPARK_POOL = 80;

export function createVfx(scene) {
  const group = new THREE.Group();
  scene.add(group);

  // Glossy 3D sweat droplet InstancedMesh
  const dropGeo = new THREE.SphereGeometry(0.014, 6, 5);
  const dropMat = new THREE.MeshPhysicalMaterial({
    color: 0xe6f4ff,
    roughness: 0.05,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    transparent: true,
    opacity: 0.85,
  });
  const sweatMesh = new THREE.InstancedMesh(dropGeo, dropMat, SWEAT_POOL);
  sweatMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  sweatMesh.userData[GTAO_EXCLUDE_TAG] = true;
  group.add(sweatMesh);

  // Additive impact sparks Points
  const sparkPositions = new Float32Array(SPARK_POOL * 3);
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPositions, 3));
  const sparkMat = new THREE.PointsMaterial({
    color: 0xffd58a,
    size: 0.055,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const sparkPoints = new THREE.Points(sparkGeo, sparkMat);
  sparkPoints.userData[GTAO_EXCLUDE_TAG] = true;
  group.add(sparkPoints);

  const drops = Array.from({ length: SWEAT_POOL }, () => ({
    life: 0,
    maxLife: 1,
    pos: new THREE.Vector3(0, -10, 0),
    vel: new THREE.Vector3(),
    scale: 1,
  }));
  let dropCursor = 0;

  const sparks = Array.from({ length: SPARK_POOL }, () => ({
    life: 0,
    pos: new THREE.Vector3(0, -10, 0),
    vel: new THREE.Vector3(),
  }));
  let sparkCursor = 0;

  const dummy = new THREE.Object3D();

  // Initialize hidden offscreen
  for (let i = 0; i < SWEAT_POOL; i++) {
    dummy.position.set(0, -10, 0);
    dummy.scale.setScalar(0.001);
    dummy.updateMatrix();
    sweatMesh.setMatrixAt(i, dummy.matrix);
    sparkPositions[i * 3 + 1] = -10;
  }
  sweatMesh.instanceMatrix.needsUpdate = true;

  function spawnSweatBurst(origin, count, dirX = 0, power = 1.0) {
    for (let i = 0; i < count; i++) {
      const d = drops[dropCursor];
      dropCursor = (dropCursor + 1) % SWEAT_POOL;
      d.life = 0.55 + Math.random() * 0.55;
      d.maxLife = d.life;
      d.pos.copy(origin).add(
        new THREE.Vector3((Math.random() - 0.5) * 0.14, (Math.random() - 0.5) * 0.12, 0.08)
      );
      d.vel.set(
        (dirX * 1.4 + (Math.random() - 0.5) * 2.1) * power,
        (1.0 + Math.random() * 1.8) * power,
        (0.4 + Math.random() * 1.4) * power
      );
      d.scale = 0.65 + Math.random() * 0.9;
    }
  }

  function spawnSparkBurst(origin, count, power = 1.0) {
    for (let i = 0; i < count; i++) {
      const s = sparks[sparkCursor];
      sparkCursor = (sparkCursor + 1) % SPARK_POOL;
      s.life = 0.18 + Math.random() * 0.18;
      s.pos.copy(origin);
      s.vel.set(
        (Math.random() - 0.5) * 4.2 * power,
        (Math.random() - 0.25) * 3.8 * power,
        (Math.random() - 0.2) * 3.2 * power
      );
    }
  }

  function update(dt, snapshot, rig) {
    if (snapshot?.events?.length) {
      const headPos = rig?.getHeadWorldPos?.() || new THREE.Vector3(0, 1.65, -1.25);
      for (const ev of snapshot.events) {
        if (ev.type === CombatEventType.HIT_COUNTER) {
          const dir = ev.hand === 'left' ? 1 : -1;
          spawnSweatBurst(headPos, 28, dir, 1.45);
          spawnSparkBurst(headPos, 24, 1.35);
        } else if (ev.type === CombatEventType.HIT_CLEAN && ev.who === 'opponent') {
          const dir = ev.hand === 'left' ? 1 : -1;
          spawnSweatBurst(headPos, 16, dir, 1.0);
          spawnSparkBurst(headPos, 10, 0.9);
        } else if (ev.type === CombatEventType.HIT_BLOCKED) {
          spawnSparkBurst(headPos.clone().add(new THREE.Vector3(0, -0.05, 0.22)), 8, 0.75);
        }
      }
    }

    // Update sweat droplets
    let dirtySweat = false;
    for (let i = 0; i < SWEAT_POOL; i++) {
      const d = drops[i];
      if (d.life <= 0) continue;
      dirtySweat = true;
      d.life -= dt;
      if (d.life <= 0) {
        dummy.position.set(0, -10, 0);
        dummy.scale.setScalar(0.001);
        dummy.updateMatrix();
        sweatMesh.setMatrixAt(i, dummy.matrix);
        continue;
      }
      d.vel.y -= 9.8 * dt;
      d.pos.addScaledVector(d.vel, dt);
      const lifeRatio = d.life / d.maxLife;
      dummy.position.copy(d.pos);
      dummy.scale.setScalar(d.scale * (0.4 + 0.6 * lifeRatio));
      dummy.updateMatrix();
      sweatMesh.setMatrixAt(i, dummy.matrix);
    }
    if (dirtySweat) sweatMesh.instanceMatrix.needsUpdate = true;

    // Update sparks
    const posArr = sparkGeo.attributes.position.array;
    let dirtySparks = false;
    for (let i = 0; i < SPARK_POOL; i++) {
      const s = sparks[i];
      if (s.life <= 0) continue;
      dirtySparks = true;
      s.life -= dt;
      if (s.life <= 0) {
        posArr[i * 3 + 1] = -10;
        continue;
      }
      s.pos.addScaledVector(s.vel, dt);
      s.vel.multiplyScalar(Math.max(0, 1 - dt * 5.0));
      posArr[i * 3] = s.pos.x;
      posArr[i * 3 + 1] = s.pos.y;
      posArr[i * 3 + 2] = s.pos.z;
    }
    if (dirtySparks) sparkGeo.attributes.position.needsUpdate = true;
  }

  return {
    update,
    getGtaoExcludedObjects: () => [sweatMesh, sparkPoints],
  };
}
