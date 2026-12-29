import * as THREE from 'three';
import { GuardState, StrikePhase, StrikeType } from './contracts.js';

function createIrisTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#e8eaee';
  ctx.fillRect(0, 0, 128, 128);
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 34);
  grad.addColorStop(0, '#0a0c10');
  grad.addColorStop(0.28, '#1b3650');
  grad.addColorStop(0.75, '#46749e');
  grad.addColorStop(1, '#101822');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(64, 64, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#050608';
  ctx.beginPath();
  ctx.arc(64, 64, 13, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSkinMaterial(loadedAssets) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xc9967a,
    roughness: 0.56,
    metalness: 0.0,
    normalMap: loadedAssets.skinMicroNormal || null,
    normalScale: new THREE.Vector2(0.28, 0.28),
    clearcoat: 0.08,
    clearcoatRoughness: 0.26,
    clearcoatNormalMap: loadedAssets.sweatNormal || null,
    clearcoatNormalScale: new THREE.Vector2(0.35, 0.35),
    vertexColors: false,
  });

  // Patch C: strict program cache key isolation
  mat.customProgramCacheKey = () => 'ironslip_skin_sss_v1';
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `
      #include <lights_fragment_end>
      float rimSSS = pow(clamp(1.0 - max(dot(geometryNormal, geometryViewDir), 0.0), 0.0, 1.0), 2.3);
      float lightLum = clamp(dot(reflectedLight.directDiffuse, vec3(0.299, 0.587, 0.114)), 0.0, 1.2);
      vec3 sssBlood = vec3(0.42, 0.075, 0.03) * material.diffuseColor;
      reflectedLight.directDiffuse += sssBlood * (0.18 + 0.48 * rimSSS) * (0.35 + 0.65 * lightLum);
      `
    );
  };
  return mat;
}

// Patch D: NaN-safe 2-Bone Analytical IK solver
export function solveTwoBoneIK(shoulder, target, len1, len2, poleDir) {
  const v = new THREE.Vector3().subVectors(target, shoulder);
  const rawLen = v.length();
  const u = rawLen > 1e-5 ? v.divideScalar(rawLen) : new THREE.Vector3(0, 0, 1);
  const d = THREE.MathUtils.clamp(rawLen, 0.05, len1 + len2 - 0.004);
  const cosAlpha = THREE.MathUtils.clamp((len1 * len1 + d * d - len2 * len2) / (2 * len1 * d), -1.0, 1.0);
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  const pProj = poleDir.clone().sub(u.clone().multiplyScalar(poleDir.dot(u)));
  const pPerp = pProj.lengthSq() > 1e-6 ? pProj.normalize() : new THREE.Vector3(0, -1, 0);

  return new THREE.Vector3()
    .copy(shoulder)
    .addScaledVector(u, len1 * cosAlpha)
    .addScaledVector(pPerp, len1 * sinAlpha);
}

function alignBone(mesh, start, end) {
  const dir = new THREE.Vector3().subVectors(end, start);
  const len = Math.max(0.01, dir.length());
  mesh.position.copy(start).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  mesh.scale.set(1, len, 1);
}

