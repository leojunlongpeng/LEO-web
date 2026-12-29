import * as THREE from 'three';
import { GuardState, StrikePhase, StrikeType } from './contracts.js';

export function createPlayerGloves(camera, loadedAssets = {}) {
  const group = new THREE.Group();
  camera.add(group);

  const leatherMat = new THREE.MeshPhysicalMaterial({
    color: 0x7c121b,
    roughness: 0.30,
    metalness: 0.04,
    map: loadedAssets.leatherMaps?.map || null,
    normalMap: loadedAssets.leatherMaps?.normalMap || null,
    roughnessMap: loadedAssets.leatherMaps?.roughnessMap || null,
    clearcoat: 0.38,
    clearcoatRoughness: 0.22,
  });

  const wrapMat = new THREE.MeshStandardMaterial({ color: 0xe6e9ef, roughness: 0.85, metalness: 0.0 });
  const skinMat = new THREE.MeshPhysicalMaterial({ color: 0xc28f73, roughness: 0.58, clearcoat: 0.14 });

  function buildGlove(side) {
    const g = new THREE.Group();
    // Main padded knuckle dome
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.088, 22, 18), leatherMat);
    body.scale.set(0.95, 0.92, 1.32);
    body.frustumCulled = false;
    g.add(body);

    // Thumb lock pad
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.028, 0.055, 8, 12), leatherMat);
    thumb.position.set(side * -0.068, -0.015, 0.032);
    thumb.rotation.z = side * 0.42;
    thumb.frustumCulled = false;
    g.add(thumb);

    // Wrist velcro strap & wrap
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.062, 0.09, 18), wrapMat);
    cuff.rotation.x = Math.PI * 0.5;
    cuff.position.set(0, -0.015, 0.105);
    cuff.frustumCulled = false;
    g.add(cuff);

    const strap = new THREE.Mesh(new THREE.CylinderGeometry(0.060, 0.060, 0.036, 18), leatherMat);
    strap.rotation.x = Math.PI * 0.5;
    strap.position.set(0, -0.015, 0.125);
    strap.frustumCulled = false;
    g.add(strap);

    // Forearm hint
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.058, 0.24, 14), skinMat);
    arm.rotation.x = Math.PI * 0.5;
    arm.position.set(0, -0.02, 0.24);
    arm.frustumCulled = false;
    g.add(arm);

    return g;
  }

  const gloveL = buildGlove(-1);
  const gloveR = buildGlove(1);
  group.add(gloveL, gloveR);

  let idleClock = 0;

  function update(dt, snapshot) {
    idleClock += dt;
    const bobY = Math.sin(idleClock * 4.5) * 0.008;
    const guardHigh = snapshot?.player?.guardState === GuardState.HIGH;

    const restLX = guardHigh ? -0.105 : -0.19;
    const restLY = guardHigh ? -0.065 : -0.165;
    const restLZ = guardHigh ? -0.32 : -0.36;

    const restRX = guardHigh ? 0.105 : 0.19;
    const restRY = guardHigh ? -0.065 : -0.165;
    const restRZ = guardHigh ? -0.32 : -0.36;

    gloveL.position.set(restLX, restLY + bobY, restLZ);
    gloveL.rotation.set(0.18, 0.18, -0.22);

    gloveR.position.set(restRX, restRY - bobY, restRZ);
    gloveR.rotation.set(0.18, -0.18, 0.22);

    const st = snapshot?.player?.activeStrike;
    if (st && st.phase !== StrikePhase.IDLE) {
      const p = st.progress || 0;
      const g = st.hand === 'left' ? gloveL : gloveR;
      const sign = st.hand === 'left' ? -1 : 1;

      if (st.phase === StrikePhase.WINDUP) {
        g.position.x = sign * (0.21 + p * 0.07);
        g.position.y = st.type === StrikeType.UPPERCUT ? -0.28 : -0.15;
        g.position.z = -0.30 + p * 0.04;
      } else if (st.phase === StrikePhase.ACTIVE) {
        const arc = Math.sin(p * Math.PI);
        if (st.type === StrikeType.LEFT_HOOK || st.type === StrikeType.RIGHT_HOOK) {
          g.position.x = sign * (0.26 * (1 - p) - 0.06 * p);
          g.position.y = -0.05;
          g.position.z = -0.38 - arc * 0.42;
          g.rotation.y = sign * -0.85 * p;
        } else if (st.type === StrikeType.UPPERCUT) {
          g.position.x = sign * 0.06;
          g.position.y = -0.28 + p * 0.28;
          g.position.z = -0.38 - arc * 0.44;
          g.rotation.x = 0.65 * p;
        } else {
          g.position.x = sign * (0.17 * (1 - p));
          g.position.y = -0.13 + p * 0.08;
          g.position.z = -0.36 - arc * 0.56;
          g.rotation.z = sign * 0.55 * p; // pronation twist
        }
      } else {
        g.position.z = -0.36 - (1 - p) * 0.34;
      }
    }
  }

  return {
    group,
    update,
  };
}
