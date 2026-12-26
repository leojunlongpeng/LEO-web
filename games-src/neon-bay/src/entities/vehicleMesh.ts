import * as THREE from 'three';
import { CAR_PRESETS, VehiclePresetId } from '../world/cityConfig';
import { VehicleTelemetry } from '../physics/raycastVehicle';

export class VehicleMeshRig {
  public root = new THREE.Group();
  private bodyGroup = new THREE.Group();
  private wheelGroups: THREE.Group[] = [];
  private wheelSpinGroups: THREE.Group[] = [];
  private paintMaterials: THREE.MeshStandardMaterial[] = [];
  private tailLightMat!: THREE.MeshBasicMaterial;
  private headlightMat!: THREE.MeshBasicMaterial;
  private headBeams: THREE.SpotLight[] = [];
  private policeRedMat?: THREE.MeshBasicMaterial;
  private policeBlueMat?: THREE.MeshBasicMaterial;
  private nitroFlames: THREE.Mesh[] = [];
  private currentPreset: VehiclePresetId;
  private currentColor: string;
  private disposables: Array<{ dispose: () => void }> = [];

  constructor(presetId: VehiclePresetId = 'supercar', color = '#ff2e93') {
    this.currentPreset = presetId;
    this.currentColor = color;
    this.root.add(this.bodyGroup);
    this.rebuild(presetId, color);
  }

  private clearBody(): void {
    while (this.bodyGroup.children.length > 0) {
      this.bodyGroup.remove(this.bodyGroup.children[0]);
    }
    this.wheelGroups.forEach((wg) => this.root.remove(wg));
    this.wheelGroups = [];
    this.wheelSpinGroups = [];
    this.paintMaterials = [];
    this.headBeams = [];
    this.nitroFlames = [];
    this.policeRedMat = undefined;
    this.policeBlueMat = undefined;
    this.disposables.forEach((d) => d.dispose());
    this.disposables = [];
  }