export function createOpponentRig(scene, loadedAssets = {}) {
  const group = new THREE.Group();
  group.position.set(0, 0, -1.25);
  scene.add(group);

  const skinMat = createSkinMaterial(loadedAssets);
  const shortsMat = new THREE.MeshPhysicalMaterial({ color: 0x162238, roughness: 0.42, metalness: 0.15, sheen: 0.6 });
  const gloveMat = new THREE.MeshPhysicalMaterial({
    color: 0x19386b,
    roughness: 0.34,
    metalness: 0.05,
    map: loadedAssets.leatherMaps?.map || null,
    normalMap: loadedAssets.leatherMaps?.normalMap || null,
    roughnessMap: loadedAssets.leatherMaps?.roughnessMap || null,
    clearcoat: 0.32,
  });

  // Pelvis & Torso hierarchy
  const pelvis = new THREE.Group();
  pelvis.position.set(0, 0.98, 0);
  group.add(pelvis);

  const shorts = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.23, 0.38, 18), shortsMat);
  shorts.castShadow = true;
  pelvis.add(shorts);

  const torso = new THREE.Group();
  torso.position.set(0, 0.16, 0);
  pelvis.add(torso);

  // Sculpted continuous upper torso (ribcage + lats + chest)
  const chest = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.34, 10, 20), skinMat);
  chest.position.set(0, 0.29, 0);
  chest.scale.set(1.18, 1.0, 0.78);
  chest.castShadow = true;
  torso.add(chest);

  const pecGeo = new THREE.SphereGeometry(0.115, 16, 12);
  const pecL = new THREE.Mesh(pecGeo, skinMat);
  pecL.position.set(-0.105, 0.39, 0.135);
  pecL.scale.set(1.1, 0.72, 0.58);
  torso.add(pecL);
  const pecR = pecL.clone();
  pecR.position.x = 0.105;
  torso.add(pecR);

  // Shoulders / Deltoids
  const shoulderOffsetL = new THREE.Vector3(-0.27, 0.45, 0.0);
  const shoulderOffsetR = new THREE.Vector3(0.27, 0.45, 0.0);
  const deltL = new THREE.Mesh(new THREE.SphereGeometry(0.095, 14, 12), skinMat);
  deltL.position.copy(shoulderOffsetL);
  deltL.castShadow = true;
  torso.add(deltL);
  const deltR = deltL.clone();
  deltR.position.copy(shoulderOffsetR);
  torso.add(deltR);

  // Neck & Head
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.088, 0.14, 14), skinMat);
  neck.position.set(0, 0.55, 0.01);
  neck.castShadow = true;
  torso.add(neck);

  const head = new THREE.Group();
  head.position.set(0, 0.69, 0.02);
  torso.add(head);

  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.128, 24, 20), skinMat);
  skull.scale.set(0.88, 1.08, 0.96);
  skull.castShadow = true;
  head.add(skull);

  const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.088, 16, 12), skinMat);
  jaw.position.set(0, -0.072, 0.032);
  jaw.scale.set(0.88, 0.78, 0.92);
  head.add(jaw);

  // Buzz-cut scalp
  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.126, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.52),
    new THREE.MeshStandardMaterial({ color: 0x221b17, roughness: 0.92 })
  );
  hair.position.set(0, 0.015, -0.01);
  hair.scale.set(0.89, 1.05, 0.96);
  head.add(hair);

  // Nose & Brow
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.06, 8), skinMat);
  nose.rotation.x = Math.PI * 0.5;
  nose.position.set(0, -0.006, 0.13);
  head.add(nose);

  // Dual-layer Wet Eyes
  const irisTex = createIrisTexture();
  const eyeBallMat = new THREE.MeshStandardMaterial({ map: irisTex, roughness: 0.18 });
  const corneaMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.18,
    roughness: 0.02,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    ior: 1.4,
  });

  function buildEye(x) {
    const g = new THREE.Group();
    g.position.set(x, 0.022, 0.105);
    const inner = new THREE.Mesh(new THREE.SphereGeometry(0.017, 14, 12), eyeBallMat);
    const outer = new THREE.Mesh(new THREE.SphereGeometry(0.0182, 14, 12), corneaMat);
    g.add(inner, outer);
    head.add(g);
    return g;
  }
  const eyeL = buildEye(-0.042);
  const eyeR = buildEye(0.042);

  // Bruise / Swelling Overlay decals
  const bruiseMatL = new THREE.MeshBasicMaterial({ color: 0x5c1a2e, transparent: true, opacity: 0.0 });
  const bruiseL = new THREE.Mesh(new THREE.SphereGeometry(0.036, 10, 8), bruiseMatL);
  bruiseL.position.set(-0.062, -0.015, 0.095);
  bruiseL.scale.set(1.0, 0.7, 0.35);
  head.add(bruiseL);

  const bruiseMatR = new THREE.MeshBasicMaterial({ color: 0x5c1a2e, transparent: true, opacity: 0.0 });
  const bruiseR = bruiseL.clone();
  bruiseR.material = bruiseMatR;
  bruiseR.position.x = 0.062;
  head.add(bruiseR);

  // Arms (2-Bone IK driven meshes in world/group space)
  const upperArmGeo = new THREE.CylinderGeometry(0.052, 0.062, 1, 12);
  const forearmGeo = new THREE.CylinderGeometry(0.044, 0.052, 1, 12);
  const upperArmL = new THREE.Mesh(upperArmGeo, skinMat);
  const forearmL = new THREE.Mesh(forearmGeo, skinMat);
  const upperArmR = new THREE.Mesh(upperArmGeo, skinMat);
  const forearmR = new THREE.Mesh(forearmGeo, skinMat);
  [upperArmL, forearmL, upperArmR, forearmR].forEach((m) => {
    m.castShadow = true;
    group.add(m);
  });

  const gloveGeo = new THREE.SphereGeometry(0.115, 18, 16);
  const gloveL = new THREE.Mesh(gloveGeo, gloveMat);
  gloveL.scale.set(0.95, 1.05, 1.25);
  gloveL.castShadow = true;
  group.add(gloveL);

  const gloveR = gloveL.clone();
  group.add(gloveR);

  // Legs
  const legGeo = new THREE.CapsuleGeometry(0.088, 0.65, 8, 14);
  const legL = new THREE.Mesh(legGeo, skinMat);
  legL.position.set(-0.14, 0.5, -0.04);
  legL.castShadow = true;
  group.add(legL);
  const legR = legL.clone();
  legR.position.set(0.14, 0.5, 0.06);
  group.add(legR);

  let idleClock = 0;
  let koFall = 0;

  function resetForRound() {
    koFall = 0;
    group.rotation.set(0, 0, 0);
    group.position.set(0, 0, -1.25);
  }

  function update(dt, snapshot) {
    idleClock += dt;
    const opp = snapshot?.opponent;
    if (!opp) return;

    // Dynamic sweat clearcoat progression (0.08 -> 0.92)
    skinMat.clearcoat = THREE.MathUtils.clamp(opp.sweatLevel ?? 0.08, 0.08, 0.92);
    bruiseMatL.opacity = (opp.damageMap?.leftCheek || 0) * 0.55;
    bruiseMatR.opacity = (opp.damageMap?.rightCheek || 0) * 0.55;

    // Knockout dramatic fall
    if (opp.isKnockedOut) {
      koFall = Math.min(1, koFall + dt * 1.15);
      group.rotation.x = -koFall * 1.38;
      group.position.y = -koFall * 0.42;
      group.position.z = -1.25 - koFall * 0.45;
      return;
    }

    // Breathing + Boxing bounce
    const bob = Math.sin(idleClock * 5.2) * 0.025;
    pelvis.position.y = 0.98 + bob;
    torso.rotation.y = Math.sin(idleClock * 2.1) * 0.07;

    // Hit reaction snapback
    const hr = opp.hitReaction || { dirX: 0, dirY: 0, intensity: 0 };
    head.rotation.y = hr.dirX * hr.intensity * 0.55;
    head.rotation.x = -hr.dirY * hr.intensity * 0.42;
    torso.rotation.x = -hr.intensity * 0.14;

    // Eye tracking toward player camera center
    const px = snapshot?.player?.headOffset?.x || 0;
    eyeL.rotation.y = THREE.MathUtils.clamp(px * 0.35, -0.25, 0.25);
    eyeR.rotation.y = eyeL.rotation.y;

    // Compute world-relative shoulder points inside `group`
    torso.updateMatrixWorld(true);
    const sL = shoulderOffsetL.clone().applyMatrix4(torso.matrixWorld).sub(group.position);
    const sR = shoulderOffsetR.clone().applyMatrix4(torso.matrixWorld).sub(group.position);

    // Default boxing high guard targets
    const isGuard = opp.guardState === GuardState.HIGH;
    const tL = new THREE.Vector3(-0.14, isGuard ? 1.62 : 1.50, isGuard ? 0.32 : 0.36);
    const tR = new THREE.Vector3(0.14, isGuard ? 1.62 : 1.50, isGuard ? 0.32 : 0.38);

    // Active opponent strike arc
    const st = opp.activeStrike;
    if (st && st.phase !== StrikePhase.IDLE) {
      const p = st.progress || 0;
      const isLeft = st.hand === 'left';
      const target = isLeft ? tL : tR;
      const windX = isLeft ? -0.32 : 0.32;
      if (st.phase === StrikePhase.WINDUP) {
        torso.rotation.y = (isLeft ? 0.28 : -0.28) * p;
        target.x = windX * (0.6 + 0.5 * p);
        target.y = st.type === StrikeType.UPPERCUT ? 1.15 : 1.54;
        target.z = 0.24 - 0.12 * p;
      } else if (st.phase === StrikePhase.ACTIVE) {
        torso.rotation.y = (isLeft ? -0.35 : 0.35) * p;
        target.x = isLeft ? 0.04 : -0.04;
        target.y = st.type === StrikeType.UPPERCUT ? 1.68 : 1.56;
        target.z = st.isFeint ? 0.52 : 1.05;
      } else {
        target.z = 0.9 - p * 0.52;
      }
    }

    const L1 = 0.31;
    const L2 = 0.30;
    const eL = solveTwoBoneIK(sL, tL, L1, L2, new THREE.Vector3(-0.5, -0.8, 0.2));
    const eR = solveTwoBoneIK(sR, tR, L1, L2, new THREE.Vector3(0.5, -0.8, 0.2));

    alignBone(upperArmL, sL, eL);
    alignBone(forearmL, eL, tL);
    gloveL.position.copy(tL);

    alignBone(upperArmR, sR, eR);
    alignBone(forearmR, eR, tR);
    gloveR.position.copy(tR);
  }

  return {
    group,
    update,
    getHeadWorldPos: () => head.getWorldPosition(new THREE.Vector3()),
    getGloveWorldPos: (hand) => (hand === 'left' ? gloveL : gloveR).getWorldPosition(new THREE.Vector3()),
    resetForRound,
  };
}
