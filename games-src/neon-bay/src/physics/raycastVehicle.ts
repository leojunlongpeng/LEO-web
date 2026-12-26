import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { DrivableVehicleKind } from '../store/gameStore';
import { HK_VEHICLE_SPECS, VehiclePhysicsSpec } from '../vehicles/rolls-royce/rollsRoyceSpec';

export interface VehicleInput {
  throttle: number; // -1..1
  steer: number;    // -1 (left) .. 1 (right)
  handbrake: boolean;
  nitro: boolean;
}

export interface WheelTelemetry {
  worldContact: THREE.Vector3;
  worldCenter: THREE.Vector3;
  compression: number;
  grounded: boolean;
  steerAngle: number;
  spinAngle: number;
  slipRatio: number;
  isFront: boolean;
}

export interface VehicleTelemetry {
  speedKmh: number;
  signedSpeedMs: number;
  gear: string;
  rpm: number;
  nitro: number;
  durability: number;
  isDrifting: boolean;
  isAirborne: boolean;
  steerAngle: number;
  wheels: WheelTelemetry[];
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  heading: number;
  impactStrength: number;
}

export class RaycastVehicleController {
  private rapier: typeof RAPIER;
  private world: RAPIER.World;
  public chassisBody!: RAPIER.RigidBody;
  public chassisCollider!: RAPIER.Collider;
  public kind: DrivableVehicleKind;
  public spec: VehiclePhysicsSpec;

  private wheelPrevLen = [0.42, 0.42, 0.42, 0.42];
  private wheelSpin = [0, 0, 0, 0];
  private wheelData: WheelTelemetry[] = [];
  private smoothedSteer = 0;
  private nitro = 100;
  private durability = 100;
  private prevVel = new THREE.Vector3();

  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _forward = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _up = new THREE.Vector3();
  private readonly _vel = new THREE.Vector3();
  private readonly _angVel = new THREE.Vector3();
  private readonly _deltaV = new THREE.Vector3();

  constructor(
    rapier: typeof RAPIER,
    world: RAPIER.World,
    kind: DrivableVehicleKind,
    spawn: { x: number; y: number; z: number; yaw: number }
  ) {
    this.rapier = rapier;
    this.world = world;
    this.kind = kind;
    this.spec = HK_VEHICLE_SPECS[kind];

    for (let i = 0; i < 4; i++) {
      this.wheelData.push({
        worldContact: new THREE.Vector3(),
        worldCenter: new THREE.Vector3(),
        compression: 0.3,
        grounded: true,
        steerAngle: 0,
        spinAngle: 0,
        slipRatio: 0,
        isFront: i < 2,
      });
    }
    this.createChassis(spawn.x, spawn.y, spawn.z, spawn.yaw);
  }