  rebuild(presetId: VehiclePresetId, color?: string): void {
    this.clearBody();
    this.currentPreset = presetId;
    const s = CAR_PRESETS[presetId];
    this.currentColor = color ?? s.defaultColor;

    const paintMat = new THREE.MeshStandardMaterial({
      color: this.currentColor,
      roughness: 0.22,
      metalness: 0.68,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: presetId === 'police' ? '#0f172a' : '#18181b',
      roughness: 0.55,
      metalness: 0.35,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: '#0f172a',
      roughness: 0.08,
      metalness: 0.9,
      transparent: true,
      opacity: 0.85,
    });
    this.headlightMat = new THREE.MeshBasicMaterial({ color: '#fffbe6' });
    this.tailLightMat = new THREE.MeshBasicMaterial({ color: '#7f1d1d' });
    const chromeMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.18, metalness: 0.95 });
    const tireMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.88, metalness: 0.08 });
    this.paintMaterials.push(paintMat);
    this.disposables.push(paintMat, trimMat, glassMat, this.headlightMat, this.tailLightMat, chromeMat, tireMat);

    // Lower chassis tub
    const lowerGeo = new THREE.BoxGeometry(s.chassisW, s.chassisH * 0.88, s.chassisL);
    const lower = new THREE.Mesh(lowerGeo, paintMat);
    lower.position.set(0, 0.04, 0);
    lower.castShadow = true;
    lower.receiveShadow = true;
    this.bodyGroup.add(lower);
    this.disposables.push(lowerGeo);

    // Police two-tone black nose & rear doors
    if (presetId === 'police') {
      const noseGeo = new THREE.BoxGeometry(s.chassisW + 0.02, s.chassisH * 0.89, s.chassisL * 0.32);
      const nose = new THREE.Mesh(noseGeo, trimMat);
      nose.position.set(0, 0.04, -s.chassisL * 0.34);
      const rear = new THREE.Mesh(noseGeo, trimMat);
      rear.position.set(0, 0.04, s.chassisL * 0.34);
      this.bodyGroup.add(nose, rear);
      this.disposables.push(noseGeo);
    }

    // Side skirts / splitter trim
    const skirtGeo = new THREE.BoxGeometry(s.chassisW + 0.06, 0.14, s.chassisL * 0.96);
    const skirt = new THREE.Mesh(skirtGeo, trimMat);
    skirt.position.set(0, -s.chassisH * 0.36, 0);
    this.bodyGroup.add(skirt);
    this.disposables.push(skirtGeo);

    // Cabin greenhouse tuned per car silhouette
    let cabW = s.chassisW * 0.86;
    let cabH = presetId === 'suv' ? 0.68 : presetId === 'supercar' ? 0.44 : 0.56;
    let cabL = presetId === 'suv' ? s.chassisL * 0.68 : presetId === 'supercar' ? s.chassisL * 0.46 : s.chassisL * 0.52;
    let cabZ = presetId === 'suv' ? 0.2 : 0.15;
    const cabGeo = new THREE.BoxGeometry(cabW, cabH, cabL);
    const cab = new THREE.Mesh(cabGeo, glassMat);
    cab.position.set(0, s.chassisH * 0.44 + cabH * 0.45, cabZ);
    cab.castShadow = true;
    this.bodyGroup.add(cab);
    this.disposables.push(cabGeo);

    // Roof cap panel
    const roofGeo = new THREE.BoxGeometry(cabW * 0.94, 0.1, cabL * 0.88);
    const roof = new THREE.Mesh(roofGeo, presetId === 'police' ? paintMat : paintMat);
    roof.position.set(0, s.chassisH * 0.44 + cabH * 0.9 + 0.03, cabZ);
    this.bodyGroup.add(roof);
    this.disposables.push(roofGeo);

    // Supercar rear GT wing / Muscle hood scoop / Police lightbar / Taxi roof sign
    if (presetId === 'supercar') {
      const wingGeo = new THREE.BoxGeometry(s.chassisW * 1.02, 0.08, 0.42);
      const wing = new THREE.Mesh(wingGeo, trimMat);
      wing.position.set(0, s.chassisH * 0.52 + 0.34, s.chassisL * 0.44);
      const strutGeo = new THREE.BoxGeometry(0.1, 0.36, 0.24);
      const stL = new THREE.Mesh(strutGeo, trimMat);
      stL.position.set(-0.62, s.chassisH * 0.48 + 0.16, s.chassisL * 0.44);
      const stR = stL.clone();
      stR.position.x = 0.62;
      this.bodyGroup.add(wing, stL, stR);
      this.disposables.push(wingGeo, strutGeo);
    } else if (presetId === 'muscle') {
      const scoopGeo = new THREE.BoxGeometry(0.76, 0.22, 1.1);
      const scoop = new THREE.Mesh(scoopGeo, trimMat);
      scoop.position.set(0, s.chassisH * 0.48 + 0.06, -s.chassisL * 0.26);
      this.bodyGroup.add(scoop);
      this.disposables.push(scoopGeo);
    } else if (presetId === 'police') {
      this.policeRedMat = new THREE.MeshBasicMaterial({ color: '#ff2442' });
      this.policeBlueMat = new THREE.MeshBasicMaterial({ color: '#1d4ed8' });
      const barGeo = new THREE.BoxGeometry(0.55, 0.18, 0.28);
      const redBar = new THREE.Mesh(barGeo, this.policeRedMat);
      redBar.position.set(-0.34, s.chassisH * 0.44 + cabH + 0.14, cabZ - 0.1);
      const blueBar = new THREE.Mesh(barGeo, this.policeBlueMat);
      blueBar.position.set(0.34, s.chassisH * 0.44 + cabH + 0.14, cabZ - 0.1);
      this.bodyGroup.add(redBar, blueBar);
      this.disposables.push(this.policeRedMat, this.policeBlueMat, barGeo);
    } else if (presetId === 'taxi') {
      const taxiSignMat = new THREE.MeshBasicMaterial({ color: '#fef08a' });
      const taxiGeo = new THREE.BoxGeometry(0.78, 0.22, 0.3);
      const tSign = new THREE.Mesh(taxiGeo, taxiSignMat);
      tSign.position.set(0, s.chassisH * 0.44 + cabH + 0.14, cabZ);
      this.bodyGroup.add(tSign);
      this.disposables.push(taxiSignMat, taxiGeo);
    }

    // Headlights & Taillights
    const lightGeo = new THREE.BoxGeometry(0.46, 0.14, 0.08);
    const hlL = new THREE.Mesh(lightGeo, this.headlightMat);
    hlL.position.set(-s.chassisW * 0.34, 0.08, -s.chassisL * 0.5 - 0.01);
    const hlR = hlL.clone();
    hlR.position.x = s.chassisW * 0.34;
    this.bodyGroup.add(hlL, hlR);

    const tlGeo = new THREE.BoxGeometry(presetId === 'supercar' ? s.chassisW * 0.82 : 0.52, 0.12, 0.08);
    if (presetId === 'supercar') {
      const tl = new THREE.Mesh(tlGeo, this.tailLightMat);
      tl.position.set(0, 0.14, s.chassisL * 0.5 + 0.01);
      this.bodyGroup.add(tl);
    } else {
      const tlL = new THREE.Mesh(tlGeo, this.tailLightMat);
      tlL.position.set(-s.chassisW * 0.32, 0.12, s.chassisL * 0.5 + 0.01);
      const tlR = tlL.clone();
      tlR.position.x = s.chassisW * 0.32;
      this.bodyGroup.add(tlL, tlR);
    }
    this.disposables.push(lightGeo, tlGeo);

    // Real SpotLight headlight beam for night cruising
    const beam = new THREE.SpotLight('#e0f2fe', 0, 52, Math.PI * 0.24, 0.55, 1.4);
    beam.position.set(0, 0.35, -s.chassisL * 0.48);
    const beamTarget = new THREE.Object3D();
    beamTarget.position.set(0, -1.2, -24);
    this.bodyGroup.add(beam, beamTarget);
    beam.target = beamTarget;
    this.headBeams.push(beam);

    // Exhaust nitro flame cones
    const flameGeo = new THREE.ConeGeometry(0.14, 1.35, 8);
    flameGeo.rotateX(Math.PI / 2);
    const flameMat = new THREE.MeshBasicMaterial({
      color: '#00e5ff',
      transparent: true,
      opacity: 0.9,
    });
    this.disposables.push(flameGeo, flameMat);
    for (const ex of [-0.46, 0.46]) {
      const f = new THREE.Mesh(flameGeo, flameMat);
      f.position.set(ex, -0.14, s.chassisL * 0.5 + 0.65);
      f.visible = false;
      this.bodyGroup.add(f);
      this.nitroFlames.push(f);
    }

    // 4 independent steering/spinning/bouncing wheels
    const tireGeo = new THREE.CylinderGeometry(s.wheelRadius, s.wheelRadius, 0.32, 16);
    tireGeo.rotateZ(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(s.wheelRadius * 0.62, s.wheelRadius * 0.62, 0.34, 10);
    rimGeo.rotateZ(Math.PI / 2);
    this.disposables.push(tireGeo, rimGeo);

    for (let i = 0; i < 4; i++) {
      const steerGroup = new THREE.Group();
      const spinGroup = new THREE.Group();
      const tire = new THREE.Mesh(tireGeo, tireMat);
      tire.castShadow = true;
      const rim = new THREE.Mesh(rimGeo, chromeMat);
      spinGroup.add(tire, rim);
      steerGroup.add(spinGroup);
      this.root.add(steerGroup);
      this.wheelGroups.push(steerGroup);
      this.wheelSpinGroups.push(spinGroup);
    }
  }

  setPaintColor(color: string): void {
    this.currentColor = color;
    for (const pm of this.paintMaterials) {
      pm.color.set(color);
    }
  }

  getPaintColor(): string {
    return this.currentColor;
  }

  getPresetId(): VehiclePresetId {
    return this.currentPreset;
  }

  update(
    tel: VehicleTelemetry,
    braking: boolean,
    nitroActive: boolean,
    nightFactor: number,
    timeSec: number
  ): void {
    this.bodyGroup.position.copy(tel.position);
    this.bodyGroup.quaternion.copy(tel.quaternion);

    // Sync each wheel in world space so suspension bounce is visually 100% real!
    for (let i = 0; i < 4; i++) {
      const w = tel.wheels[i];
      const wg = this.wheelGroups[i];
      const sg = this.wheelSpinGroups[i];
      if (!wg || !sg || !w) continue;
      wg.position.copy(w.worldCenter);
      wg.quaternion.copy(tel.quaternion);
      if (w.isFront) {
        wg.rotateY(w.steerAngle);
      }
      sg.rotation.x = -w.spinAngle;
    }

    // Brake taillights flare bright crimson
    this.tailLightMat.color.set(braking ? '#ff1e38' : nightFactor > 0.25 ? '#cc2033' : '#6b121d');

    // Headlight beams auto-switch on at dusk/night
    for (const beam of this.headBeams) {
      beam.intensity = nightFactor > 0.15 ? 45 * nightFactor : 0;
    }

    // Flashing red/blue NBPD police lightbar
    if (this.policeRedMat && this.policeBlueMat) {
      const flip = Math.floor(timeSec * 8.5) % 2 === 0;
      this.policeRedMat.color.set(flip ? '#ff1e3c' : '#3b0812');
      this.policeBlueMat.color.set(flip ? '#0d1b3d' : '#2563eb');
    }

    // Nitro exhaust flames pulse
    const flicker = 0.75 + Math.random() * 0.65;
    for (const f of this.nitroFlames) {
      f.visible = nitroActive;
      if (nitroActive) {
        f.scale.set(1, 1, flicker);
      }
    }
  }

  dispose(): void {
    this.clearBody();
  }
}
