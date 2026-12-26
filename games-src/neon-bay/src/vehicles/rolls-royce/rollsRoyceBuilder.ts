import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { DrivableVehicleKind } from '../../store/gameStore';
import { HK_VEHICLE_SPECS } from './rollsRoyceSpec';

export const RR_BESPOKE_SCHEMES: Array<{ name: string; lower: string; upper: string }> = [
  { name: '午夜蓝 × 香槟银', lower: '#101D35', upper: '#C9CFD6' },
  { name: '曜石黑 × 香槟金', lower: '#141418', upper: '#D4AF68' },
  { name: '英伦墨绿 × 亮银', lower: '#0D2E25', upper: '#CBD5E1' },
  { name: '勃艮第酒红 × 冰银', lower: '#4A0E1C', upper: '#E2E8F0' },
  { name: '珍珠白 × 炭黑顶', lower: '#E2E8F0', upper: '#1E293B' },
];

export interface VehicleRigParts {
  bodyGroup: THREE.Group;
  wheelGroups: THREE.Group[];
  wheelSpinGroups: THREE.Group[];
  tailLightMat: THREE.MeshBasicMaterial;
  headBeams: THREE.SpotLight[];
  isCustomGlb: boolean;
  setPaintScheme?: (lowerHex: string, upperHex: string) => void;
  dispose: () => void;
}

// Create authentic sculpted Rolls-Royce Phantom VIII multi-spoke alloy wheel with brake disc & caliper
function makeRollsWheel(radius: number, disposables: Array<{ dispose: () => void }>): THREE.Group {
  const g = new THREE.Group();
  const tireMat = new THREE.MeshStandardMaterial({ color: '#14171d', roughness: 0.88, metalness: 0.06 });
  const alloyMat = new THREE.MeshStandardMaterial({ color: '#d4d8df', roughness: 0.14, metalness: 0.94 });
  const discMat = new THREE.MeshStandardMaterial({ color: '#64748b', roughness: 0.32, metalness: 0.82 });
  const tireGeo = new THREE.CylinderGeometry(radius, radius, 0.28, 22);
  tireGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(radius * 0.72, radius * 0.72, 0.295, 18);
  rimGeo.rotateZ(Math.PI / 2);
  const discGeo = new THREE.CylinderGeometry(radius * 0.56, radius * 0.56, 0.12, 16);
  discGeo.rotateZ(Math.PI / 2);
  const capGeo = new THREE.CylinderGeometry(radius * 0.22, radius * 0.22, 0.315, 12);
  capGeo.rotateZ(Math.PI / 2);
  const spokeGeo = new THREE.BoxGeometry(0.305, radius * 1.38, 0.036);
  disposables.push(tireMat, alloyMat, discMat, tireGeo, rimGeo, discGeo, capGeo, spokeGeo);

  g.add(new THREE.Mesh(tireGeo, tireMat));
  const disc = new THREE.Mesh(discGeo, discMat);
  g.add(disc);
  for (let i = 0; i < 6; i++) {
    const sp = new THREE.Mesh(spokeGeo, alloyMat);
    sp.rotation.x = (i / 6) * Math.PI;
    g.add(sp);
  }
  const hub = new THREE.Mesh(capGeo, new THREE.MeshStandardMaterial({ color: '#101d35', roughness: 0.15, metalness: 0.8 }));
  g.add(hub);
  const outerRing = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.71, 0.025, 8, 24), alloyMat);
  outerRing.rotation.y = Math.PI / 2;
  outerRing.position.x = 0.13;
  const outerRingL = outerRing.clone();
  outerRingL.position.x = -0.13;
  g.add(outerRing, outerRingL);
  disposables.push(outerRing.geometry, outerRing.material as THREE.Material);
  return g;
}

