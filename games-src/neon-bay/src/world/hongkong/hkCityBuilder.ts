import * as THREE from 'three';
import {
  buildHkInfillBuildings,
  HK_EW_NAMES,
  HK_HARBOUR_EDGE_Z,
  HK_HERO_LANDMARKS,
  HK_NS_NAMES,
  HK_PAY_N_SPRAYS,
  HK_PEAK_START_Z,
  HK_ROAD_WIDTH,
  HK_ROAD_X,
  HK_ROAD_Z,
  HK_TRAM_Z,
  HK_WHEEL_POS,
  HK_WORLD_HALF_X,
  HkBoxDef,
  HkOsmOverride,
} from './hkMapData';
import { HkTexturePack } from './hkTextures';

export type SignalPhase = 'NS_GREEN' | 'NS_YELLOW' | 'EW_GREEN' | 'EW_YELLOW';

export interface HkCityRefs {
  group: THREE.Group;
  colliders: HkBoxDef[];
  signalPhase: SignalPhase;
  updateVisuals: (dt: number, nightFactor: number, rainFactor: number, timeSec: number) => SignalPhase;
  dispose: () => void;
}

export function buildHongKongCity(tex: HkTexturePack, osmOverride?: HkOsmOverride | null): HkCityRefs {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const regGeo = <T extends THREE.BufferGeometry>(g: T): T => { disposables.push(g); return g; };
  const regMat = <T extends THREE.Material>(m: T): T => { disposables.push(m); return m; };

  const emisMats: THREE.MeshStandardMaterial[] = [];
  const roadMats: THREE.MeshStandardMaterial[] = [];
  const poolMats: THREE.MeshBasicMaterial[] = [];
  const dummy = new THREE.Object3D();

  // 1. Central urban deck & Waterfront Granite Flagstone Promenade!
  const groundMat = regMat(new THREE.MeshStandardMaterial({ color: '#1b2434', roughness: 0.78, metalness: 0.14 }));
  const ground = new THREE.Mesh(regGeo(new THREE.BoxGeometry(1080, 1.4, 520)), groundMat);
  ground.position.set(0, -0.7, 92);
  ground.receiveShadow = true;
  group.add(ground);

  const promMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.stoneMap,
    bumpMap: tex.stoneBump,
    bumpScale: 0.08,
    roughness: 0.62,
    metalness: 0.12,
  }));
  const prom = new THREE.Mesh(regGeo(new THREE.BoxGeometry(1040, 0.28, 56)), promMat);
  prom.position.set(0, -0.10, -142); // flush top surface at y = +0.04 (tires & boots sit cleanly on stone!)
  prom.receiveShadow = true;
  group.add(prom);

  // Subtle stone seawall edge coping (low 0.28m curb — completely unobstructed sea view!)
  const curbMat = regMat(new THREE.MeshStandardMaterial({ color: '#788496', roughness: 0.55, metalness: 0.25 }));
  const curb = new THREE.Mesh(regGeo(new THREE.BoxGeometry(1020, 0.34, 0.9)), curbMat);
  curb.position.set(0, 0.28, HK_HARBOUR_EDGE_Z + 0.5);
  group.add(curb);

  // OPEN SEE-THROUGH STAINLESS-STEEL WATERFRONT RAILINGS (ZERO solid black walls!)
  const steelRailMat = regMat(new THREE.MeshStandardMaterial({
    color: '#cbd5e1',
    roughness: 0.2,
    metalness: 0.92,
    envMapIntensity: 1.8,
  }));
  const postCount = Math.floor(960 / 2.6);
  const postInst = new THREE.InstancedMesh(regGeo(new THREE.CylinderGeometry(0.036, 0.042, 1.06, 6)), steelRailMat, postCount);
  for (let i = 0; i < postCount; i++) {
    dummy.position.set(-480 + i * 2.6, 0.88, HK_HARBOUR_EDGE_Z + 0.6);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    postInst.setMatrixAt(i, dummy.matrix);
  }
  postInst.instanceMatrix.needsUpdate = true;
  group.add(postInst);

  // Continuous thin stainless-steel top handrail + 2 slender tension cables
  const topRail = new THREE.Mesh(regGeo(new THREE.BoxGeometry(960, 0.065, 0.08)), steelRailMat);
  topRail.position.set(0, 1.4, HK_HARBOUR_EDGE_Z + 0.6);
  const wireGeo = regGeo(new THREE.BoxGeometry(960, 0.024, 0.024));
  const wire1 = new THREE.Mesh(wireGeo, steelRailMat);
  wire1.position.set(0, 1.02, HK_HARBOUR_EDGE_Z + 0.6);
  const wire2 = new THREE.Mesh(wireGeo, steelRailMat);
  wire2.position.set(0, 0.72, HK_HARBOUR_EDGE_Z + 0.6);
  group.add(topRail, wire1, wire2);

  // Modern Waterfront Promenade Streetlamps (bright glowing globes -> real Bloom!) + ground light pools
  const lampPoleMat = regMat(new THREE.MeshStandardMaterial({ color: '#3b4759', roughness: 0.35, metalness: 0.75 }));
  const lampOrbMat = regMat(new THREE.MeshBasicMaterial({ color: '#fff3d1' }));
  const poolMat = regMat(new THREE.MeshBasicMaterial({ map: tex.lightPool, transparent: true, opacity: 0.72, depthWrite: false }));
  poolMats.push(poolMat);
  const poolGeo = regGeo(new THREE.PlaneGeometry(18, 18));
  poolGeo.rotateX(-Math.PI / 2);

  const lPoleGeo = regGeo(new THREE.CylinderGeometry(0.08, 0.12, 6.2, 8));
  const lArmGeo = regGeo(new THREE.BoxGeometry(0.1, 0.1, 1.8));
  const lOrbGeo = regGeo(new THREE.SphereGeometry(0.32, 10, 8));

  for (let lx = -420; lx <= 420; lx += 30) {
    // Promenade harbourside lamps
    const lg = new THREE.Group();
    lg.position.set(lx, 0.2, -162);
    const pole = new THREE.Mesh(lPoleGeo, lampPoleMat);
    pole.position.y = 3.1;
    const arm = new THREE.Mesh(lArmGeo, lampPoleMat);
    arm.position.set(0, 6.1, 0.8);
    const orb = new THREE.Mesh(lOrbGeo, lampOrbMat);
    orb.position.set(0, 5.95, 1.65);
    const pool = new THREE.Mesh(poolGeo, poolMat);
    pool.position.set(0, 0.05, 1.65);
    lg.add(pole, arm, orb, pool);
    group.add(lg);

    // Streetlight along Man Kwong St & Connaught Rd Central!
    if (lx % 60 === 0) {
      const roadPool = new THREE.Mesh(poolGeo, poolMat);
      roadPool.position.set(lx, 0.09, -102);
      group.add(roadPool);
      const cp = new THREE.Mesh(poolGeo, poolMat);
      cp.position.set(lx, 0.09, 0);
      group.add(cp);
    }
  }

  // Warm teak waterfront benches facing Victoria Harbour
  const woodMat = regMat(new THREE.MeshStandardMaterial({ color: '#8c5a32', roughness: 0.78 }));
  const benchGeo = regGeo(new THREE.BoxGeometry(3.2, 0.16, 0.75));
  for (let bx = -360; bx <= 360; bx += 48) {
    if (Math.abs(bx) < 34 || Math.abs(bx - 102) < 30) continue;
    const b = new THREE.Mesh(benchGeo, woodMat);
    b.position.set(bx, 0.62, -160);
    group.add(b);
  }

  // 2. Dark Aggregate Asphalt Roads (Left-Hand Traffic!)
  const asphaltMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.asphaltMap,
    roughnessMap: tex.asphaltRough,
    roughness: 0.72,
    metalness: 0.16,
  }));
  roadMats.push(asphaltMat);

  const ewGeo = regGeo(new THREE.BoxGeometry(HK_WORLD_HALF_X * 2 + 20, 0.06, HK_ROAD_WIDTH));
  for (const rz of HK_ROAD_Z) {
    const r = new THREE.Mesh(ewGeo, asphaltMat);
    r.position.set(0, 0.03, rz);
    r.receiveShadow = true;
    group.add(r);
  }
  const nsGeo = regGeo(new THREE.BoxGeometry(HK_ROAD_WIDTH, 0.06, 360));
  for (const rx of HK_ROAD_X) {
    const r = new THREE.Mesh(nsGeo, asphaltMat);
    r.position.set(rx, 0.032, 60);
    r.receiveShadow = true;
    group.add(r);
  }

  // Yellow Box Junctions
  const yBoxGeo = regGeo(new THREE.PlaneGeometry(HK_ROAD_WIDTH - 2, HK_ROAD_WIDTH - 2));
  yBoxGeo.rotateX(-Math.PI / 2);
  const yBoxMat = regMat(new THREE.MeshBasicMaterial({ map: tex.yellowBox, transparent: true }));
  const yBoxInst = new THREE.InstancedMesh(yBoxGeo, yBoxMat, HK_ROAD_X.length * HK_ROAD_Z.length);
  let yb = 0;
  for (const rx of HK_ROAD_X) {
    for (const rz of HK_ROAD_Z) {
      dummy.position.set(rx, 0.08, rz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      yBoxInst.setMatrixAt(yb++, dummy.matrix);
    }
  }
  yBoxInst.instanceMatrix.needsUpdate = true;
  group.add(yBoxInst);

  // White lane dashes
  const dashGeo = regGeo(new THREE.PlaneGeometry(4.5, 0.26));
  dashGeo.rotateX(-Math.PI / 2);
  const dashMat = regMat(new THREE.MeshBasicMaterial({ color: '#e2e8f0' }));
  const dashSpots: Array<[number, number, number]> = [];
  for (const rz of HK_ROAD_Z) {
    for (let x = -460; x <= 460; x += 12) {
      if (HK_ROAD_X.some((rx) => Math.abs(x - rx) < 14)) continue;
      dashSpots.push([x, rz, 0]);
    }
  }
  for (const rx of HK_ROAD_X) {
    for (let z = -100; z <= 225; z += 12) {
      if (HK_ROAD_Z.some((rz) => Math.abs(z - rz) < 14)) continue;
      dashSpots.push([rx, z, Math.PI / 2]);
    }
  }
  const dashInst = new THREE.InstancedMesh(dashGeo, dashMat, dashSpots.length);
  dashSpots.forEach(([x, z, rot], i) => {
    dummy.position.set(x, 0.075, z);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    dashInst.setMatrixAt(i, dummy.matrix);
  });
  dashInst.instanceMatrix.needsUpdate = true;
  group.add(dashInst);

  // Des Voeux Rd Central steel tram rails
  const tRailGeo = regGeo(new THREE.BoxGeometry(HK_WORLD_HALF_X * 2, 0.06, 0.14));
  for (const offset of [-4.75, -3.65, 3.65, 4.75]) {
    const tr = new THREE.Mesh(tRailGeo, steelRailMat);
    tr.position.set(0, 0.072, HK_TRAM_Z + offset);
    group.add(tr);
  }

  // 3. Traffic Lights + Bilingual HK Street Signs
  const poleGeo = regGeo(new THREE.CylinderGeometry(0.14, 0.18, 5.2, 8));
  const boxGeo = regGeo(new THREE.BoxGeometry(0.55, 1.35, 0.4));
  const lampGeo = regGeo(new THREE.SphereGeometry(0.16, 8, 8));
  const nsGreenMat = regMat(new THREE.MeshBasicMaterial({ color: '#34d399' }));
  const nsRedMat = regMat(new THREE.MeshBasicMaterial({ color: '#450a0a' }));
  const ewGreenMat = regMat(new THREE.MeshBasicMaterial({ color: '#064e3b' }));
  const ewRedMat = regMat(new THREE.MeshBasicMaterial({ color: '#f87171' }));

  for (const rx of [-150, 0, 150]) {
    for (const rz of [-102, 0, 110]) {
      const sg = new THREE.Group();
      sg.position.set(rx - 12.2, 0, rz - 12.2);
      const p = new THREE.Mesh(poleGeo, lampPoleMat); p.position.y = 2.6;
      const b = new THREE.Mesh(boxGeo, lampPoleMat); b.position.y = 4.6;
      const lTop = new THREE.Mesh(lampGeo, ewRedMat); lTop.position.set(0, 4.95, 0.22);
      const lBot = new THREE.Mesh(lampGeo, ewGreenMat); lBot.position.set(0, 4.28, 0.22);
      sg.add(p, b, lTop, lBot);
      group.add(sg);

      const ew = HK_EW_NAMES[rz];
      if (ew && (rx === 0 || rx === -150)) {
        const sTex = tex.makeStreetSign(ew.zh, ew.en);
        const sMat = regMat(new THREE.MeshStandardMaterial({ map: sTex, emissiveMap: sTex, emissive: '#ffffff', emissiveIntensity: 0.35 }));
        const plate = new THREE.Mesh(regGeo(new THREE.PlaneGeometry(4.4, 1.35)), sMat);
        plate.position.set(rx + 13.5, 3.6, rz - 12.5);
        group.add(plate);
      }
      const ns = HK_NS_NAMES[rx];
      if (ns && rz === 0) {
        const sTex = tex.makeStreetSign(ns.zh, ns.en);
        const sMat = regMat(new THREE.MeshStandardMaterial({ map: sTex, emissiveMap: sTex, emissive: '#ffffff', emissiveIntensity: 0.35 }));
        const plate = new THREE.Mesh(regGeo(new THREE.PlaneGeometry(4.4, 1.35)), sMat);
        plate.position.set(rx - 12.8, 3.8, rz + 13.5);
        plate.rotation.y = Math.PI * 0.5;
        group.add(plate);
      }
    }
  }

  // 4. REALISTIC PBR GLASS SKYSCAPERS & UNMISTAKABLE HONG KONG LANDMARKS
  const officeMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.officeDiffuse,
    emissiveMap: tex.officeEmissive,
    emissive: '#ffffff',
    emissiveIntensity: 1.0,
    roughness: 0.14,
    metalness: 0.85,
    envMapIntensity: 1.4,
  }));
  const ifcMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.ifcDiffuse,
    emissiveMap: tex.ifcEmissive,
    emissive: '#d8efff',
    emissiveIntensity: 1.0,
    roughness: 0.1,
    metalness: 0.92,
    envMapIntensity: 1.65,
  }));
  const jardineMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.jardineDiffuse,
    emissiveMap: tex.jardineEmissive,
    emissive: '#ffebb8',
    emissiveIntensity: 0.9,
    roughness: 0.32,
    metalness: 0.65,
  }));
  const bocMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.bocDiffuse,
    emissiveMap: tex.bocEmissive,
    emissive: '#cfe9ff',
    emissiveIntensity: 1.0,
    roughness: 0.12,
    metalness: 0.88,
    envMapIntensity: 1.6,
  }));
  const centerMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.centerDiffuse,
    emissiveMap: tex.centerEmissive,
    emissive: '#b2e8ff',
    emissiveIntensity: 1.1,
    roughness: 0.14,
    metalness: 0.85,
  }));
  emisMats.push(officeMat, ifcMat, jardineMat, bocMat, centerMat);

  // High-luminance architectural LED materials (only these exceed HDR threshold 1.12 for selective Bloom!)
  const makeGlow = (hex: string, mul = 1.65) =>
    regMat(new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(mul), toneMapped: false }));
  const whiteLed = makeGlow('#eef7ff', 1.55);
  const warmGoldLed = makeGlow('#ffd98e', 1.55);
  const cyanLed = makeGlow('#38bdf8', 1.65);
  const magentaLed = makeGlow('#f472b6', 1.55);
  const steelMat = regMat(new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.25, metalness: 0.88 }));

  // 4A. Two IFC (tallest Central landmark with glowing vertical ribs & notched crown!)
  const ifcG = new THREE.Group();
  ifcG.position.set(-75, 0, -52);
  const ifcBase = new THREE.Mesh(regGeo(new THREE.BoxGeometry(46, 92, 44)), ifcMat); ifcBase.position.y = 46;
  const ifcMid = new THREE.Mesh(regGeo(new THREE.BoxGeometry(39, 68, 37)), ifcMat); ifcMid.position.y = 126;
  const ifcTop = new THREE.Mesh(regGeo(new THREE.BoxGeometry(32, 34, 30)), ifcMat); ifcTop.position.y = 177;
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(regGeo(new THREE.BoxGeometry(37, 14, 3.0)), steelMat);
    fin.position.set(0, 196 + (i % 2) * 3, -12 + i * 8);
    ifcG.add(fin);
  }
  const ifcCrown = new THREE.Mesh(regGeo(new THREE.BoxGeometry(34, 2.0, 32)), whiteLed);
  ifcCrown.position.y = 194;
  // Crisp vertical corner LED accents
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const rib = new THREE.Mesh(regGeo(new THREE.BoxGeometry(0.65, 190, 0.65)), cyanLed);
      rib.position.set(sx * 16.5, 95, sz * 15.5);
      ifcG.add(rib);
    }
  }
  ifcG.add(ifcBase, ifcMid, ifcTop, ifcCrown);
  group.add(ifcG);

  // 4B. Jardine House (refined silver porthole facade + warm rooftop halo)
  const jardG = new THREE.Group();
  jardG.position.set(75, 0, -52);
  const jardBody = new THREE.Mesh(regGeo(new THREE.BoxGeometry(44, 98, 34)), jardineMat); jardBody.position.y = 49;
  const jardBand = new THREE.Mesh(regGeo(new THREE.BoxGeometry(44.8, 1.4, 34.8)), warmGoldLed); jardBand.position.y = 98;
  jardG.add(jardBody, jardBand);
  group.add(jardG);

  // 4C. HSBC Main Building (Norman Foster steel masts, trusses & open atrium)
  const hsbcG = new THREE.Group();
  hsbcG.position.set(75, 0, 165);
  const hsbcCore = new THREE.Mesh(regGeo(new THREE.BoxGeometry(34, 82, 28)), officeMat); hsbcCore.position.y = 53;
  hsbcG.add(hsbcCore);
  for (const mx of [-20, -6.5, 6.5, 20]) {
    for (const mz of [-17, 17]) {
      const mast = new THREE.Mesh(regGeo(new THREE.CylinderGeometry(1.1, 1.1, 96, 8)), steelMat);
      mast.position.set(mx, 48, mz);
      hsbcG.add(mast);
    }
  }
  for (const ty of [18, 36, 54, 72, 90]) {
    const truss = new THREE.Mesh(regGeo(new THREE.BoxGeometry(44, 2.0, 37)), ty === 90 ? whiteLed : steelMat);
    truss.position.y = ty;
    hsbcG.add(truss);
  }
  group.add(hsbcG);

  // 4D. Bank of China Tower (iconic white razor-sharp glowing geometric triangles!)
  const bocG = new THREE.Group();
  bocG.position.set(225, 0, 165);
  const triShape = (s: number) => {
    const sh = new THREE.Shape();
    sh.moveTo(-s, -s); sh.lineTo(s, -s); sh.lineTo(-s, s); sh.closePath();
    return sh;
  };
  const quads: Array<[number, number]> = [[0, 192], [Math.PI / 2, 152], [Math.PI, 114], [Math.PI * 1.5, 78]];
  quads.forEach(([rot, h]) => {
    const g = regGeo(new THREE.ExtrudeGeometry(triShape(21), { depth: h, bevelEnabled: false }));
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, bocMat);
    m.rotation.y = rot;
    bocG.add(m);
  });
  for (const fz of [-22, 22]) {
    for (let k = 0; k < 3; k++) {
      const d1 = new THREE.Mesh(regGeo(new THREE.BoxGeometry(58, 1.15, 1.15)), whiteLed);
      d1.position.set(0, 34 + k * 46, fz); d1.rotation.z = Math.PI * 0.25;
      const d2 = d1.clone(); d2.rotation.z = -Math.PI * 0.25;
      bocG.add(d1, d2);
    }
  }
  const sp1 = new THREE.Mesh(regGeo(new THREE.CylinderGeometry(0.35, 0.9, 48, 6)), whiteLed); sp1.position.set(-14, 214, -14);
  const sp2 = sp1.clone(); sp2.position.set(12, 174, -12);
  bocG.add(sp1, sp2);
  group.add(bocG);

  // 4E. The Center (colorful geometric crown bands!)
  const ctrG = new THREE.Group();
  ctrG.position.set(-225, 0, 165);
  const c1 = new THREE.Mesh(regGeo(new THREE.BoxGeometry(44, 122, 44)), centerMat); c1.position.y = 61;
  const c2 = new THREE.Mesh(regGeo(new THREE.BoxGeometry(32, 36, 32)), centerMat); c2.position.y = 140;
  const cB1 = new THREE.Mesh(regGeo(new THREE.BoxGeometry(45.5, 2.2, 45.5)), magentaLed); cB1.position.y = 122;
  const cB2 = new THREE.Mesh(regGeo(new THREE.BoxGeometry(33.5, 2.0, 33.5)), cyanLed); cB2.position.y = 158;
  const cSp = new THREE.Mesh(regGeo(new THREE.CylinderGeometry(0.3, 1.3, 28, 8)), whiteLed); cSp.position.y = 172;
  ctrG.add(c1, c2, cB1, cB2, cSp);
  group.add(ctrG);

  // 4F. Central Star Ferry Pier No. 7
  const pierG = new THREE.Group();
  pierG.position.set(0, 0, -152);
  const pierBody = new THREE.Mesh(regGeo(new THREE.BoxGeometry(56, 9, 20)), regMat(new THREE.MeshStandardMaterial({ color: '#6b7a8f', roughness: 0.72, metalness: 0.15 })));
  pierBody.position.y = 4.5;
  const pierRoof = new THREE.Mesh(regGeo(new THREE.BoxGeometry(60, 2.0, 24)), regMat(new THREE.MeshStandardMaterial({ color: '#1b6e52', roughness: 0.55 })));
  pierRoof.position.y = 10;
  const clockT = new THREE.Mesh(regGeo(new THREE.BoxGeometry(6, 21, 6)), regMat(new THREE.MeshStandardMaterial({ color: '#8f9fb2', roughness: 0.65 })));
  clockT.position.set(-18, 10.5, 7);
  const clockFace = new THREE.Mesh(regGeo(new THREE.CircleGeometry(1.9, 16)), warmGoldLed);
  clockFace.position.set(-18, 18.2, 10.1);
  pierG.add(pierBody, pierRoof, clockT, clockFace);
  group.add(pierG);

  // 4G. Hong Kong Observation Wheel (luminous bloom-ready spokes & warm gondolas!)
  const wheelStand = new THREE.Group();
  wheelStand.position.set(HK_WHEEL_POS.x, 0, HK_WHEEL_POS.z);
  const legGeo = regGeo(new THREE.CylinderGeometry(0.85, 1.25, 34, 8));
  const l1 = new THREE.Mesh(legGeo, steelMat); l1.position.set(-9, 15, 0); l1.rotation.z = -0.26;
  const l2 = l1.clone(); l2.position.x = 9; l2.rotation.z = 0.26;
  wheelStand.add(l1, l2);

  const wheelRotor = new THREE.Group();
  wheelRotor.position.set(0, 32, 0);
  const rim = new THREE.Mesh(regGeo(new THREE.TorusGeometry(HK_WHEEL_POS.radius, 0.72, 10, 48)), whiteLed);
  const rimInner = new THREE.Mesh(regGeo(new THREE.TorusGeometry(HK_WHEEL_POS.radius - 3.2, 0.35, 8, 40)), cyanLed);
  wheelRotor.add(rim, rimInner);
  const spokeGeo = regGeo(new THREE.BoxGeometry(0.28, HK_WHEEL_POS.radius * 2, 0.28));
  const cabGeo = regGeo(new THREE.BoxGeometry(2.3, 2.0, 2.0));
  for (let i = 0; i < 12; i++) {
    const sp = new THREE.Mesh(spokeGeo, steelMat); sp.rotation.z = (i / 12) * Math.PI;
    wheelRotor.add(sp);
  }
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const cab = new THREE.Mesh(cabGeo, warmGoldLed);
    cab.position.set(Math.cos(a) * HK_WHEEL_POS.radius, Math.sin(a) * HK_WHEEL_POS.radius, 0);
    wheelRotor.add(cab);
  }
  wheelStand.add(wheelRotor);
  group.add(wheelStand);

  // 4H. 2 Open Drive-Through Pay 'n' Spray Bays
  const pnsCanvas = document.createElement('canvas');
  pnsCanvas.width = 512; pnsCanvas.height = 128;
  const pctx = pnsCanvas.getContext('2d')!;
  pctx.fillStyle = '#062c22'; pctx.fillRect(0, 0, 512, 128);
  pctx.strokeStyle = '#d4af68'; pctx.lineWidth = 8; pctx.strokeRect(8, 8, 496, 112);
  pctx.fillStyle = '#34d399'; pctx.textAlign = 'center'; pctx.textBaseline = 'middle';
  pctx.font = 'bold 54px -apple-system, Arial, sans-serif'; pctx.fillText("PAY 'N' SPRAY", 256, 52);
  pctx.fillStyle = '#f3e5c3'; pctx.font = 'bold 24px "PingFang HK", sans-serif'; pctx.fillText('噴漆修復 · 立即消除通緝', 256, 98);
  const pnsSignTex = new THREE.CanvasTexture(pnsCanvas); pnsSignTex.colorSpace = THREE.SRGBColorSpace; disposables.push(pnsSignTex);
  const pnsRoofMat = regMat(new THREE.MeshStandardMaterial({ color: '#182230', roughness: 0.4, metalness: 0.78 }));
  const pnsSignMat = regMat(new THREE.MeshBasicMaterial({ map: pnsSignTex }));
  const pnsPadMat = regMat(new THREE.MeshBasicMaterial({ color: '#10b981', transparent: true, opacity: 0.34 }));
  const pnsPillarColliders: HkBoxDef[] = [];
  const pnsColGeo = regGeo(new THREE.BoxGeometry(1.1, 8.6, 1.1));
  for (const pns of HK_PAY_N_SPRAYS) {
    const pg = new THREE.Group(); pg.position.set(pns.x, 0, pns.z);
    const roof = new THREE.Mesh(regGeo(new THREE.BoxGeometry(pns.w, 1.2, pns.d)), pnsRoofMat); roof.position.y = pns.h - 0.6;
    const edge = new THREE.Mesh(regGeo(new THREE.BoxGeometry(pns.w + 0.4, 0.35, pns.d + 0.4)), warmGoldLed); edge.position.y = pns.h;
    pg.add(roof, edge);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const cx = sx * (pns.w * 0.5 - 0.8), cz = sz * (pns.d * 0.5 - 0.8);
      const col = new THREE.Mesh(pnsColGeo, pnsRoofMat); col.position.set(cx, 4.3, cz); pg.add(col);
      pnsPillarColliders.push({ id: `${pns.id}_${sx}_${sz}`, x: pns.x + cx, z: pns.z + cz, w: 1.1, d: 1.1, h: 8.6, kind: 'commercial' });
    }
    const sgGeo = regGeo(new THREE.PlaneGeometry(pns.w - 3, 3.2));
    const sS = new THREE.Mesh(sgGeo, pnsSignMat); sS.position.set(0, pns.h - 0.6, pns.d * 0.5 + 0.08);
    const sN = new THREE.Mesh(sgGeo, pnsSignMat); sN.position.set(0, pns.h - 0.6, -pns.d * 0.5 - 0.08); sN.rotation.y = Math.PI;
    const pad = new THREE.Mesh(regGeo(new THREE.PlaneGeometry(pns.w - 4, pns.d - 2)), pnsPadMat); pad.rotation.x = -Math.PI / 2; pad.position.y = 0.09;
    pg.add(sS, sN, pad);
    group.add(pg);
  }

  // 5. Central Infill Commercial Towers with tasteful skyline accent strips!
  const infill = buildHkInfillBuildings(osmOverride);
  const accentPool = [cyanLed, warmGoldLed, magentaLed, whiteLed];
  infill.forEach((b, i) => {
    const m = new THREE.Mesh(regGeo(new THREE.BoxGeometry(b.w, b.h, b.d)), b.kind === 'office' ? officeMat : bocMat);
    m.position.set(b.x, b.h * 0.5, b.z);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    if (i % 2 === 0) {
      const strip = new THREE.Mesh(regGeo(new THREE.BoxGeometry(b.w + 0.6, 0.9, b.d + 0.6)), accentPool[i % accentPool.length]);
      strip.position.set(b.x, b.h - 0.8, b.z);
      group.add(strip);
    }
  });

  // 6. Victoria Peak behind Central
  const peakMat = regMat(new THREE.MeshStandardMaterial({ color: '#0d2224', roughness: 0.96 }));
  [[-260, 440, 260, 150, 220], [0, 460, 320, 200, 240], [290, 450, 280, 170, 220]].forEach(([px, pz, rx, h, rz]) => {
    const pm = new THREE.Mesh(regGeo(new THREE.ConeGeometry(1, 1, 9)), peakMat);
    pm.scale.set(rx, h, rz); pm.position.set(px, h * 0.42 - 6, pz); group.add(pm);
  });

  // 7. Spectacular Kowloon / Tsim Sha Tsui Skyline across Victoria Harbour (visible in opening hero frame!)
  const klnLand = new THREE.Mesh(regGeo(new THREE.BoxGeometry(1900, 12, 180)), groundMat);
  klnLand.position.set(0, -4, -670); group.add(klnLand);

  // ICC Tower (Kowloon's tallest!) with vertical light ribs
  const icc = new THREE.Mesh(regGeo(new THREE.BoxGeometry(56, 250, 52)), ifcMat);
  icc.position.set(-220, 125, -630); group.add(icc);
  for (const ox of [-28.4, 28.4]) {
    const ir = new THREE.Mesh(regGeo(new THREE.BoxGeometry(1.1, 248, 1.1)), cyanLed);
    ir.position.set(-220 + ox, 124, -604); group.add(ir);
  }
  // Kowloon Lion Rock silhouette ridge behind TST skyline
  const lion = new THREE.Mesh(regGeo(new THREE.ConeGeometry(420, 165, 8)), regMat(new THREE.MeshStandardMaterial({ color: '#081529', roughness: 1 })));
  lion.scale.set(2.2, 1, 0.7); lion.position.set(80, 74, -840); group.add(lion);

  const klnSigns = [
    tex.makeBillboard('AIA', 'HONG KONG HARBOUR', '#f43f5e', '#1a0812'),
    tex.makeBillboard('HSBC', 'THE WORLD\'S LOCAL BANK', '#ef4444', '#16090c'),
    tex.makeBillboard('K11', 'MUSEA · VICTORIA DOCKSIDE', '#ffd98e', '#1a1408'),
    tex.makeBillboard('CATHAY', 'FLY HONG KONG', '#34d399', '#061a14'),
  ];
  for (let i = 0; i < 28; i++) {
    const kx = -560 + i * 44;
    if (Math.abs(kx + 220) < 42) continue;
    const kh = 38 + ((i * 37) % 112);
    const kb = new THREE.Mesh(regGeo(new THREE.BoxGeometry(30 + (i % 3) * 8, kh, 32)), i % 2 === 0 ? officeMat : bocMat);
    kb.position.set(kx, kh * 0.5, -620 - (i % 3) * 28);
    group.add(kb);
    // Colorful HK rooftop LED accents
    if (i % 2 === 0) {
      const strip = new THREE.Mesh(regGeo(new THREE.BoxGeometry(31, 1.6, 33)), accentPool[(i / 2) % accentPool.length]);
      strip.position.set(kx, kh - 0.6, -620 - (i % 3) * 28);
      group.add(strip);
    }
    if (i % 6 === 1) {
      const sTex = klnSigns[Math.floor(i / 6) % klnSigns.length];
      const bill = new THREE.Mesh(regGeo(new THREE.PlaneGeometry(34, 8.5)), regMat(new THREE.MeshBasicMaterial({ map: sTex })));
      bill.position.set(kx, kh + 4.8, -604 - (i % 3) * 28);
      group.add(bill);
    }
  }

  // 8. Animated Star Ferries gliding across the shimmering harbour!
  const ferryGreen = regMat(new THREE.MeshStandardMaterial({ color: '#1b7a57', roughness: 0.4 }));
  const ferryWhite = regMat(new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.45 }));
  const buildFerry = () => {
    const fg = new THREE.Group();
    const hull = new THREE.Mesh(regGeo(new THREE.BoxGeometry(24, 2.8, 8.0)), ferryGreen); hull.position.y = 0.8;
    const upper = new THREE.Mesh(regGeo(new THREE.BoxGeometry(19, 2.8, 7.6)), ferryWhite); upper.position.y = 3.5;
    const win = new THREE.Mesh(regGeo(new THREE.BoxGeometry(17, 1.0, 7.8)), warmGoldLed); win.position.y = 3.5;
    fg.add(hull, upper, win);
    return fg;
  };
  const ferry1 = buildFerry(); ferry1.position.set(-40, -1.2, -238);
  const ferry2 = buildFerry(); ferry2.position.set(160, -1.2, -320);
  group.add(ferry1, ferry2);

  // 9. Waterfront Palms in stone planters
  const tSpots: Array<[number, number]> = [];
  for (let x = -420; x <= 420; x += 42) {
    if (Math.abs(x) < 38 || Math.abs(x - 102) < 32) continue;
    tSpots.push([x, -124]);
  }
  const trunkInst = new THREE.InstancedMesh(regGeo(new THREE.CylinderGeometry(0.24, 0.38, 6.8, 6)), regMat(new THREE.MeshStandardMaterial({ color: '#6b4f3a', roughness: 0.9 })), tSpots.length);
  const crownInst = new THREE.InstancedMesh(regGeo(new THREE.ConeGeometry(3.2, 2.4, 7)), regMat(new THREE.MeshStandardMaterial({ color: '#1b6e44', roughness: 0.82 })), tSpots.length);
  tSpots.forEach(([x, z], i) => {
    dummy.position.set(x, 3.4, z); dummy.rotation.set(0, i * 0.7, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix(); trunkInst.setMatrixAt(i, dummy.matrix);
    dummy.position.set(x, 7.2, z); dummy.scale.set(1.2, 0.9, 1.2); dummy.updateMatrix(); crownInst.setMatrixAt(i, dummy.matrix);
  });
  trunkInst.instanceMatrix.needsUpdate = true; crownInst.instanceMatrix.needsUpdate = true;
  group.add(trunkInst, crownInst);

  let signalTimer = 0;
  let currentPhase: SignalPhase = 'EW_GREEN';

  return {
    group,
    colliders: [...HK_HERO_LANDMARKS, ...infill, ...pnsPillarColliders],
    signalPhase: currentPhase,
    updateVisuals: (dt, nightFactor, rainFactor, timeSec) => {
      wheelRotor.rotation.z += dt * 0.085;
      ferry1.position.x = -380 + ((timeSec * 12 + 340) % 760);
      ferry2.position.x = 380 - ((timeSec * 9 + 140) % 760);

      signalTimer = (signalTimer + dt) % 16;
      if (signalTimer < 6.5) currentPhase = 'EW_GREEN';
      else if (signalTimer < 8.0) currentPhase = 'EW_YELLOW';
      else if (signalTimer < 14.5) currentPhase = 'NS_GREEN';
      else currentPhase = 'NS_YELLOW';

      const ewG = currentPhase === 'EW_GREEN';
      ewGreenMat.color.set(ewG ? '#34d399' : currentPhase === 'EW_YELLOW' ? '#f59e0b' : '#064e3b');
      ewRedMat.color.set(!ewG ? '#f87171' : '#450a0a');
      nsGreenMat.color.set(currentPhase === 'NS_GREEN' ? '#34d399' : '#064e3b');
      nsRedMat.color.set(ewG ? '#f87171' : '#450a0a');

      const eLevel = 0.08 + nightFactor * 0.78;
      for (const m of emisMats) m.emissiveIntensity = eLevel;
      for (const pm of poolMats) pm.opacity = nightFactor * 0.38;
      pnsPadMat.opacity = 0.22 + Math.sin(timeSec * 3.0) * 0.1;

      for (const rm of roadMats) {
        rm.roughness = THREE.MathUtils.lerp(0.72, 0.18, rainFactor);
        rm.metalness = THREE.MathUtils.lerp(0.16, 0.65, rainFactor);
      }
      return currentPhase;
    },
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
