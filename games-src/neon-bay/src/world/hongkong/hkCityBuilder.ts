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
  const ledGlowMats: THREE.MeshBasicMaterial[] = [];

  // 1. Central ground concrete slab & Waterfront stone promenade
  const groundMat = regMat(new THREE.MeshStandardMaterial({ color: '#333b48', roughness: 0.9, metalness: 0.05 }));
  const ground = new THREE.Mesh(regGeo(new THREE.BoxGeometry(1080, 1.4, 520)), groundMat);
  ground.position.set(0, -0.7, 92);
  ground.receiveShadow = true;
  group.add(ground);

  const promMat = regMat(new THREE.MeshStandardMaterial({ color: '#6b7280', roughness: 0.85 }));
  const prom = new THREE.Mesh(regGeo(new THREE.BoxGeometry(1040, 0.25, 56)), promMat);
  prom.position.set(0, 0.08, -142);
  prom.receiveShadow = true;
  group.add(prom);

  // Harbour seawall stone parapet & black-green HK railings (InstancedMesh!)
  const railMat = regMat(new THREE.MeshStandardMaterial({ color: '#14352a', roughness: 0.45, metalness: 0.65 }));
  const railGeo = regGeo(new THREE.BoxGeometry(3.8, 1.05, 0.14));
  const railCount = Math.floor(960 / 4.2);
  const railInst = new THREE.InstancedMesh(railGeo, railMat, railCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < railCount; i++) {
    dummy.position.set(-476 + i * 4.2, 0.72, HK_HARBOUR_EDGE_Z + 0.8);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    railInst.setMatrixAt(i, dummy.matrix);
  }
  railInst.instanceMatrix.needsUpdate = true;
  group.add(railInst);

  // 2. Authentic Hong Kong Left-Hand Traffic Asphalt Roads
  const asphaltMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.asphaltMap,
    roughnessMap: tex.asphaltRough,
    roughness: 0.84,
    metalness: 0.1,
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

  // Yellow Box Junction markings at every intersection (signature HK road detail!)
  const yBoxGeo = regGeo(new THREE.PlaneGeometry(HK_ROAD_WIDTH - 2, HK_ROAD_WIDTH - 2));
  yBoxGeo.rotateX(-Math.PI / 2);
  const yBoxMat = regMat(new THREE.MeshBasicMaterial({ map: tex.yellowBox, transparent: true }));
  const yBoxInst = new THREE.InstancedMesh(yBoxGeo, yBoxMat, HK_ROAD_X.length * HK_ROAD_Z.length);
  let yb = 0;
  for (const rx of HK_ROAD_X) {
    for (const rz of HK_ROAD_Z) {
      dummy.position.set(rx, 0.08, rz);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      yBoxInst.setMatrixAt(yb++, dummy.matrix);
    }
  }
  yBoxInst.instanceMatrix.needsUpdate = true;
  group.add(yBoxInst);

  // Road white lane dashes
  const dashGeo = regGeo(new THREE.PlaneGeometry(4.5, 0.28));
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
    dummy.updateMatrix();
    dashInst.setMatrixAt(i, dummy.matrix);
  });
  dashInst.instanceMatrix.needsUpdate = true;
  group.add(dashInst);

  // Des Voeux Rd Central steel Tram rails (for Ding-Ding Trams!)
  const railSteelMat = regMat(new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.25, metalness: 0.92 }));
  const tRailGeo = regGeo(new THREE.BoxGeometry(HK_WORLD_HALF_X * 2, 0.06, 0.14));
  for (const offset of [-4.75, -3.65, 3.65, 4.75]) {
    const tr = new THREE.Mesh(tRailGeo, railSteelMat);
    tr.position.set(0, 0.072, HK_TRAM_Z + offset);
    group.add(tr);
  }

  // 3. Synchronized HK Traffic Lights + Bilingual Green Street Signs
  const poleMat = regMat(new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.5, metalness: 0.7 }));
  const poleGeo = regGeo(new THREE.CylinderGeometry(0.14, 0.18, 5.2, 8));
  const boxGeo = regGeo(new THREE.BoxGeometry(0.55, 1.35, 0.4));
  const lampGeo = regGeo(new THREE.SphereGeometry(0.14, 8, 8));

  const nsGreenMat = regMat(new THREE.MeshBasicMaterial({ color: '#10b981' }));
  const nsRedMat = regMat(new THREE.MeshBasicMaterial({ color: '#450a0a' }));
  const ewGreenMat = regMat(new THREE.MeshBasicMaterial({ color: '#064e3b' }));
  const ewRedMat = regMat(new THREE.MeshBasicMaterial({ color: '#ef4444' }));

  for (const rx of [-150, 0, 150]) {
    for (const rz of [0, 110]) {
      // Corner signal pole
      const sg = new THREE.Group();
      sg.position.set(rx - 12.2, 0, rz - 12.2);
      const p = new THREE.Mesh(poleGeo, poleMat);
      p.position.y = 2.6;
      const b = new THREE.Mesh(boxGeo, poleMat);
      b.position.y = 4.6;
      const lTop = new THREE.Mesh(lampGeo, ewRedMat);
      lTop.position.set(0, 4.95, 0.22);
      const lBot = new THREE.Mesh(lampGeo, ewGreenMat);
      lBot.position.set(0, 4.28, 0.22);
      sg.add(p, b, lTop, lBot);
      group.add(sg);

      // Authentic HK Bilingual Street Sign mounted beside major junctions
      const ew = HK_EW_NAMES[rz];
      const ns = HK_NS_NAMES[rx];
      if (ew) {
        const sTex = tex.makeStreetSign(ew.zh, ew.en);
        const sMat = regMat(new THREE.MeshStandardMaterial({ map: sTex, emissiveMap: sTex, emissive: '#ffffff', emissiveIntensity: 0.25, roughness: 0.45 }));
        const plate = new THREE.Mesh(regGeo(new THREE.PlaneGeometry(4.4, 1.35)), sMat);
        plate.position.set(rx + 13.5, 3.6, rz - 12.5);
        group.add(plate);
      }
      if (ns && rz === 0) {
        const sTex = tex.makeStreetSign(ns.zh, ns.en);
        const sMat = regMat(new THREE.MeshStandardMaterial({ map: sTex, emissiveMap: sTex, emissive: '#ffffff', emissiveIntensity: 0.25, roughness: 0.45 }));
        const plate = new THREE.Mesh(regGeo(new THREE.PlaneGeometry(4.4, 1.35)), sMat);
        plate.position.set(rx - 12.8, 3.8, rz + 13.5);
        plate.rotation.y = Math.PI * 0.5;
        group.add(plate);
      }
    }
  }

  // 4. HERO LANDMARKS (Authentic Hong Kong Central Architecture!)
  const officeMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.officeDiffuse,
    emissiveMap: tex.officeEmissive,
    emissive: '#ffffff',
    emissiveIntensity: 1.0,
    roughness: 0.18,
    metalness: 0.72,
  }));
  const ifcMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.ifcDiffuse,
    emissiveMap: tex.ifcEmissive,
    emissive: '#d8eeff',
    emissiveIntensity: 1.0,
    roughness: 0.12,
    metalness: 0.85,
  }));
  const jardineMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.jardineDiffuse,
    emissiveMap: tex.jardineEmissive,
    emissive: '#fff4d8',
    emissiveIntensity: 1.0,
    roughness: 0.35,
    metalness: 0.55,
  }));
  const bocMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.bocDiffuse,
    emissiveMap: tex.bocEmissive,
    emissive: '#e0f4ff',
    emissiveIntensity: 1.0,
    roughness: 0.14,
    metalness: 0.82,
  }));
  const centerMat = regMat(new THREE.MeshStandardMaterial({
    map: tex.centerDiffuse,
    emissiveMap: tex.centerEmissive,
    emissive: '#9be7ff',
    emissiveIntensity: 1.0,
    roughness: 0.16,
    metalness: 0.78,
  }));
  emisMats.push(officeMat, ifcMat, jardineMat, bocMat, centerMat);

  const whiteLedMat = regMat(new THREE.MeshBasicMaterial({ color: '#f0f9ff' }));
  const steelMat = regMat(new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.32, metalness: 0.82 }));
  ledGlowMats.push(whiteLedMat);

  // 4A. Two IFC (412m scaled to 192m) — tapering glass tower + iconic notched crown
  const ifcG = new THREE.Group();
  ifcG.position.set(-75, 0, -52);
  const ifcBase = new THREE.Mesh(regGeo(new THREE.BoxGeometry(46, 86, 44)), ifcMat);
  ifcBase.position.y = 43;
  ifcBase.castShadow = true;
  const ifcMid = new THREE.Mesh(regGeo(new THREE.BoxGeometry(39, 64, 37)), ifcMat);
  ifcMid.position.y = 118;
  const ifcTop = new THREE.Mesh(regGeo(new THREE.BoxGeometry(32, 30, 30)), ifcMat);
  ifcTop.position.y = 165;
  // Iconic sculpted metallic crown fingers
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(regGeo(new THREE.BoxGeometry(36, 12, 3.2)), steelMat);
    fin.position.set(0, 184 + (i % 2) * 3, -12 + i * 8);
    ifcG.add(fin);
  }
  const ifcRing = new THREE.Mesh(regGeo(new THREE.BoxGeometry(33.5, 1.4, 31.5)), whiteLedMat);
  ifcRing.position.y = 180;
  ifcG.add(ifcBase, ifcMid, ifcTop, ifcRing);
  group.add(ifcG);

  // 4B. Jardine House (iconic circular porthole facade!)
  const jardG = new THREE.Group();
  jardG.position.set(75, 0, -52);
  const jardBody = new THREE.Mesh(regGeo(new THREE.BoxGeometry(44, 98, 34)), jardineMat);
  jardBody.position.y = 49;
  jardBody.castShadow = true;
  const jardCap = new THREE.Mesh(regGeo(new THREE.BoxGeometry(40, 4, 30)), steelMat);
  jardCap.position.y = 100;
  jardG.add(jardBody, jardCap);
  group.add(jardG);

  // 4C. HSBC Main Building (Norman Foster exposed steel masts, trusses & open atrium!)
  const hsbcG = new THREE.Group();
  hsbcG.position.set(75, 0, 165);
  const hsbcCore = new THREE.Mesh(regGeo(new THREE.BoxGeometry(34, 82, 28)), officeMat);
  hsbcCore.position.y = 53; // raised atrium underneath for flowing qi!
  hsbcG.add(hsbcCore);
  for (const mx of [-20, -6.5, 6.5, 20]) {
    for (const mz of [-17, 17]) {
      const mast = new THREE.Mesh(regGeo(new THREE.CylinderGeometry(1.15, 1.15, 96, 8)), steelMat);
      mast.position.set(mx, 48, mz);
      hsbcG.add(mast);
    }
  }
  for (const ty of [18, 36, 54, 72, 90]) {
    const truss = new THREE.Mesh(regGeo(new THREE.BoxGeometry(44, 2.2, 37)), steelMat);
    truss.position.y = ty;
    hsbcG.add(truss);
  }
  group.add(hsbcG);

  // 4D. Bank of China Tower (I.M. Pei asymmetrical triangular prisms + crisp white LED diagonals!)
  const bocG = new THREE.Group();
  bocG.position.set(225, 0, 165);
  const triShape = (s: number) => {
    const sh = new THREE.Shape();
    sh.moveTo(-s, -s);
    sh.lineTo(s, -s);
    sh.lineTo(-s, s);
    sh.closePath();
    return sh;
  };
  const quadrantDefs: Array<[number, number, number]> = [
    [0, 0, 176],
    [Math.PI / 2, 0.2, 138],
    [Math.PI, 0.2, 102],
    [Math.PI * 1.5, 0.2, 70],
  ];
  quadrantDefs.forEach(([rot, _pad, h]) => {
    const g = regGeo(new THREE.ExtrudeGeometry(triShape(20), { depth: h, bevelEnabled: false }));
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, bocMat);
    m.rotation.y = rot;
    m.castShadow = true;
    bocG.add(m);
  });
  // Crisp white signature X-brace LED strips on BOC facades
  const stripMat = regMat(new THREE.MeshBasicMaterial({ color: '#f8fafc' }));
  for (const faceZ of [-21, 21]) {
    for (let k = 0; k < 3; k++) {
      const diag = new THREE.Mesh(regGeo(new THREE.BoxGeometry(56, 0.9, 0.9)), stripMat);
      diag.position.set(0, 32 + k * 42, faceZ);
      diag.rotation.z = Math.PI * 0.25;
      bocG.add(diag);
      const diag2 = diag.clone();
      diag2.rotation.z = -Math.PI * 0.25;
      bocG.add(diag2);
    }
  }
  const spireGeo = regGeo(new THREE.CylinderGeometry(0.35, 0.9, 44, 6));
  const sp1 = new THREE.Mesh(spireGeo, stripMat);
  sp1.position.set(-14, 198, -14);
  const sp2 = sp1.clone();
  sp2.position.set(12, 158, -12);
  bocG.add(sp1, sp2);
  group.add(bocG);

  // 4E. The Center (346m scaled to 164m)
  const ctrG = new THREE.Group();
  ctrG.position.set(-225, 0, 165);
  const c1 = new THREE.Mesh(regGeo(new THREE.BoxGeometry(44, 118, 44)), centerMat);
  c1.position.y = 59;
  const c2 = new THREE.Mesh(regGeo(new THREE.BoxGeometry(32, 34, 32)), centerMat);
  c2.position.y = 135;
  const cBand = new THREE.Mesh(regGeo(new THREE.BoxGeometry(45, 2.2, 45)), whiteLedMat);
  cBand.position.y = 118;
  const cSpire = new THREE.Mesh(regGeo(new THREE.CylinderGeometry(0.3, 1.4, 24, 8)), whiteLedMat);
  cSpire.position.y = 164;
  ctrG.add(c1, c2, cBand, cSpire);
  group.add(ctrG);

  // 4F. Central Star Ferry Pier No. 7 (iconic green roof + clocktower!)
  const pierG = new THREE.Group();
  pierG.position.set(0, 0, -152);
  const pierBody = new THREE.Mesh(regGeo(new THREE.BoxGeometry(56, 10, 22)), regMat(new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.65 })));
  pierBody.position.y = 5;
  const pierRoof = new THREE.Mesh(regGeo(new THREE.BoxGeometry(60, 2.4, 26)), regMat(new THREE.MeshStandardMaterial({ color: '#1f6f54', roughness: 0.55 })));
  pierRoof.position.y = 11.2;
  const clockT = new THREE.Mesh(regGeo(new THREE.BoxGeometry(6.5, 22, 6.5)), regMat(new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.55 })));
  clockT.position.set(-18, 11, 8);
  const clockFace = new THREE.Mesh(regGeo(new THREE.CircleGeometry(2.0, 16)), whiteLedMat);
  clockFace.position.set(-18, 18.5, 11.35);
  pierG.add(pierBody, pierRoof, clockT, clockFace);
  group.add(pierG);

  // 4G. Hong Kong Observation Wheel (60m rotating wheel with 24 illuminated cabins!)
  const wheelStand = new THREE.Group();
  wheelStand.position.set(HK_WHEEL_POS.x, 0, HK_WHEEL_POS.z);
  const legGeo = regGeo(new THREE.CylinderGeometry(0.9, 1.3, 34, 8));
  const l1 = new THREE.Mesh(legGeo, steelMat);
  l1.position.set(-9, 15, 0);
  l1.rotation.z = -0.26;
  const l2 = l1.clone();
  l2.position.x = 9;
  l2.rotation.z = 0.26;
  wheelStand.add(l1, l2);

  const wheelRotor = new THREE.Group();
  wheelRotor.position.set(0, 32, 0);
  const rim = new THREE.Mesh(regGeo(new THREE.TorusGeometry(HK_WHEEL_POS.radius, 0.75, 10, 40)), whiteLedMat);
  wheelRotor.add(rim);
  const spokeGeo = regGeo(new THREE.BoxGeometry(0.32, HK_WHEEL_POS.radius * 2, 0.32));
  const cabGeo = regGeo(new THREE.BoxGeometry(2.4, 2.2, 2.2));
  const cabMat = regMat(new THREE.MeshBasicMaterial({ color: '#ffe4b5' }));
  for (let i = 0; i < 12; i++) {
    const sp = new THREE.Mesh(spokeGeo, steelMat);
    sp.rotation.z = (i / 12) * Math.PI;
    wheelRotor.add(sp);
  }
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const cab = new THREE.Mesh(cabGeo, cabMat);
    cab.position.set(Math.cos(a) * HK_WHEEL_POS.radius, Math.sin(a) * HK_WHEEL_POS.radius, 0);
    wheelRotor.add(cab);
  }
  wheelStand.add(wheelRotor);
  group.add(wheelStand);

  // 4H. 2 Open Drive-Through Pay 'n' Spray Luxury Detailing Bays (no blocking box collider inside!)
  const pnsSignCanvas = document.createElement('canvas');
  pnsSignCanvas.width = 512;
  pnsSignCanvas.height = 128;
  const pctx = pnsSignCanvas.getContext('2d')!;
  pctx.fillStyle = '#062c22';
  pctx.fillRect(0, 0, 512, 128);
  pctx.strokeStyle = '#d4af68';
  pctx.lineWidth = 8;
  pctx.strokeRect(8, 8, 496, 112);
  pctx.fillStyle = '#34d399';
  pctx.textAlign = 'center';
  pctx.textBaseline = 'middle';
  pctx.font = 'bold 54px -apple-system, Helvetica Neue, sans-serif';
  pctx.fillText("PAY 'N' SPRAY", 256, 52);
  pctx.fillStyle = '#f3e5c3';
  pctx.font = 'bold 24px "PingFang HK", sans-serif';
  pctx.fillText('噴漆修復 · 立即消除通緝', 256, 98);
  const pnsSignTex = new THREE.CanvasTexture(pnsSignCanvas);
  pnsSignTex.colorSpace = THREE.SRGBColorSpace;
  disposables.push(pnsSignTex);

  const pnsRoofMat = regMat(new THREE.MeshStandardMaterial({ color: '#18202c', roughness: 0.45, metalness: 0.72 }));
  const pnsSignMat = regMat(new THREE.MeshBasicMaterial({ map: pnsSignTex }));
  const pnsPadMat = regMat(new THREE.MeshBasicMaterial({ color: '#10b981', transparent: true, opacity: 0.3 }));
  const pnsGlowMats: THREE.MeshBasicMaterial[] = [pnsPadMat];
  const pnsColGeo = regGeo(new THREE.BoxGeometry(1.1, 8.6, 1.1));
  const pnsPillarColliders: HkBoxDef[] = [];

  for (const pns of HK_PAY_N_SPRAYS) {
    const pg = new THREE.Group();
    pg.position.set(pns.x, 0, pns.z);
    // Open-front & open-back drive-through canopy (car enters from Connaught Rd or Man Kwong St!)
    const roof = new THREE.Mesh(regGeo(new THREE.BoxGeometry(pns.w, 1.2, pns.d)), pnsRoofMat);
    roof.position.y = pns.h - 0.6;
    roof.castShadow = true;
    const goldEdge = new THREE.Mesh(regGeo(new THREE.BoxGeometry(pns.w + 0.4, 0.35, pns.d + 0.4)), regMat(new THREE.MeshBasicMaterial({ color: '#d4af68' })));
    goldEdge.position.y = pns.h;
    pg.add(roof, goldEdge);

    // 4 slim corner columns (only 1.1m wide, leaving wide 18m drive lane!)
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const cx = sx * (pns.w * 0.5 - 0.8);
        const cz = sz * (pns.d * 0.5 - 0.8);
        const col = new THREE.Mesh(pnsColGeo, pnsRoofMat);
        col.position.set(cx, 4.3, cz);
        pg.add(col);
        pnsPillarColliders.push({
          id: `${pns.id}_col_${sx}_${sz}`,
          x: pns.x + cx,
          z: pns.z + cz,
          w: 1.1,
          d: 1.1,
          h: 8.6,
          kind: 'commercial',
        });
      }
    }

    // Glowing signs facing South (Connaught Rd) & North (Man Kwong St)
    const signGeo = regGeo(new THREE.PlaneGeometry(pns.w - 3, 3.2));
    const sSouth = new THREE.Mesh(signGeo, pnsSignMat);
    sSouth.position.set(0, pns.h - 0.6, pns.d * 0.5 + 0.08);
    const sNorth = new THREE.Mesh(signGeo, pnsSignMat);
    sNorth.position.set(0, pns.h - 0.6, -pns.d * 0.5 - 0.08);
    sNorth.rotation.y = Math.PI;
    const pad = new THREE.Mesh(regGeo(new THREE.PlaneGeometry(pns.w - 4, pns.d - 2)), pnsPadMat);
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.09;
    const bayLight = new THREE.PointLight('#34d399', 26, 26, 1.5);
    bayLight.position.set(0, pns.h - 1.5, 0);
    pg.add(sSouth, sNorth, pad, bayLight);
    group.add(pg);
  }

  // 5. Infill Central Commercial Buildings
  const infill = buildHkInfillBuildings(osmOverride);
  for (const b of infill) {
    const m = new THREE.Mesh(regGeo(new THREE.BoxGeometry(b.w, b.h, b.d)), b.kind === 'office' ? officeMat : bocMat);
    m.position.set(b.x, b.h * 0.5, b.z);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
  }

  // 6. Victoria Peak (太平山) lush sculpted ridge + Mid-Levels residential towers behind Central
  const peakMat = regMat(new THREE.MeshStandardMaterial({ color: '#1b3828', roughness: 0.96, metalness: 0 }));
  const peakDefs: Array<[number, number, number, number, number]> = [
    [-260, 440, 260, 145, 220],
    [0, 460, 320, 195, 240],
    [290, 450, 280, 165, 220],
  ];
  for (const [px, pz, rx, h, rz] of peakDefs) {
    const pg = regGeo(new THREE.ConeGeometry(1, 1, 9));
    const pm = new THREE.Mesh(pg, peakMat);
    pm.scale.set(rx, h, rz);
    pm.position.set(px, h * 0.42 - 6, pz);
    group.add(pm);
  }
  // Mid-Levels glowing apartment silhouettes clinging to the Peak slope
  for (let i = 0; i < 16; i++) {
    const mx = -360 + i * 48;
    const mz = HK_PEAK_START_Z + 18 + (i % 3) * 22;
    const mh = 36 + (i % 4) * 14;
    const tw = new THREE.Mesh(regGeo(new THREE.BoxGeometry(16, mh, 14)), officeMat);
    tw.position.set(mx, mh * 0.5 + 8, mz);
    group.add(tw);
  }

  // 7. Distant Kowloon / Tsim Sha Tsui Skyline across Victoria Harbour (z ~ -640)
  const klnLand = new THREE.Mesh(regGeo(new THREE.BoxGeometry(1800, 12, 160)), groundMat);
  klnLand.position.set(0, -4, -670);
  group.add(klnLand);

  // ICC (tallest landmark in Kowloon!)
  const icc = new THREE.Mesh(regGeo(new THREE.BoxGeometry(52, 232, 48)), ifcMat);
  icc.position.set(-280, 116, -640);
  group.add(icc);

  for (let i = 0; i < 24; i++) {
    const kx = -520 + i * 46;
    if (Math.abs(kx + 280) < 42) continue;
    const kh = 32 + ((i * 29) % 88);
    const kb = new THREE.Mesh(regGeo(new THREE.BoxGeometry(30 + (i % 3) * 8, kh, 32)), i % 2 === 0 ? officeMat : bocMat);
    kb.position.set(kx, kh * 0.5, -625 - (i % 3) * 26);
    group.add(kb);
  }

  // 8. Animated Star Ferries (classic green/white double-ended HK ferries!)
  const ferryGreen = regMat(new THREE.MeshStandardMaterial({ color: '#1b6b4c', roughness: 0.48 }));
  const ferryWhite = regMat(new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.5 }));
  const ferryGlow = regMat(new THREE.MeshBasicMaterial({ color: '#ffe8a8' }));
  const buildFerry = () => {
    const fg = new THREE.Group();
    const hull = new THREE.Mesh(regGeo(new THREE.BoxGeometry(22, 2.8, 7.6)), ferryGreen);
    hull.position.y = 0.8;
    const upper = new THREE.Mesh(regGeo(new THREE.BoxGeometry(18, 2.6, 7.2)), ferryWhite);
    upper.position.y = 3.4;
    const win = new THREE.Mesh(regGeo(new THREE.BoxGeometry(16, 1.0, 7.4)), ferryGlow);
    win.position.y = 3.4;
    fg.add(hull, upper, win);
    return fg;
  };
  const ferry1 = buildFerry();
  ferry1.position.set(-120, -1.2, -250);
  const ferry2 = buildFerry();
  ferry2.position.set(160, -1.2, -330);
  group.add(ferry1, ferry2);

  // 9. Waterfront Palms & Street Banyan Trees (InstancedMesh!)
  const tSpots: Array<[number, number]> = [];
  for (let x = -420; x <= 420; x += 36) {
    if (Math.abs(x) < 38 || Math.abs(x - 102) < 32) continue;
    tSpots.push([x, -124]);
  }
  const trunkInst = new THREE.InstancedMesh(regGeo(new THREE.CylinderGeometry(0.28, 0.44, 7.2, 6)), regMat(new THREE.MeshStandardMaterial({ color: '#5c4636', roughness: 0.92 })), tSpots.length);
  const crownInst = new THREE.InstancedMesh(regGeo(new THREE.DodecahedronGeometry(3.2, 0)), regMat(new THREE.MeshStandardMaterial({ color: '#1f613b', roughness: 0.85 })), tSpots.length);
  tSpots.forEach(([x, z], i) => {
    dummy.position.set(x, 3.6, z);
    dummy.rotation.set(0, i * 0.7, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
    dummy.position.set(x, 7.8, z);
    dummy.scale.set(1.2, 0.95, 1.2);
    dummy.updateMatrix();
    crownInst.setMatrixAt(i, dummy.matrix);
  });
  trunkInst.instanceMatrix.needsUpdate = true;
  crownInst.instanceMatrix.needsUpdate = true;
  group.add(trunkInst, crownInst);

  let signalTimer = 0;
  let currentPhase: SignalPhase = 'EW_GREEN';

  return {
    group,
    colliders: [...HK_HERO_LANDMARKS, ...infill, ...pnsPillarColliders],
    signalPhase: currentPhase,
    updateVisuals: (dt, nightFactor, rainFactor, timeSec) => {
      // Animate iconic HK Observation Wheel slowly
      wheelRotor.rotation.z += dt * 0.085;

      // Animate 2 Star Ferries gliding smoothly across Victoria Harbour
      ferry1.position.x = -380 + ((timeSec * 11 + 260) % 760);
      ferry2.position.x = 380 - ((timeSec * 8.5 + 140) % 760);

      // Synchronized traffic lights (NS / EW)
      signalTimer = (signalTimer + dt) % 16;
      if (signalTimer < 6.5) currentPhase = 'EW_GREEN';
      else if (signalTimer < 8.0) currentPhase = 'EW_YELLOW';
      else if (signalTimer < 14.5) currentPhase = 'NS_GREEN';
      else currentPhase = 'NS_YELLOW';

      const ewG = currentPhase === 'EW_GREEN';
      const ewR = currentPhase === 'NS_GREEN' || currentPhase === 'NS_YELLOW';
      ewGreenMat.color.set(ewG ? '#10b981' : currentPhase === 'EW_YELLOW' ? '#f59e0b' : '#064e3b');
      ewRedMat.color.set(ewR ? '#ef4444' : '#450a0a');
      nsGreenMat.color.set(currentPhase === 'NS_GREEN' ? '#10b981' : '#064e3b');
      nsRedMat.color.set(ewG ? '#ef4444' : '#450a0a');

      // Nighttime window glow & rain wet asphalt sheen
      const eLevel = 0.08 + nightFactor * 1.15;
      for (const m of emisMats) m.emissiveIntensity = eLevel;
      for (const pm of pnsGlowMats) pm.opacity = 0.2 + Math.sin(timeSec * 3.2) * 0.1;
      for (const rm of roadMats) {
        rm.roughness = THREE.MathUtils.lerp(0.84, 0.22, rainFactor);
        rm.metalness = THREE.MathUtils.lerp(0.1, 0.56, rainFactor);
      }

      return currentPhase;
    },
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
