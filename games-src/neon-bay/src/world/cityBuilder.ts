import * as THREE from 'three';
import {
  BEACH_START_X,
  BUILDINGS,
  OCEAN_START_X,
  OVERPASS_DECKS,
  OVERPASS_PILLARS,
  PAY_N_SPRAYS,
  ROAD_WIDTH,
  ROAD_X,
  ROAD_Z,
  STUNT_RAMPS,
  WORLD_SIZE,
} from './cityConfig';
import { ProceduralTexturePack } from './textures';

export interface CityWorldRefs {
  group: THREE.Group;
  updateVisuals: (dt: number, nightFactor: number, rainFactor: number, timeSec: number) => void;
  dispose: () => void;
}

export function buildRampVertices(w: number, length: number, height: number): Float32Array {
  const hw = w * 0.5;
  const hl = length * 0.5;
  // Local frame: +hl is low entry (y=0), -hl is high lip (y=height)
  return new Float32Array([
    -hw, 0,  hl,
     hw, 0,  hl,
    -hw, 0, -hl,
     hw, 0, -hl,
    -hw, height, -hl,
     hw, height, -hl,
  ]);
}

export function buildCityWorld(tex: ProceduralTexturePack): CityWorldRefs {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const neonMaterials: THREE.MeshStandardMaterial[] = [];
  const roadMaterials: THREE.MeshStandardMaterial[] = [];

  // 1. Ground island base (city concrete + grass plaza fringe)
  const groundMat = new THREE.MeshStandardMaterial({
    color: '#1e2430',
    roughness: 0.92,
    metalness: 0.05,
  });
  disposables.push(groundMat);
  const groundGeo = new THREE.BoxGeometry(OCEAN_START_X + WORLD_SIZE * 0.5, 1, WORLD_SIZE + 80);
  disposables.push(groundGeo);
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.position.set((-WORLD_SIZE * 0.5 + OCEAN_START_X) * 0.5 - 60, -0.5, 0);
  ground.receiveShadow = true;
  group.add(ground);

  // Sandy beach strip east of boardwalk
  const sandGeo = new THREE.BoxGeometry(OCEAN_START_X - BEACH_START_X + 6, 0.3, WORLD_SIZE + 80);
  const sandMat = new THREE.MeshStandardMaterial({ color: '#c9ae82', roughness: 0.96, metalness: 0 });
  disposables.push(sandGeo, sandMat);
  const sand = new THREE.Mesh(sandGeo, sandMat);
  sand.position.set((BEACH_START_X + OCEAN_START_X) * 0.5, -0.1, 0);
  sand.receiveShadow = true;
  group.add(sand);

  // Boardwalk timber deck
  const boardGeo = new THREE.BoxGeometry(10, 0.35, WORLD_SIZE - 40);
  const boardMat = new THREE.MeshStandardMaterial({ color: '#6b4c35', roughness: 0.85 });
  disposables.push(boardGeo, boardMat);
  const board = new THREE.Mesh(boardGeo, boardMat);
  board.position.set(BEACH_START_X - 4, 0.02, 0);
  board.receiveShadow = true;
  group.add(board);

  // 2. Animated coastal ocean (east side + surrounding horizon)
  const oceanGeo = new THREE.PlaneGeometry(1800, 2200, 32, 32);
  oceanGeo.rotateX(-Math.PI / 2);
  const oceanMat = new THREE.MeshStandardMaterial({
    color: '#0a3d62',
    emissive: '#062036',
    emissiveIntensity: 0.35,
    roughness: 0.16,
    metalness: 0.72,
  });
  disposables.push(oceanGeo, oceanMat);
  const ocean = new THREE.Mesh(oceanGeo, oceanMat);
  ocean.position.set(OCEAN_START_X + 900, -0.65, 0);
  group.add(ocean);

  // Distant neon skyline ring water reflection plane on south/west border
  const rimWaterGeo = new THREE.PlaneGeometry(2400, 900);
  rimWaterGeo.rotateX(-Math.PI / 2);
  const rimWater = new THREE.Mesh(rimWaterGeo, oceanMat);
  rimWater.position.set(0, -0.95, 930);
  group.add(rimWater);

  // Harbor concrete seawall apron
  const dockGeo = new THREE.BoxGeometry(180, 0.12, 160);
  const dockMat = new THREE.MeshStandardMaterial({ color: '#2a303c', roughness: 0.88 });
  disposables.push(dockGeo, dockMat);
  const dock = new THREE.Mesh(dockGeo, dockMat);
  dock.position.set(-80, 0.02, 240);
  dock.receiveShadow = true;
  group.add(dock);

  // 3. Roads (with subtle asphalt bump & rain wetness roughness modulation)
  const asphaltMat = new THREE.MeshStandardMaterial({
    map: tex.asphaltMap,
    bumpMap: tex.asphaltBump,
    bumpScale: 0.08,
    roughness: 0.86,
    metalness: 0.08,
  });
  roadMaterials.push(asphaltMat);
  disposables.push(asphaltMat);

  const roadNSGeo = new THREE.BoxGeometry(ROAD_WIDTH, 0.08, WORLD_SIZE - 40);
  const roadEWGeo = new THREE.BoxGeometry(WORLD_SIZE - 160, 0.08, ROAD_WIDTH);
  const dashMat = new THREE.MeshBasicMaterial({ color: '#fbbf24' });
  const whiteLineMat = new THREE.MeshBasicMaterial({ color: '#d8dee9' });
  disposables.push(roadNSGeo, roadEWGeo, dashMat, whiteLineMat);

  for (const rx of ROAD_X) {
    const r = new THREE.Mesh(roadNSGeo, asphaltMat);
    r.position.set(rx, 0.03, 0);
    r.receiveShadow = true;
    group.add(r);
  }
  for (const rz of ROAD_Z) {
    const r = new THREE.Mesh(roadEWGeo, asphaltMat);
    r.position.set(-60, 0.035, rz);
    r.receiveShadow = true;
    group.add(r);
  }

  // Road center lane dashes (InstancedMesh for ultra-low draw calls!)
  const dashGeo = new THREE.PlaneGeometry(0.45, 5.2);
  dashGeo.rotateX(-Math.PI / 2);
  disposables.push(dashGeo);
  const dashPositions: Array<{ x: number; z: number; rot: number }> = [];
  for (const rx of ROAD_X) {
    for (let z = -420; z <= 420; z += 14) {
      if (ROAD_Z.some((rz) => Math.abs(z - rz) < 16)) continue;
      dashPositions.push({ x: rx, z, rot: 0 });
    }
  }
  for (const rz of ROAD_Z) {
    for (let x = -430; x <= 320; x += 14) {
      if (ROAD_X.some((rx) => Math.abs(x - rx) < 16)) continue;
      dashPositions.push({ x, z: rz, rot: Math.PI / 2 });
    }
  }
  const dashInst = new THREE.InstancedMesh(dashGeo, dashMat, dashPositions.length);
  disposables.push(dashInst);
  const dummy = new THREE.Object3D();
  dashPositions.forEach((p, i) => {
    dummy.position.set(p.x, 0.095, p.z);
    dummy.rotation.set(0, p.rot, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    dashInst.setMatrixAt(i, dummy.matrix);
  });
  dashInst.instanceMatrix.needsUpdate = true;
  group.add(dashInst);

  // Sidewalk border curb accents around Central Plaza fountain block
  const plazaGrassGeo = new THREE.BoxGeometry(114, 0.22, 114);
  const plazaGrassMat = new THREE.MeshStandardMaterial({ color: '#1b4332', roughness: 0.94 });
  disposables.push(plazaGrassGeo, plazaGrassMat);
  const plazaGrass = new THREE.Mesh(plazaGrassGeo, plazaGrassMat);
  plazaGrass.position.set(-80, 0.05, -80);
  plazaGrass.receiveShadow = true;
  group.add(plazaGrass);

  // Central Plaza iconic fountain
  const fountainBaseGeo = new THREE.CylinderGeometry(12, 13.5, 1.2, 24);
  const fountainBaseMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.5 });
  const fountainWaterGeo = new THREE.CylinderGeometry(10.8, 10.8, 0.9, 24);
  const fountainWaterMat = new THREE.MeshStandardMaterial({
    color: '#00e5ff',
    emissive: '#0099cc',
    emissiveIntensity: 0.6,
    roughness: 0.15,
    metalness: 0.4,
  });
  const fountainSpireGeo = new THREE.CylinderGeometry(1.1, 2.2, 7.5, 12);
  neonMaterials.push(fountainWaterMat);
  disposables.push(fountainBaseGeo, fountainBaseMat, fountainWaterGeo, fountainWaterMat, fountainSpireGeo);

  const fBase = new THREE.Mesh(fountainBaseGeo, fountainBaseMat);
  fBase.position.set(-80, 0.65, -80);
  fBase.castShadow = true;
  fBase.receiveShadow = true;
  group.add(fBase);

  const fWater = new THREE.Mesh(fountainWaterGeo, fountainWaterMat);
  fWater.position.set(-80, 0.9, -80);
  group.add(fWater);

  const fSpire = new THREE.Mesh(fountainSpireGeo, fountainBaseMat);
  fSpire.position.set(-80, 4.2, -80);
  fSpire.castShadow = true;
  group.add(fSpire);

  // 4. Buildings with emissive night windows + rooftop neon crown strips + billboards
  const glassBaseMat = new THREE.MeshStandardMaterial({
    map: tex.glassDiffuse,
    emissiveMap: tex.glassEmissive,
    emissive: new THREE.Color('#ffffff'),
    emissiveIntensity: 1.0,
    roughness: 0.25,
    metalness: 0.65,
  });
  const decoBaseMat = new THREE.MeshStandardMaterial({
    map: tex.decoDiffuse,
    emissiveMap: tex.decoEmissive,
    emissive: new THREE.Color('#ffd6eb'),
    emissiveIntensity: 0.9,
    roughness: 0.55,
    metalness: 0.15,
  });
  const whBaseMat = new THREE.MeshStandardMaterial({
    map: tex.warehouseDiffuse,
    roughness: 0.78,
    metalness: 0.35,
  });
  const plazaBldgMat = new THREE.MeshStandardMaterial({
    map: tex.glassDiffuse,
    emissiveMap: tex.glassEmissive,
    emissive: new THREE.Color('#fff0cc'),
    emissiveIntensity: 0.9,
    roughness: 0.4,
    metalness: 0.45,
  });
  disposables.push(glassBaseMat, decoBaseMat, whBaseMat, plazaBldgMat);
  neonMaterials.push(glassBaseMat, decoBaseMat, plazaBldgMat);

  const neonTrimGeo = new THREE.BoxGeometry(1, 0.85, 1);
  const billGeo = new THREE.PlaneGeometry(18, 5.6);
  disposables.push(neonTrimGeo, billGeo);

  BUILDINGS.forEach((b, i) => {
    const geo = new THREE.BoxGeometry(b.w, b.h, b.d);
    disposables.push(geo);
    let mat = glassBaseMat;
    if (b.style === 'deco') mat = decoBaseMat;
    else if (b.style === 'warehouse') mat = whBaseMat;
    else if (b.style === 'plaza') mat = plazaBldgMat;

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(b.x, b.h * 0.5, b.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    // Rooftop stepped crown & glowing neon perimeter band
    if (b.hasRoofTop) {
      const capGeo = new THREE.BoxGeometry(b.w * 0.62, 6 + (i % 5) * 1.4, b.d * 0.62);
      disposables.push(capGeo);
      const cap = new THREE.Mesh(capGeo, whBaseMat);
      cap.position.set(b.x, b.h + 3, b.z);
      group.add(cap);
    }
    if (b.neonColor && b.style !== 'warehouse') {
      const nMat = new THREE.MeshStandardMaterial({
        color: b.neonColor,
        emissive: b.neonColor,
        emissiveIntensity: 2.0,
        roughness: 0.2,
      });
      disposables.push(nMat);
      neonMaterials.push(nMat);
      const trim = new THREE.Mesh(neonTrimGeo, nMat);
      trim.scale.set(b.w + 0.5, 1, b.d + 0.5);
      trim.position.set(b.x, b.h - 1.2, b.z);
      group.add(trim);
    }
    if (b.hasBillboard) {
      const bTex = tex.billboards[i % tex.billboards.length];
      const bMat = new THREE.MeshStandardMaterial({
        map: bTex,
        emissiveMap: bTex,
        emissive: '#ffffff',
        emissiveIntensity: 1.15,
        roughness: 0.35,
      });
      disposables.push(bMat);
      neonMaterials.push(bMat);
      const bill = new THREE.Mesh(billGeo, bMat);
      bill.position.set(b.x, b.h + 4.2, b.z + b.d * 0.5 + 0.6);
      group.add(bill);
    }
  });

  // 5. Elevated Expressway Overpass (Downtown CBD landmark)
  const overpassMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.72, metalness: 0.25 });
  const overpassRailMat = new THREE.MeshStandardMaterial({
    color: '#00e5ff',
    emissive: '#00e5ff',
    emissiveIntensity: 1.6,
  });
  disposables.push(overpassMat, overpassRailMat);
  neonMaterials.push(overpassRailMat);

  for (const od of OVERPASS_DECKS) {
    const g = new THREE.BoxGeometry(od.w, od.thickness, od.d);
    disposables.push(g);
    const m = new THREE.Mesh(g, overpassMat);
    m.position.set(od.x, od.yTop - od.thickness * 0.5, od.z);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);

    const railG = new THREE.BoxGeometry(od.w, 0.35, 0.35);
    disposables.push(railG);
    const r1 = new THREE.Mesh(railG, overpassRailMat);
    r1.position.set(od.x, od.yTop + 0.35, od.z - od.d * 0.5 + 0.2);
    const r2 = new THREE.Mesh(railG, overpassRailMat);
    r2.position.set(od.x, od.yTop + 0.35, od.z + od.d * 0.5 - 0.2);
    group.add(r1, r2);
  }
  const pillarGeo = new THREE.CylinderGeometry(1.4, 1.7, 1, 12);
  disposables.push(pillarGeo);
  for (const p of OVERPASS_PILLARS) {
    const m = new THREE.Mesh(pillarGeo, overpassMat);
    m.scale.set(1, p.h, 1);
    m.position.set(p.x, p.h * 0.5, p.z);
    m.castShadow = true;
    group.add(m);
  }

  // 6. 6 Yellow Stunt Ramps (exact vertex match with Rapier convexHull!)
  const rampSideMat = new THREE.MeshStandardMaterial({ color: '#eab308', roughness: 0.48, metalness: 0.25 });
  const rampTopMat = new THREE.MeshStandardMaterial({
    map: tex.rampHazard,
    emissive: '#facc15',
    emissiveIntensity: 0.16,
    roughness: 0.52,
  });
  disposables.push(rampSideMat, rampTopMat);

  for (const sr of STUNT_RAMPS) {
    const v = buildRampVertices(sr.w, sr.length, sr.height);
    // Indices for solid wedge: 0=BL, 1=BR, 2=FL_bot, 3=FR_bot, 4=FL_top, 5=FR_top
    const positions = new Float32Array([
      // Sloped top deck (0,1,5) & (0,5,4)
      v[0], v[1], v[2],  v[3], v[4], v[5],  v[15], v[16], v[17],
      v[0], v[1], v[2],  v[15], v[16], v[17],  v[12], v[13], v[14],
    ]);
    const uvs = new Float32Array([
      0, 0,  1, 0,  1, 1,
      0, 0,  1, 1,  0, 1,
    ]);
    const slopeGeo = new THREE.BufferGeometry();
    slopeGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    slopeGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    slopeGeo.computeVertexNormals();
    disposables.push(slopeGeo);

    const bodyPositions = new Float32Array([
      // Left side (0,4,2)
      v[0], v[1], v[2],  v[12], v[13], v[14],  v[6], v[7], v[8],
      // Right side (1,3,5)
      v[3], v[4], v[5],  v[9], v[10], v[11],  v[15], v[16], v[17],
      // Back vertical wall (2,4,5) & (2,5,3)
      v[6], v[7], v[8],  v[12], v[13], v[14],  v[15], v[16], v[17],
      v[6], v[7], v[8],  v[15], v[16], v[17],  v[9], v[10], v[11],
    ]);
    const bodyGeo = new THREE.BufferGeometry();
    bodyGeo.setAttribute('position', new THREE.BufferAttribute(bodyPositions, 3));
    bodyGeo.computeVertexNormals();
    disposables.push(bodyGeo);

    const rGroup = new THREE.Group();
    rGroup.position.set(sr.x, 0, sr.z);
    rGroup.rotation.y = sr.yaw;
    const slopeMesh = new THREE.Mesh(slopeGeo, rampTopMat);
    slopeMesh.receiveShadow = true;
    const bodyMesh = new THREE.Mesh(bodyGeo, rampSideMat);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    rGroup.add(slopeMesh, bodyMesh);

    // Subtle neon beacon poles at lip so jumps pop dramatically at night
    const lipMat = new THREE.MeshBasicMaterial({ color: '#ffb020' });
    const lipGeo = new THREE.BoxGeometry(0.45, 2.2, 0.45);
    disposables.push(lipMat, lipGeo);
    const l1 = new THREE.Mesh(lipGeo, lipMat);
    l1.position.set(-sr.w * 0.48, sr.height + 1.0, -sr.length * 0.48);
    const l2 = new THREE.Mesh(lipGeo, lipMat);
    l2.position.set(sr.w * 0.48, sr.height + 1.0, -sr.length * 0.48);
    rGroup.add(l1, l2);

    group.add(rGroup);
  }

  // 7. 2 Glowing Pay 'n' Spray Garages
  for (const pns of PAY_N_SPRAYS) {
    const g = new THREE.Group();
    g.position.set(pns.x, 0, pns.z);

    const roofGeo = new THREE.BoxGeometry(pns.w, 1.8, pns.d);
    const wallGeo = new THREE.BoxGeometry(1.6, pns.h, pns.d);
    const bayMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.65, metalness: 0.35 });
    const glowMat = new THREE.MeshStandardMaterial({
      color: '#39e58c',
      emissive: '#10b981',
      emissiveIntensity: 2.2,
      roughness: 0.2,
    });
    const padGeo = new THREE.PlaneGeometry(pns.w - 4, pns.d - 2);
    padGeo.rotateX(-Math.PI / 2);
    const padMat = new THREE.MeshBasicMaterial({
      color: '#10b981',
      transparent: true,
      opacity: 0.28,
    });
    disposables.push(roofGeo, wallGeo, bayMat, glowMat, padGeo, padMat);
    neonMaterials.push(glowMat);

    const roof = new THREE.Mesh(roofGeo, bayMat);
    roof.position.set(0, pns.h - 0.9, 0);
    roof.castShadow = true;
    const wl = new THREE.Mesh(wallGeo, bayMat);
    wl.position.set(-pns.w * 0.5 + 0.8, pns.h * 0.5, 0);
    const wr = new THREE.Mesh(wallGeo, bayMat);
    wr.position.set(pns.w * 0.5 - 0.8, pns.h * 0.5, 0);
    const signBar = new THREE.Mesh(new THREE.BoxGeometry(pns.w + 0.6, 1.1, 0.7), glowMat);
    signBar.position.set(0, pns.h - 0.2, pns.d * 0.5 + 0.3);
    const signBarB = signBar.clone();
    signBarB.position.z = -pns.d * 0.5 - 0.3;
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.position.set(0, 0.08, 0);

    g.add(roof, wl, wr, signBar, signBarB, pad);
    group.add(g);
  }

  // 8. Harbor cranes & shipping containers (InstancedMesh!)
  const craneMat = new THREE.MeshStandardMaterial({ color: '#f97316', roughness: 0.52, metalness: 0.4 });
  disposables.push(craneMat);
  for (const cx of [-130, -30]) {
    const cg = new THREE.Group();
    cg.position.set(cx, 0, 312);
    const leg1 = new THREE.Mesh(new THREE.BoxGeometry(2.2, 34, 2.2), craneMat);
    leg1.position.set(-8, 17, 0);
    const leg2 = leg1.clone();
    leg2.position.x = 8;
    const boom = new THREE.Mesh(new THREE.BoxGeometry(46, 2.6, 3.2), craneMat);
    boom.position.set(8, 34, 0);
    boom.rotation.z = 0.06;
    cg.add(leg1, leg2, boom);
    group.add(cg);
  }

  // Instanced shipping containers
  const contGeo = new THREE.BoxGeometry(6, 2.9, 13);
  const contMat = new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.35 });
  disposables.push(contGeo, contMat);
  const contSpots: Array<[number, number, string, number]> = [
    [-136, 210, '#ef4444', 0], [-136, 224, '#2563eb', 0], [-136, 238, '#10b981', 0],
    [-136, 210, '#f59e0b', 1], [-136, 224, '#ef4444', 1],
    [-22, 200, '#0ea5e9', 0], [-22, 214, '#eab308', 0], [-22, 228, '#ec4899', 0],
    [-22, 214, '#2563eb', 1],
  ];
  const contInst = new THREE.InstancedMesh(contGeo, contMat, contSpots.length);
  disposables.push(contInst);
  contSpots.forEach(([x, z, col, tier], i) => {
    dummy.position.set(x, 1.45 + tier * 2.9, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    contInst.setMatrixAt(i, dummy.matrix);
    contInst.setColorAt(i, new THREE.Color(col));
  });
  contInst.instanceMatrix.needsUpdate = true;
  if (contInst.instanceColor) contInst.instanceColor.needsUpdate = true;
  group.add(contInst);

  // 9. Instanced Palm Trees along Neon Beachfront & Central Plaza
  const palmPositions: Array<[number, number]> = [];
  for (let z = -380; z <= 360; z += 28) {
    palmPositions.push([336, z]);
    if (z % 56 === 0) palmPositions.push([368, z + 10]);
  }
  for (let a = 0; a < 10; a++) {
    const ang = (a / 10) * Math.PI * 2;
    palmPositions.push([-80 + Math.cos(ang) * 44, -80 + Math.sin(ang) * 44]);
  }
  const trunkGeo = new THREE.CylinderGeometry(0.28, 0.52, 9.5, 6);
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#6b4f3a', roughness: 0.92 });
  const frondGeo = new THREE.ConeGeometry(3.8, 2.2, 6);
  const frondMat = new THREE.MeshStandardMaterial({ color: '#1b8a5a', roughness: 0.85 });
  disposables.push(trunkGeo, trunkMat, frondGeo, frondMat);

  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, palmPositions.length);
  const frondInst = new THREE.InstancedMesh(frondGeo, frondMat, palmPositions.length);
  disposables.push(trunkInst, frondInst);
  palmPositions.forEach(([px, pz], i) => {
    const scaleY = 0.85 + (i % 4) * 0.14;
    dummy.position.set(px, 4.75 * scaleY, pz);
    dummy.rotation.set(0.05 * Math.sin(i), i * 1.1, 0.04 * Math.cos(i));
    dummy.scale.set(1, scaleY, 1);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);

    dummy.position.set(px, 9.2 * scaleY, pz);
    dummy.rotation.set(0, i * 0.8, 0);
    dummy.scale.set(1.15, 0.9, 1.15);
    dummy.updateMatrix();
    frondInst.setMatrixAt(i, dummy.matrix);
  });
  trunkInst.instanceMatrix.needsUpdate = true;
  frondInst.instanceMatrix.needsUpdate = true;
  group.add(trunkInst, frondInst);

  // Subtle shoreline wave foam stripe
  const foamGeo = new THREE.BoxGeometry(2.6, 0.15, WORLD_SIZE + 80);
  const foamMat = new THREE.MeshBasicMaterial({ color: '#bae6fd', transparent: true, opacity: 0.5 });
  disposables.push(foamGeo, foamMat);
  const foam = new THREE.Mesh(foamGeo, foamMat);
  foam.position.set(OCEAN_START_X + 1.5, -0.45, 0);
  group.add(foam);

  return {
    group,
    updateVisuals: (_dt, nightFactor, rainFactor, timeSec) => {
      // Animate shoreline foam and ocean shimmer
      foam.position.x = OCEAN_START_X + 1.5 + Math.sin(timeSec * 1.35) * 2.2;
      foamMat.opacity = 0.35 + Math.sin(timeSec * 1.8) * 0.15;
      oceanMat.emissiveIntensity = 0.18 + nightFactor * 0.45;

      // Emissive skyscraper windows & neon trims blaze bright at night
      const eScale = 0.25 + nightFactor * 1.65;
      for (const m of neonMaterials) {
        m.emissiveIntensity = m === glassBaseMat || m === decoBaseMat || m === plazaBldgMat
          ? 0.12 + nightFactor * 1.25
          : eScale * 1.1;
      }

      // Rain turns asphalt slick & mirror-like!
      for (const rm of roadMaterials) {
        rm.roughness = THREE.MathUtils.lerp(0.86, 0.24, rainFactor);
        rm.metalness = THREE.MathUtils.lerp(0.08, 0.48, rainFactor);
      }
    },
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}