/** Track B: High-precision procedural PBR Rolls-Royce Phantom VIII matching Leo's 3-view photo */
export function buildParametricRollsRoyce(wheelMountTarget: THREE.Object3D): VehicleRigParts {
  const s = HK_VEHICLE_SPECS.rolls_royce;
  const bodyGroup = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const reg = <T extends { dispose: () => void }>(x: T): T => { disposables.push(x); return x; };

  // Two-tone signature clearcoat PBR paint!
  const midnightBlue = reg(new THREE.MeshPhysicalMaterial({
    color: '#101D35',
    metalness: 0.65,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.45,
  }));
  const champagneSilver = reg(new THREE.MeshPhysicalMaterial({
    color: '#C9CFD6',
    metalness: 0.82,
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.6,
  }));
  const chromeMat = reg(new THREE.MeshStandardMaterial({
    color: '#f1f5f9',
    metalness: 0.98,
    roughness: 0.06,
    envMapIntensity: 1.8,
  }));
  const glassMat = reg(new THREE.MeshPhysicalMaterial({
    color: '#0f172a',
    metalness: 0.15,
    roughness: 0.06,
    transmission: 0.18,
    transparent: true,
    opacity: 0.88,
    clearcoat: 1.0,
    envMapIntensity: 1.6,
  }));
  const darkTrim = reg(new THREE.MeshStandardMaterial({ color: '#141923', roughness: 0.55, metalness: 0.35 }));
  const drlMat = reg(new THREE.MeshBasicMaterial({ color: '#f8fafc' }));
  const tailLightMat = reg(new THREE.MeshBasicMaterial({ color: '#b91c1c' }));

  // Sculpted lower hull profile (long stately bonnet, upright nose, subtle rear taper)
  const hullShape = new THREE.Shape();
  hullShape.moveTo(-2.72, -0.26);
  hullShape.lineTo(2.70, -0.26);
  hullShape.lineTo(2.76, 0.24);
  hullShape.lineTo(2.40, 0.42);
  hullShape.lineTo(-2.68, 0.42);
  hullShape.lineTo(-2.78, 0.28);
  hullShape.closePath();

  const hullGeo = reg(new THREE.ExtrudeGeometry(hullShape, {
    depth: s.chassisW - 0.14,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    bevelSegments: 3,
  }));
  // Rotate so shape X runs along Z axis (front = -Z)
  hullGeo.center();
  hullGeo.rotateY(Math.PI / 2);
  const hull = new THREE.Mesh(hullGeo, midnightBlue);
  hull.position.set(0, 0.08, 0);
  hull.castShadow = true;
  hull.receiveShadow = true;
  bodyGroup.add(hull);

  // Two-tone Champagne Silver upper bonnet + roof + C-pillar deck
  const bonnet = new THREE.Mesh(reg(new THREE.BoxGeometry(s.chassisW * 0.86, 0.08, 1.92)), champagneSilver);
  bonnet.position.set(0, 0.49, -1.78);
  bodyGroup.add(bonnet);

  const cabinShape = new THREE.Shape();
  cabinShape.moveTo(-1.05, 0.0);
  cabinShape.lineTo(1.55, 0.0);
  cabinShape.lineTo(1.18, 0.56);
  cabinShape.lineTo(-0.78, 0.58);
  cabinShape.closePath();
  const cabinGeo = reg(new THREE.ExtrudeGeometry(cabinShape, {
    depth: s.chassisW * 0.78,
    bevelEnabled: true,
    bevelThickness: 0.05,
    bevelSize: 0.04,
    bevelSegments: 2,
  }));
  cabinGeo.center();
  cabinGeo.rotateY(Math.PI / 2);
  const cabin = new THREE.Mesh(cabinGeo, glassMat);
  cabin.position.set(0, 0.76, 0.36);
  cabin.castShadow = true;
  bodyGroup.add(cabin);

  // Silver roof cap & thick iconic Phantom C-pillars
  const roofCap = new THREE.Mesh(reg(new THREE.BoxGeometry(s.chassisW * 0.78, 0.09, 2.02)), champagneSilver);
  roofCap.position.set(0, 1.07, 0.32);
  bodyGroup.add(roofCap);

  const bootDeck = new THREE.Mesh(reg(new THREE.BoxGeometry(s.chassisW * 0.86, 0.09, 0.92)), champagneSilver);
  bootDeck.position.set(0, 0.51, 2.28);
  bodyGroup.add(bootDeck);

  // Chrome waist beltline + coach-door paired center handles!
  const beltGeo = reg(new THREE.BoxGeometry(0.03, 0.035, 5.1));
  const beltL = new THREE.Mesh(beltGeo, chromeMat);
  beltL.position.set(-s.chassisW * 0.5 - 0.01, 0.44, 0);
  const beltR = beltL.clone();
  beltR.position.x = s.chassisW * 0.5 + 0.01;
  bodyGroup.add(beltL, beltR);

  const handleGeo = reg(new THREE.BoxGeometry(0.04, 0.035, 0.36));
  for (const sx of [-1, 1]) {
    const h = new THREE.Mesh(handleGeo, chromeMat);
    h.position.set(sx * (s.chassisW * 0.5 + 0.015), 0.32, 0.34);
    bodyGroup.add(h);
  }

  // Parthenon Temple upright stainless-steel front grille (16 slats!)
  const grilleFrame = new THREE.Mesh(reg(new THREE.BoxGeometry(0.96, 0.62, 0.14)), chromeMat);
  grilleFrame.position.set(0, 0.18, -2.74);
  const grilleDark = new THREE.Mesh(reg(new THREE.BoxGeometry(0.84, 0.54, 0.15)), darkTrim);
  grilleDark.position.set(0, 0.18, -2.745);
  bodyGroup.add(grilleFrame, grilleDark);
  const slatGeo = reg(new THREE.BoxGeometry(0.022, 0.54, 0.165));
  for (let i = 0; i < 15; i++) {
    const sl = new THREE.Mesh(slatGeo, chromeMat);
    sl.position.set(-0.38 + (i / 14) * 0.76, 0.18, -2.748);
    bodyGroup.add(sl);
  }

  // Spirit of Ecstasy miniature chrome hood figurine
  const soeBase = new THREE.Mesh(reg(new THREE.CylinderGeometry(0.03, 0.045, 0.04, 8)), chromeMat);
  soeBase.position.set(0, 0.55, -2.68);
  const soeBody = new THREE.Mesh(reg(new THREE.ConeGeometry(0.028, 0.14, 6)), chromeMat);
  soeBody.position.set(0, 0.63, -2.67);
  soeBody.rotation.x = 0.25;
  bodyGroup.add(soeBase, soeBody);

  // Rectangular double-ring LED headlights
  const hlGeo = reg(new THREE.BoxGeometry(0.42, 0.14, 0.06));
  const hlL = new THREE.Mesh(hlGeo, drlMat);
  hlL.position.set(-0.72, 0.30, -2.745);
  const hlR = hlL.clone();
  hlR.position.x = 0.72;
  bodyGroup.add(hlL, hlR);

  // Lower bumper air intake & chrome trim
  const intake = new THREE.Mesh(reg(new THREE.BoxGeometry(1.76, 0.16, 0.08)), darkTrim);
  intake.position.set(0, -0.14, -2.73);
  bodyGroup.add(intake);

  // Signature trapezoidal crimson-ring LED taillights + rear chrome RR plate + dual exhausts
  const tlGeo = reg(new THREE.BoxGeometry(0.24, 0.28, 0.06));
  const tlL = new THREE.Mesh(tlGeo, tailLightMat);
  tlL.position.set(-0.82, 0.26, 2.745);
  const tlR = tlL.clone();
  tlR.position.x = 0.82;
  const plateBg = new THREE.Mesh(reg(new THREE.BoxGeometry(0.48, 0.14, 0.05)), darkTrim);
  plateBg.position.set(0, 0.24, 2.745);
  const exGeo = reg(new THREE.BoxGeometry(0.24, 0.08, 0.1));
  const exL = new THREE.Mesh(exGeo, chromeMat);
  exL.position.set(-0.62, -0.16, 2.74);
  const exR = exL.clone();
  exR.position.x = 0.62;
  bodyGroup.add(tlL, tlR, plateBg, exL, exR);

  // Twin SpotLight headlight beams
  const headBeams: THREE.SpotLight[] = [];
  const beam = new THREE.SpotLight('#eef6ff', 42, 62, Math.PI * 0.22, 0.52, 1.3);
  beam.position.set(0, 0.42, -2.7);
  const target = new THREE.Object3D();
  target.position.set(0, -1.0, -28);
  bodyGroup.add(beam, target);
  beam.target = target;
  headBeams.push(beam);

  // 4 independent steering/spinning/bouncing multi-spoke wheels
  const wheelGroups: THREE.Group[] = [];
  const wheelSpinGroups: THREE.Group[] = [];
  for (let i = 0; i < 4; i++) {
    const steerG = new THREE.Group();
    const spinG = makeRollsWheel(s.wheelRadius, disposables);
    steerG.add(spinG);
    wheelMountTarget.add(steerG);
    wheelGroups.push(steerG);
    wheelSpinGroups.push(spinG);
  }

  return {
    bodyGroup,
    wheelGroups,
    wheelSpinGroups,
    tailLightMat,
    headBeams,
    isCustomGlb: false,
    setPaintScheme: (lowerHex: string, upperHex: string) => {
      midnightBlue.color.set(lowerHex);
      champagneSilver.color.set(upperHex);
    },
    dispose: () => {
      wheelGroups.forEach((wg) => wheelMountTarget.remove(wg));
      disposables.forEach((d) => d.dispose());
    },
  };
}