  private createChassis(x: number, y: number, z: number, yaw: number): void {
    const s = this.spec;
    const hy = yaw * 0.5;
    this.chassisBody = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.dynamic()
        .setTranslation(x, y, z)
        .setRotation({ x: 0, y: Math.sin(hy), z: 0, w: Math.cos(hy) })
        .setLinearDamping(0.09)
        .setAngularDamping(0.95)
        .setCcdEnabled(true)
    );
    this.chassisCollider = this.world.createCollider(
      this.rapier.ColliderDesc.cuboid(s.chassisW * 0.5, s.chassisH * 0.5, s.chassisL * 0.5)
        .setMass(s.mass)
        .setFriction(0.35)
        .setRestitution(0.06),
      this.chassisBody
    );
    // Low center of mass for stately Rolls-Royce stability without flipping!
    this.chassisBody.setAdditionalMassProperties(
      s.mass * 0.3,
      { x: 0, y: -0.38, z: 0 },
      { x: s.mass * 1.5, y: s.mass * 2.4, z: s.mass * 1.0 },
      { x: 0, y: 0, z: 0, w: 1 },
      true
    );
  }

  replaceAt(kind: DrivableVehicleKind, pos: { x: number; y: number; z: number; yaw: number }): void {
    this.world.removeRigidBody(this.chassisBody);
    this.kind = kind;
    this.spec = HK_VEHICLE_SPECS[kind];
    this.durability = 100;
    this.nitro = 100;
    this.prevVel.set(0, 0, 0);
    this.wheelPrevLen = [this.spec.suspensionRest, this.spec.suspensionRest, this.spec.suspensionRest, this.spec.suspensionRest];
    this.createChassis(pos.x, pos.y, pos.z, pos.yaw);
  }

  resetUpright(): void {
    const t = this.chassisBody.translation();
    const r = this.chassisBody.rotation();
    this._quat.set(r.x, r.y, r.z, r.w);
    const e = new THREE.Euler().setFromQuaternion(this._quat, 'YXZ');
    const hy = e.y * 0.5;
    this.chassisBody.setTranslation({ x: t.x, y: Math.max(1.2, t.y + 0.6), z: t.z }, true);
    this.chassisBody.setRotation({ x: 0, y: Math.sin(hy), z: 0, w: Math.cos(hy) }, true);
    this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.chassisBody.resetForces(true);
    this.chassisBody.resetTorques(true);
    this.prevVel.set(0, 0, 0);
  }

  private hardpoints(): THREE.Vector3[] {
    const hw = this.spec.trackWidth * 0.5;
    const hwb = this.spec.wheelBase * 0.5;
    const y = -this.spec.chassisH * 0.28;
    return [
      new THREE.Vector3(-hw, y, -hwb),
      new THREE.Vector3( hw, y, -hwb),
      new THREE.Vector3(-hw, y,  hwb),
      new THREE.Vector3( hw, y,  hwb),
    ];
  }

  step(dt: number, input: VehicleInput, rainFactor: number): VehicleTelemetry {
    // CRITICAL Rapier3D invariant: NEVER accumulate forces across frames!
    this.chassisBody.resetForces(true);
    this.chassisBody.resetTorques(true);

    const s = this.spec;
    const totalMass = this.chassisBody.mass();
    const t = this.chassisBody.translation();
    const r = this.chassisBody.rotation();
    const lv = this.chassisBody.linvel();
    const av = this.chassisBody.angvel();

    this._pos.set(t.x, t.y, t.z);
    this._quat.set(r.x, r.y, r.z, r.w);
    this._vel.set(lv.x, lv.y, lv.z);
    this._angVel.set(av.x, av.y, av.z);

    // Clamp extreme depenetration velocity spikes so collisions never launch cars to 900+ km/h!
    const hardMaxMs = (s.maxSpeedKmh / 3.6) * 1.32;
    const rawSpd = this._vel.length();
    if (rawSpd > hardMaxMs) {
      const k = hardMaxMs / rawSpd;
      this._vel.multiplyScalar(k);
      this.chassisBody.setLinvel({ x: this._vel.x, y: this._vel.y, z: this._vel.z }, true);
    }
    const rawAng = this._angVel.length();
    if (rawAng > 4.5) {
      const ak = 4.5 / rawAng;
      this._angVel.multiplyScalar(ak);
      this.chassisBody.setAngvel({ x: this._angVel.x, y: this._angVel.y, z: this._angVel.z }, true);
    }
    if (t.y < -3.0) {
      this.resetUpright();
    }

    this._deltaV.subVectors(this._vel, this.prevVel);
    const dv = this._deltaV.length();
    let impactStrength = 0;
    if (dv > 7.5 && this.prevVel.length() > 2.0) {
      impactStrength = Math.min(1, (dv - 7.5) / 22);
      this.durability = Math.max(10, this.durability - impactStrength * 8);
    }
    this.prevVel.copy(this._vel);

    this._forward.set(0, 0, -1).applyQuaternion(this._quat).normalize();
    this._right.set(1, 0, 0).applyQuaternion(this._quat).normalize();
    this._up.set(0, 1, 0).applyQuaternion(this._quat).normalize();

    const forwardSpeed = this._vel.dot(this._forward);
    const speedKmh = Math.abs(forwardSpeed) * 3.6;

    // Speed-sensitive steering (34 deg low speed -> 11 deg highway)
    const maxSteer = THREE.MathUtils.lerp(THREE.MathUtils.degToRad(34), THREE.MathUtils.degToRad(11), Math.min(1, speedKmh / 200));
    this.smoothedSteer = THREE.MathUtils.lerp(this.smoothedSteer, -input.steer * maxSteer, Math.min(1, dt * (input.steer === 0 ? 11 : 7.5)));

    const nitroActive = input.nitro && input.throttle > 0.1 && this.nitro > 2 && this.kind !== 'hk_tram';
    this.nitro = nitroActive ? Math.max(0, this.nitro - dt * 24) : Math.min(100, this.nitro + dt * 8);

    const wetScale = THREE.MathUtils.lerp(1.0, 0.68, rainFactor);
    const maxSpeedMs = (s.maxSpeedKmh / 3.6) * (nitroActive ? 1.2 : 1.0);
    const hps = this.hardpoints();
    const rayDir = this._up.clone().negate();
    const maxRay = s.suspensionRest + s.wheelRadius;
    const comps = [0, 0, 0, 0];
    let groundedCount = 0;
    let avgSlip = 0;

    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const wd = this.wheelData[i];
      wd.isFront = isFront;
      wd.steerAngle = isFront ? this.smoothedSteer : 0;

      const origin = hps[i].clone().applyQuaternion(this._quat).add(this._pos);
      const hit = this.world.castRay(
        new this.rapier.Ray({ x: origin.x, y: origin.y, z: origin.z }, { x: rayDir.x, y: rayDir.y, z: rayDir.z }),
        maxRay,
        true,
        undefined,
        undefined,
        this.chassisCollider,
        this.chassisBody
      );

      if (hit) {
        groundedCount++;
        const suspLen = THREE.MathUtils.clamp(hit.timeOfImpact - s.wheelRadius, 0.04, s.suspensionRest);
        const comp = 1 - suspLen / s.suspensionRest;
        const compVel = THREE.MathUtils.clamp((this.wheelPrevLen[i] - suspLen) / dt, -8, 8);
        this.wheelPrevLen[i] = suspLen;
        comps[i] = comp;

        const contact = origin.clone().addScaledVector(rayDir, hit.timeOfImpact);
        wd.grounded = true;
        wd.compression = comp;
        wd.worldContact.copy(contact);
        wd.worldCenter.copy(origin).addScaledVector(rayDir, suspLen);

        const springF = THREE.MathUtils.clamp(
          s.suspensionStiff * (s.suspensionRest - suspLen) + s.suspensionDamp * compVel,
          0,
          totalMass * 9.81 * 2.2
        );
        this.chassisBody.addForceAtPoint(
          { x: this._up.x * springF, y: this._up.y * springF, z: this._up.z * springF },
          { x: origin.x, y: origin.y, z: origin.z },
          true
        );

        const rel = contact.clone().sub(this._pos);
        const pv = this._vel.clone().add(new THREE.Vector3().crossVectors(this._angVel, rel));
        const wf = this._forward.clone();
        const wr = this._right.clone();
        if (isFront) {
          wf.applyAxisAngle(this._up, this.smoothedSteer);
          wr.applyAxisAngle(this._up, this.smoothedSteer);
        }
        const vLong = pv.dot(wf);
        const vLat = pv.dot(wr);

        let longF = 0;
        const braking = (input.throttle < -0.1 && forwardSpeed > 1.8) || (input.throttle > 0.1 && forwardSpeed < -1.8);
        if (input.handbrake && !isFront) {
          longF = -Math.sign(vLong) * Math.min(Math.abs(vLong) * 1400, s.brakeForce * 0.44);
        } else if (braking) {
          longF = -Math.sign(vLong) * s.brakeForce * (isFront ? 0.3 : 0.2);
        } else if (Math.abs(input.throttle) > 0.02) {
          const share = isFront ? 0.35 : 0.65;
          const sr = Math.min(1, Math.abs(forwardSpeed) / maxSpeedMs);
          const torque = Math.max(0.18, 1 - sr * sr * 0.85);
          longF = input.throttle * s.maxEngineForce * share * torque * (nitroActive ? 1.5 : 1.0) * wetScale;
        } else {
          longF = -vLong * (totalMass * 0.14);
        }

        const rearSlip = input.handbrake && !isFront;
        const latGrip = (rearSlip ? s.gripDrift : s.gripLat) * (isFront ? 1.08 : 0.96) * wetScale;
        const latAccel = THREE.MathUtils.clamp(-vLat * latGrip, -26, 26);
        const latF = latAccel * (totalMass * 0.25);

        const slip = Math.min(1, Math.abs(vLat) / (Math.max(4, Math.abs(vLong)) + 1.5));
        wd.slipRatio = rearSlip ? Math.max(slip, 0.72) : slip;
        avgSlip += wd.slipRatio;

        this.chassisBody.addForceAtPoint(
          { x: wf.x * longF + wr.x * latF, y: wf.y * longF + wr.y * latF, z: wf.z * longF + wr.z * latF },
          { x: contact.x, y: contact.y, z: contact.z },
          true
        );

        this.wheelSpin[i] += (vLong / s.wheelRadius) * dt;
        wd.spinAngle = this.wheelSpin[i];
      } else {
        this.wheelPrevLen[i] = s.suspensionRest;
        wd.grounded = false;
        wd.compression = 0;
        wd.worldCenter.copy(origin).addScaledVector(rayDir, s.suspensionRest);
        wd.worldContact.copy(wd.worldCenter).addScaledVector(rayDir, s.wheelRadius);
        wd.slipRatio = 0;
        this.wheelSpin[i] += (forwardSpeed / s.wheelRadius) * dt;
        wd.spinAngle = this.wheelSpin[i];
      }
    }

    // Anti-roll bar for stately heavy composure
    if (groundedCount >= 2) {
      const arb = totalMass * 7.2;
      const applyArb = (l: number, rIdx: number) => {
        const diff = comps[l] - comps[rIdx];
        if (Math.abs(diff) < 0.002) return;
        const f = diff * arb;
        const lp = hps[l].clone().applyQuaternion(this._quat).add(this._pos);
        const rp = hps[rIdx].clone().applyQuaternion(this._quat).add(this._pos);
        this.chassisBody.addForceAtPoint({ x: this._up.x * f, y: this._up.y * f, z: this._up.z * f }, { x: lp.x, y: lp.y, z: lp.z }, true);
        this.chassisBody.addForceAtPoint({ x: -this._up.x * f, y: -this._up.y * f, z: -this._up.z * f }, { x: rp.x, y: rp.y, z: rp.z }, true);
      };
      applyArb(0, 1);
      applyArb(2, 3);
    }

    // Gentle downforce at highway speeds
    if (groundedCount > 0 && speedKmh > 65) {
      this.chassisBody.addForce({ x: 0, y: -Math.min(totalMass * 5, forwardSpeed * forwardSpeed * 2.2), z: 0 }, true);
    }

    let gear = 'N';
    let rpm = 0.14;
    if (forwardSpeed < -0.7) {
      gear = 'R';
      rpm = Math.min(1, 0.25 + (Math.abs(forwardSpeed) / 14) * 0.72);
    } else if (speedKmh > 2) {
      const th = [0, 36, 72, 112, 154, 198, 290];
      let gi = 1;
      for (let g = 1; g <= 6; g++) if (speedKmh < th[g]) { gi = g; break; }
      gear = String(gi);
      rpm = THREE.MathUtils.clamp(0.28 + ((speedKmh - th[gi - 1]) / Math.max(10, th[gi] - th[gi - 1])) * 0.68, 0.2, 1.0);
    } else if (Math.abs(input.throttle) > 0.1) {
      rpm = 0.36;
    }

    const heading = Math.atan2(-this._forward.x, -this._forward.z);
    return {
      speedKmh: Math.round(speedKmh),
      signedSpeedMs: forwardSpeed,
      gear,
      rpm,
      nitro: Math.round(this.nitro),
      durability: Math.round(this.durability),
      isDrifting: groundedCount >= 2 && speedKmh > 22 && (input.handbrake || avgSlip / 4 > 0.32),
      isAirborne: groundedCount === 0,
      steerAngle: this.smoothedSteer,
      wheels: this.wheelData,
      position: this._pos,
      quaternion: this._quat,
      heading,
      impactStrength,
    };
  }

  dispose(): void {
    this.world.removeRigidBody(this.chassisBody);
  }
}
