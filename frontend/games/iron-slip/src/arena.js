import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { GTAO_EXCLUDE_TAG } from './contracts.js';

export function createArena(scene, loadedAssets = {}) {
  RectAreaLightUniformsLib.init();

  const group = new THREE.Group();
  scene.add(group);
  const gtaoExcluded = [];

  if (loadedAssets.envMap) {
    scene.environment = loadedAssets.envMap;
    scene.environmentIntensity = 0.72;
  }

  scene.background = new THREE.Color(0x06070a);
  scene.fog = new THREE.FogExp2(0x07090d, 0.055);

  // Canvas Ring Floor (6m x 6m)
  const floorMat = new THREE.MeshStandardMaterial({
    color: 0x262c36,
    roughness: 0.78,
    metalness: 0.04,
    map: loadedAssets.canvasMaps?.map || null,
    normalMap: loadedAssets.canvasMaps?.normalMap || null,
    normalScale: new THREE.Vector2(0.55, 0.55),
  });
  const floor = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.9, 6.4), floorMat);
  floor.position.set(0, -0.45, 0);
  floor.receiveShadow = true;
  group.add(floor);

  // Painted center logo decal ring
  const ringMark = new THREE.Mesh(
    new THREE.RingGeometry(1.15, 1.24, 64),
    new THREE.MeshBasicMaterial({ color: 0xb91c26, transparent: true, opacity: 0.55, side: THREE.DoubleSide })
  );
  ringMark.rotation.x = -Math.PI / 2;
  ringMark.position.y = 0.004;
  group.add(ringMark);

  // Outer dark arena floor
  const outerFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(46, 46),
    new THREE.MeshStandardMaterial({ color: 0x050608, roughness: 0.95, metalness: 0.0 })
  );
  outerFloor.rotation.x = -Math.PI / 2;
  outerFloor.position.y = -0.9;
  group.add(outerFloor);

  // 4 Corner Posts + Turnbuckles + Elastic Ropes
  const postMat = new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.35, metalness: 0.8 });
  const padColors = [0xa81b25, 0x1f4b99, 0xe8edf2, 0xe8edf2];
  const ropeMeshes = [];
  const postPos = [
    [-3.05, -3.05],
    [3.05, -3.05],
    [3.05, 3.05],
    [-3.05, 3.05],
  ];

  postPos.forEach(([px, pz], i) => {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 1.65, 16), postMat);
    post.position.set(px, 0.82, pz);
    post.castShadow = true;
    group.add(post);

    const pad = new THREE.Mesh(
      new THREE.CylinderGeometry(0.095, 0.095, 0.95, 12),
      new THREE.MeshStandardMaterial({ color: padColors[i], roughness: 0.45, metalness: 0.1 })
    );
    pad.position.set(px * 0.96, 0.78, pz * 0.96);
    group.add(pad);
  });

  const ropeHeights = [0.45, 0.82, 1.19];
  const ropeColors = [0xb91c26, 0xd8dee6, 0x1f4b99];
  for (let h = 0; h < ropeHeights.length; h++) {
    const y = ropeHeights[h];
    const rMat = new THREE.MeshStandardMaterial({ color: ropeColors[h], roughness: 0.55, metalness: 0.08 });
    for (let s = 0; s < 4; s++) {
      const a = postPos[s];
      const b = postPos[(s + 1) % 4];
      const curve = new THREE.LineCurve3(new THREE.Vector3(a[0], y, a[1]), new THREE.Vector3(b[0], y, b[1]));
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.024, 8, false), rMat);
      mesh.castShadow = true;
      mesh.userData.baseY = y;
      group.add(mesh);
      ropeMeshes.push(mesh);
    }
  }

  // Overhead Lighting Rig: 4 RectAreaLight LED Softboxes
  const rigY = 4.6;
  const softboxPositions = [
    [-1.4, rigY, -1.4],
    [1.4, rigY, -1.4],
    [-1.4, rigY, 1.4],
    [1.4, rigY, 1.4],
  ];
  const panelMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xf0f4ff,
    emissiveIntensity: 2.2,
    roughness: 0.2,
  });
  softboxPositions.forEach(([x, y, z]) => {
    const rectLight = new THREE.RectAreaLight(0xfff6eb, 5.5, 1.9, 1.1);
    rectLight.position.set(x, y, z);
    rectLight.lookAt(0, 1.1, 0);
    group.add(rectLight);

    const panel = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.1), panelMat);
    panel.position.set(x, y + 0.02, z);
    panel.rotation.x = Math.PI / 2;
    group.add(panel);
  });

  // Main Overhead Shadow-Casting SpotLight (2048x2048 PCFSoftShadowMap)
  const keySpot = new THREE.SpotLight(0xfff3e0, 52, 18, Math.PI * 0.34, 0.48, 1.3);
  keySpot.position.set(0.4, 5.4, 0.8);
  keySpot.target.position.set(0, 0.9, -0.3);
  keySpot.castShadow = true;
  keySpot.shadow.mapSize.set(2048, 2048);
  keySpot.shadow.camera.near = 1.0;
  keySpot.shadow.camera.far = 11.5;
  keySpot.shadow.bias = -0.00035;
  keySpot.shadow.normalBias = 0.025;
  group.add(keySpot);
  group.add(keySpot.target);

  // Cool Cyan / Warm Amber Rim Lights for SSS & dramatic silhouettes
  const rimCool = new THREE.DirectionalLight(0x6bb8ff, 2.4);
  rimCool.position.set(-4.5, 3.2, -3.5);
  group.add(rimCool);

  const rimWarm = new THREE.DirectionalLight(0xff9c4a, 1.9);
  rimWarm.position.set(4.2, 2.8, -2.5);
  group.add(rimWarm);

  const hemi = new THREE.HemisphereLight(0x3a4b6a, 0x1a1412, 0.65);
  group.add(hemi);

  // Pseudo Volumetric Light Cone (EXCLUDED from GTAO)
  const coneMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(0xddeaff) },
      uOpacity: { value: 0.075 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float fadeY = smoothstep(0.0, 0.85, vUv.y);
        float alpha = fadeY * uOpacity;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });
  const cone = new THREE.Mesh(new THREE.ConeGeometry(3.4, 5.2, 32, 1, true), coneMat);
  cone.position.set(0, 2.55, -0.2);
  cone.userData[GTAO_EXCLUDE_TAG] = true;
  group.add(cone);
  gtaoExcluded.push(cone);

  // Floating Dust Motes (EXCLUDED from GTAO)
  const dustCount = 240;
  const dustPos = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    dustPos[i * 3] = (Math.random() - 0.5) * 6.5;
    dustPos[i * 3 + 1] = Math.random() * 4.2 + 0.3;
    dustPos[i * 3 + 2] = (Math.random() - 0.5) * 6.5;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({ color: 0xeaf2ff, size: 0.025, transparent: true, opacity: 0.42, depthWrite: false })
  );
  dust.userData[GTAO_EXCLUDE_TAG] = true;
  group.add(dust);
  gtaoExcluded.push(dust);

  // Live Canvas Jumbotron behind opponent
  const jumboCanvas = document.createElement('canvas');
  jumboCanvas.width = 512;
  jumboCanvas.height = 192;
  const jumboCtx = jumboCanvas.getContext('2d');
  const jumboTex = new THREE.CanvasTexture(jumboCanvas);
  jumboTex.colorSpace = THREE.SRGBColorSpace;
  const jumbo = new THREE.Mesh(
    new THREE.PlaneGeometry(7.2, 2.6),
    new THREE.MeshBasicMaterial({ map: jumboTex })
  );
  jumbo.position.set(0, 4.4, -9.2);
  group.add(jumbo);

  function redrawJumbo(snapshot) {
    if (!jumboCtx) return;
    jumboCtx.fillStyle = '#090b10';
    jumboCtx.fillRect(0, 0, 512, 192);
    jumboCtx.strokeStyle = 'rgba(220,38,38,0.65)';
    jumboCtx.lineWidth = 4;
    jumboCtx.strokeRect(8, 8, 496, 176);
    jumboCtx.fillStyle = '#f8fafc';
    jumboCtx.font = 'bold 54px sans-serif';
    jumboCtx.textAlign = 'center';
    jumboCtx.fillText(`ROUND ${snapshot?.round || 1}`, 256, 78);
    const t = Math.max(0, Math.ceil(snapshot?.roundTimer ?? 90));
    const mm = String(Math.floor(t / 60)).padStart(2, '0');
    const ss = String(t % 60).padStart(2, '0');
    jumboCtx.fillStyle = '#f59e0b';
    jumboCtx.font = 'bold 64px monospace';
    jumboCtx.fillText(`${mm}:${ss}`, 256, 152);
    jumboTex.needsUpdate = true;
  }
  redrawJumbo({ round: 1, roundTimer: 90 });

  // Crowd InstancedMesh silhouettes
  const crowdCount = 260;
  const crowdGeo = new THREE.CapsuleGeometry(0.18, 0.55, 4, 8);
  const crowdMat = new THREE.MeshStandardMaterial({ color: 0x0e1218, roughness: 0.9, metalness: 0.0 });
  const crowd = new THREE.InstancedMesh(crowdGeo, crowdMat, crowdCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < crowdCount; i++) {
    const angle = (i / crowdCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.1;
    const tier = i % 4;
    const dist = 5.4 + tier * 1.45;
    dummy.position.set(Math.cos(angle) * dist, -0.3 + tier * 0.52, Math.sin(angle) * dist);
    dummy.rotation.y = -angle + Math.PI / 2;
    dummy.scale.setScalar(0.88 + Math.random() * 0.25);
    dummy.updateMatrix();
    crowd.setMatrixAt(i, dummy.matrix);
  }
  crowd.instanceMatrix.needsUpdate = true;
  group.add(crowd);

  // Camera Flash Pool
  const flashLight = new THREE.PointLight(0xffffff, 0, 12);
  flashLight.position.set(-4.5, 2.2, -4.5);
  group.add(flashLight);

  let ropeShake = 0;
  let clock = 0;
  let lastSec = -1;

  function onImpactShake(strength = 0.5) {
    ropeShake = Math.min(1.5, ropeShake + strength);
  }

  function update(dt, snapshot) {
    clock += dt;
    dust.rotation.y += dt * 0.025;

    // Elastic rope vibration
    ropeShake = Math.max(0, ropeShake - dt * 3.8);
    if (ropeShake > 0.001) {
      for (let i = 0; i < ropeMeshes.length; i++) {
        const m = ropeMeshes[i];
        m.position.y = Math.sin(clock * 46 + i * 1.7) * 0.022 * ropeShake;
      }
    }

    // Occasional arena camera flash
    if (flashLight.intensity > 0.1) {
      flashLight.intensity *= Math.max(0, 1 - dt * 14);
    } else if (Math.random() < dt * (0.6 + (snapshot?.matchTension || 0.2) * 2.2)) {
      const a = Math.random() * Math.PI * 2;
      flashLight.position.set(Math.cos(a) * 6.5, 1.4 + Math.random() * 1.8, Math.sin(a) * 6.5);
      flashLight.intensity = 18;
    }

    const sec = Math.floor(snapshot?.roundTimer ?? 90);
    if (sec !== lastSec) {
      lastSec = sec;
      redrawJumbo(snapshot);
    }
  }

  return {
    update,
    onImpactShake,
    getGtaoExcludedObjects: () => gtaoExcluded,
  };
}