/** Track A: Automatic GLTFLoader + DRACOLoader hot-loader for Colab rolls_royce_phantom.glb */
export async function loadCustomRollsRoyceGlb(
  url: string,
  wheelMountTarget: THREE.Object3D
): Promise<VehicleRigParts> {
  const loader = new GLTFLoader();
  const draco = new DRACOLoader();
  draco.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
  loader.setDRACOLoader(draco);

  const gltf = await loader.loadAsync(url);
  const root = gltf.scene;
  const bodyGroup = new THREE.Group();
  const wheelGroups: THREE.Group[] = [];
  const wheelSpinGroups: THREE.Group[] = [];
  const names = ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'];

  // Apply clearcoat PBR sheen to body paint meshes
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      m.castShadow = true;
      m.receiveShadow = true;
      const mat = m.material as THREE.MeshStandardMaterial;
      if (mat && mat.isMeshStandardMaterial) {
        const phys = new THREE.MeshPhysicalMaterial({
          color: mat.color,
          map: mat.map,
          metalness: Math.max(0.45, mat.metalness),
          roughness: Math.min(0.24, mat.roughness || 0.18),
          clearcoat: 1.0,
          clearcoatRoughness: 0.05,
        });
        m.material = phys;
      }
    }
  });

  for (const n of names) {
    const found = root.getObjectByName(n);
    const steerG = new THREE.Group();
    const spinG = new THREE.Group();
    if (found) {
      found.removeFromParent();
      found.position.set(0, 0, 0);
      spinG.add(found);
    }
    steerG.add(spinG);
    wheelMountTarget.add(steerG);
    wheelGroups.push(steerG);
    wheelSpinGroups.push(spinG);
  }

  bodyGroup.add(root);
  const tailLightMat = new THREE.MeshBasicMaterial({ color: '#dc2626' });
  const beam = new THREE.SpotLight('#eef6ff', 42, 62, Math.PI * 0.22, 0.52, 1.3);
  beam.position.set(0, 0.42, -2.7);
  const t = new THREE.Object3D();
  t.position.set(0, -1, -28);
  bodyGroup.add(beam, t);
  beam.target = t;
  draco.dispose();

  return {
    bodyGroup,
    wheelGroups,
    wheelSpinGroups,
    tailLightMat,
    headBeams: [beam],
    isCustomGlb: true,
    dispose: () => {
      wheelGroups.forEach((wg) => wheelMountTarget.remove(wg));
      tailLightMat.dispose();
    },
  };
}

/** High-detail authentic HK vehicles for AI Traffic AND hijacked driving! */
export function buildHkVehicleBody(kind: Exclude<DrivableVehicleKind, 'rolls_royce'>, disposables: Array<{ dispose: () => void }>): THREE.Group {
  const g = new THREE.Group();
  const reg = <T extends { dispose: () => void }>(x: T): T => { disposables.push(x); return x; };
  const glass = reg(new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.12, metalness: 0.85 }));
  const tire = reg(new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.9 }));

  if (kind === 'hk_taxi') {
    // Classic Hong Kong Urban Red Taxi (red body + silver roof + illuminated TAXI sign!)
    const red = reg(new THREE.MeshPhysicalMaterial({ color: '#c81e1e', metalness: 0.45, roughness: 0.24, clearcoat: 0.8 }));
    const silver = reg(new THREE.MeshPhysicalMaterial({ color: '#d1d5db', metalness: 0.65, roughness: 0.22, clearcoat: 0.7 }));
    const lower = new THREE.Mesh(reg(new THREE.BoxGeometry(1.82, 0.6, 4.55)), red);
    lower.position.y = 0.05;
    lower.castShadow = true;
    const cab = new THREE.Mesh(reg(new THREE.BoxGeometry(1.62, 0.56, 2.3)), glass);
    cab.position.set(0, 0.6, 0.1);
    const roof = new THREE.Mesh(reg(new THREE.BoxGeometry(1.62, 0.12, 2.2)), silver);
    roof.position.set(0, 0.92, 0.1);
    const taxiSign = new THREE.Mesh(reg(new THREE.BoxGeometry(0.54, 0.18, 0.22)), reg(new THREE.MeshBasicMaterial({ color: '#fef08a' })));
    taxiSign.position.set(0, 1.07, -0.15);
    g.add(lower, cab, roof, taxiSign);
  } else if (kind === 'hk_bus') {
    // Classic Hong Kong Double-Decker Bus (champagne gold + KMB red livery!)
    const gold = reg(new THREE.MeshPhysicalMaterial({ color: '#d4af68', metalness: 0.35, roughness: 0.28, clearcoat: 0.65 }));
    const redStripe = reg(new THREE.MeshStandardMaterial({ color: '#b91c1c', roughness: 0.35 }));
    const body = new THREE.Mesh(reg(new THREE.BoxGeometry(2.5, 3.65, 10.5)), gold);
    body.position.y = 1.3;
    body.castShadow = true;
    const band = new THREE.Mesh(reg(new THREE.BoxGeometry(2.54, 0.55, 10.54)), redStripe);
    band.position.y = 0.6;
    const winLo = new THREE.Mesh(reg(new THREE.BoxGeometry(2.54, 0.85, 9.6)), glass);
    winLo.position.y = 1.35;
    const winHi = new THREE.Mesh(reg(new THREE.BoxGeometry(2.54, 0.92, 9.8)), glass);
    winHi.position.y = 2.55;
    const dest = new THREE.Mesh(reg(new THREE.BoxGeometry(1.6, 0.28, 0.1)), reg(new THREE.MeshBasicMaterial({ color: '#fbbf24' })));
    dest.position.set(0, 2.02, -5.28);
    g.add(body, band, winLo, winHi, dest);
  } else if (kind === 'hk_tram') {
    // Historic HK Tram "Ding-Ding" in Pantone HK Tram Green!
    const green = reg(new THREE.MeshPhysicalMaterial({ color: '#0f4d36', metalness: 0.35, roughness: 0.32, clearcoat: 0.6 }));
    const cream = reg(new THREE.MeshStandardMaterial({ color: '#f3efe0', roughness: 0.5 }));
    const body = new THREE.Mesh(reg(new THREE.BoxGeometry(2.04, 3.7, 8.7)), green);
    body.position.y = 1.35;
    body.castShadow = true;
    const mid = new THREE.Mesh(reg(new THREE.BoxGeometry(2.08, 0.48, 8.74)), cream);
    mid.position.y = 1.8;
    const win1 = new THREE.Mesh(reg(new THREE.BoxGeometry(2.09, 0.88, 7.6)), glass);
    win1.position.y = 1.1;
    const win2 = new THREE.Mesh(reg(new THREE.BoxGeometry(2.09, 0.9, 7.8)), glass);
    win2.position.y = 2.65;
    g.add(body, mid, win1, win2);
  } else {
    // Executive Alphard-style Luxury MPV
    const black = reg(new THREE.MeshPhysicalMaterial({ color: '#111827', metalness: 0.72, roughness: 0.18, clearcoat: 0.95 }));
    const body = new THREE.Mesh(reg(new THREE.BoxGeometry(1.9, 0.98, 4.9)), black);
    body.position.y = 0.22;
    body.castShadow = true;
    const cab = new THREE.Mesh(reg(new THREE.BoxGeometry(1.78, 0.76, 3.6)), glass);
    cab.position.set(0, 1.0, 0.22);
    const chrome = new THREE.Mesh(reg(new THREE.BoxGeometry(1.2, 0.52, 0.12)), reg(new THREE.MeshStandardMaterial({ color: '#e2e8f0', metalness: 0.95, roughness: 0.08 })));
    chrome.position.set(0, 0.25, -2.45);
    g.add(body, cab, chrome);
  }

  // Headlight & taillight strips
  const hl = new THREE.Mesh(reg(new THREE.BoxGeometry(1.4, 0.14, 0.08)), reg(new THREE.MeshBasicMaterial({ color: '#fffbe6' })));
  hl.position.set(0, 0.12, kind === 'hk_bus' ? -5.28 : kind === 'hk_tram' ? -4.38 : -2.35);
  const tl = new THREE.Mesh(reg(new THREE.BoxGeometry(1.4, 0.14, 0.08)), reg(new THREE.MeshBasicMaterial({ color: '#ef4444' })));
  tl.position.set(0, 0.14, kind === 'hk_bus' ? 5.28 : kind === 'hk_tram' ? 4.38 : 2.35);
  g.add(hl, tl);

  // Wheel silhouettes for AI traffic visual completeness
  const s = HK_VEHICLE_SPECS[kind];
  const wg = reg(new THREE.CylinderGeometry(s.wheelRadius, s.wheelRadius, 0.26, 12));
  wg.rotateZ(Math.PI / 2);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const w = new THREE.Mesh(wg, tire);
      w.position.set(sx * s.trackWidth * 0.5, -0.35 + (kind === 'hk_bus' || kind === 'hk_tram' ? -0.15 : 0), sz * s.wheelBase * 0.5);
      g.add(w);
    }
  }
  return g;
}

export function buildDrivableHkRig(kind: Exclude<DrivableVehicleKind, 'rolls_royce'>, wheelMountTarget: THREE.Object3D): VehicleRigParts {
  const disposables: Array<{ dispose: () => void }> = [];
  const bodyGroup = buildHkVehicleBody(kind, disposables);
  const tailLightMat = new THREE.MeshBasicMaterial({ color: '#dc2626' });
  const beam = new THREE.SpotLight('#fff7ed', 36, 52, Math.PI * 0.24, 0.55, 1.4);
  beam.position.set(0, 0.5, -HK_VEHICLE_SPECS[kind].chassisL * 0.5);
  const t = new THREE.Object3D();
  t.position.set(0, -1, -24);
  bodyGroup.add(beam, t);
  beam.target = t;
  return {
    bodyGroup,
    wheelGroups: [],
    wheelSpinGroups: [],
    tailLightMat,
    headBeams: [beam],
    isCustomGlb: false,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
      tailLightMat.dispose();
    },
  };
}
