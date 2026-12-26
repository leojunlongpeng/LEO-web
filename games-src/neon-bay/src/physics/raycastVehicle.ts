import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CAR_PRESETS, PLAYER_SPAWN, VehiclePresetId } from '../world/cityConfig';

export interface VehicleInput {
  throttle: number; // -1..1
  steer: number;    // -1 (left) .. 1 (right)
  handbrake: boolean;
  nitro: boolean;
}

export interface WheelTelemetry {
  worldContact: THREE.Vector3;
  worldCenter: THREE.Vector3;
  compression: number; // 0..1
  suspensionLength: number;
  grounded: boolean;
  steerAngle: number;
  spinAngle: number;
  slipRatio: number;
  isFront: boolean;
}

export interface StuntLandingEvent {
  distance: number;
  airTime: number;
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
  heading: number; // radians, 0 = -Z (north)
  landingEvent: StuntLandingEvent | null;
  impactStrength: number; // 0..1
}

export type CarPresetSpec = (typeof CAR_PRESETS)[VehiclePresetId];

export class RaycastVehicleController {
  private rapier: typeof RAPIER;
  private world: RAPIER.World;
  public chassisBody!: RAPIER.RigidBody;
  public chassisCollider!: RAPIER.Collider;
  public spec: CarPresetSpec;
  public presetId: VehiclePresetId;

  private wheelPrevLen = [0.4, 0.4, 0.4, 0.4];
  private wheelSpin = [0, 0, 0, 0];
  private wheelData: WheelTelemetry[] = [];
  private smoothedSteer = 0;

  private nitro = 100;
  private durability = 100;
  private prevVel = new THREE.Vector3();
  private airStartPos: THREE.Vector3 | null = null;
  private airTime = 0;
  private maxAirHeight = 0;

  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _forward = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _up = new THREE.Vector3();
  private readonly _vel = new THREE.Vector3();
  private readonly _angVel = new THREE.Vector3();
  private readonly _deltaV = new THREE.Vector3();

  constructor(rapier: typeof RAPIER, world: RAPIER.World, presetId: VehiclePresetId = 'supercar') {
    this.rapier = rapier;
    this.world = world;
    this.presetId = presetId;
    this.spec = CAR_PRESETS[presetId];

    for (let i = 0; i < 4; i++) {
      this.wheelData.push({
        worldContact: new THREE.Vector3(),
        worldCenter: new THREE.Vector3(),
        compression: 0.4,
        suspensionLength: this.spec.suspensionRest,
        grounded: true,
        steerAngle: 0,
        spinAngle: 0,
        slipRatio: 0,
        isFront: i < 2,
      });
    }

    this.createChassis(PLAYER_SPAWN.x, PLAYER_SPAWN.y, PLAYER_SPAWN.z, PLAYER_SPAWN.yaw);
  }

  private createChassis(x: number, y: number, z: number, yaw: number): void {
    const s = this.spec;
    const halfYaw = yaw * 0.5;
    const bodyDesc = this.rapier.RigidBodyDesc.dynamic()
      .setTranslation(x, y, z)
      .setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) })
      .setLinearDamping(0.08)
      .setAngularDamping(0.85)
      .setCcdEnabled(true);
    this.chassisBody = this.world.createRigidBody(bodyDesc);

    const colDesc = this.rapier.ColliderDesc.cuboid(s.chassisW * 0.5, s.chassisH * 0.5, s.chassisL * 0.5)
      .setMass(s.mass)
      .setFriction(0.32)
      .setRestitution(0.08);
    this.chassisCollider = this.world.createCollider(colDesc, this.chassisBody);

    // Lower center of mass artificially for realistic heavy GTA V/VI stability without flipping!
    this.chassisBody.setAdditionalMassProperties(
      s.mass * 0.35,
      { x: 0, y: -0.34, z: 0 },
      { x: s.mass * 1.4, y: s.mass * 2.1, z: s.mass * 0.9 },
      { x: 0, y: 0, z: 0, w: 1 },
      true
    );
  }

  switchPreset(presetId: VehiclePresetId): void {
    const t = this.chassisBody.translation();
    const r = this.chassisBody.rotation();
    this._quat.set(r.x, r.y, r.z, r.w);
    const euler = new THREE.Euler().setFromQuaternion(this._quat, 'YXZ');
    this.world.removeRigidBody(this.chassisBody);
    this.presetId = presetId;
    this.spec = CAR_PRESETS[presetId];
    this.durability = 100;
    this.nitro = 100;
    this.createChassis(t.x, Math.max(1.2, t.y + 0.35), t.z, euler.y);
  }

  resetUpright(): void {
    const t = this.chassisBody.translation();
    const r = this.chassisBody.rotation();
    this._quat.set(r.x, r.y, r.z, r.w);
    const euler = new THREE.Euler().setFromQuaternion(this._quat, 'YXZ');
    const halfYaw = euler.y * 0.5;
    this.chassisBody.setTranslation({ x: t.x, y: Math.max(1.5, t.y + 0.9), z: t.z }, true);
    this.chassisBody.setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) }, true);
    this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.chassisBody.resetForces(true);
    this.chassisBody.resetTorques(true);
    this.prevVel.set(0, 0, 0);
  }

  repair(): void {
    this.durability = 100;
    this.nitro = 100;
  }

  private getWheelHardpoints(): THREE.Vector3[] {
    const hw = this.spec.trackWidth * 0.5;
    const hwb = this.spec.wheelBase * 0.5;
    const y = -this.spec.chassisH * 0.25;
    // FL, FR, RL, RR (forward = -Z)
    return [
      new THREE.Vector3(-hw, y, -hwb),
      new THREE.Vector3( hw, y, -hwb),
      new THREE.Vector3(-hw, y,  hwb),
      new THREE.Vector3( hw, y,  hwb),
    ];
  }

  step(dt: number, input: VehicleInput, rainFactor: number): VehicleTelemetry {
    // CRITICAL in Rapier3D: clear accumulated forces/torques from the previous step!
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

    // Impact detection via sudden velocity delta
    this._deltaV.subVectors(this._vel, this.prevVel);
    const deltaSpeed = this._deltaV.length();
    let impactStrength = 0;
    if (deltaSpeed > 7.5 && this.prevVel.length() > 2.0) {
      impactStrength = Math.min(1, (deltaSpeed - 7.5) / 22);
      this.durability = Math.max(8, this.durability - impactStrength * 9.5);
    }
    this.prevVel.copy(this._vel);

    // Local basis vectors (Three.js forward is -Z)
    this._forward.set(0, 0, -1).applyQuaternion(this._quat).normalize();
    this._right.set(1, 0, 0).applyQuaternion(this._quat).normalize();
    this._up.set(0, 1, 0).applyQuaternion(this._quat).normalize();

    const forwardSpeed = this._vel.dot(this._forward);
    const speedKmh = Math.abs(forwardSpeed) * 3.6;

    // Speed-sensitive steering damping (34 deg low speed -> 11 deg top speed!)
    const maxSteerRad = THREE.MathUtils.lerp(
      THREE.MathUtils.degToRad(34),
      THREE.MathUtils.degToRad(11),
      Math.min(1, speedKmh / 210)
    );
    const targetSteer = -input.steer * maxSteerRad;
    const steerLerp = Math.min(1, dt * (input.steer === 0 ? 11 : 7.5));
    this.smoothedSteer = THREE.MathUtils.lerp(this.smoothedSteer, targetSteer, steerLerp);

    // Nitro resource management
    const nitroActive = input.nitro && input.throttle > 0.1 && this.nitro > 2;
    if (nitroActive) {
      this.nitro = Math.max(0, this.nitro - dt * 26);
    } else {
      this.nitro = Math.min(100, this.nitro + dt * 7.5);
    }

    const wetScale = THREE.MathUtils.lerp(1.0, 0.68, rainFactor);
    const maxSpeedMs = (s.maxSpeedKmh / 3.6) * (nitroActive ? 1.24 : 1.0);

    const hardpoints = this.getWheelHardpoints();
    const rayDir = this._up.clone().negate();
    const maxRayDist = s.suspensionRest + s.wheelRadius;
    const compressions = [0, 0, 0, 0];
    let groundedCount = 0;
    let avgSlip = 0;

    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const wData = this.wheelData[i];
      wData.isFront = isFront;
      wData.steerAngle = isFront ? this.smoothedSteer : 0;

      const worldOrigin = hardpoints[i].clone().applyQuaternion(this._quat).add(this._pos);
      const ray = new this.rapier.Ray(
        { x: worldOrigin.x, y: worldOrigin.y, z: worldOrigin.z },
        { x: rayDir.x, y: rayDir.y, z: rayDir.z }
      );
      const hit = this.world.castRay(
        ray,
        maxRayDist,
        true,
        undefined,
        undefined,
        this.chassisCollider,
        this.chassisBody
      );

      if (hit) {
        groundedCount++;
        const hitDist = hit.timeOfImpact;
        const suspLen = THREE.MathUtils.clamp(hitDist - s.wheelRadius, 0.04, s.suspensionRest);
        const comp = 1 - suspLen / s.suspensionRest;
        const compVel = THREE.MathUtils.clamp((this.wheelPrevLen[i] - suspLen) / dt, -8, 8);
        this.wheelPrevLen[i] = suspLen;
        compressions[i] = comp;

        const contactPt = worldOrigin.clone().addScaledVector(rayDir, hitDist);
        wData.grounded = true;
        wData.compression = comp;
        wData.suspensionLength = suspLen;
        wData.worldContact.copy(contactPt);
        wData.worldCenter.copy(worldOrigin).addScaledVector(rayDir, suspLen);

        // 1. Suspension spring-damper force (non-negative so tires don't pull chassis downward)
        const maxSpringF = totalMass * 9.81 * 2.2;
        const springF = THREE.MathUtils.clamp(
          s.suspensionStiff * (s.suspensionRest - suspLen) + s.suspensionDamp * compVel,
          0,
          maxSpringF
        );
        this.chassisBody.addForceAtPoint(
          { x: this._up.x * springF, y: this._up.y * springF, z: this._up.z * springF },
          { x: worldOrigin.x, y: worldOrigin.y, z: worldOrigin.z },
          true
        );

        // Compute wheel-point velocity: v + w x r
        const rel = contactPt.clone().sub(this._pos);
        const pointVel = this._vel.clone().add(new THREE.Vector3().crossVectors(this._angVel, rel));

        // Wheel orientation vectors rotated by steer angle around chassis up
        const wForward = this._forward.clone();
        const wRight = this._right.clone();
        if (isFront) {
          wForward.applyAxisAngle(this._up, this.smoothedSteer);
          wRight.applyAxisAngle(this._up, this.smoothedSteer);
        }

        const vLong = pointVel.dot(wForward);
        const vLat = pointVel.dot(wRight);

        // 2. Longitudinal drive & braking forces (AWD biased 35% front / 65% rear for snappy control)
        let longForce = 0;
        const braking = (input.throttle < -0.1 && forwardSpeed > 1.8) || (input.throttle > 0.1 && forwardSpeed < -1.8);
        if (input.handbrake && !isFront) {
          longForce = -Math.sign(vLong) * Math.min(Math.abs(vLong) * 900, s.brakeForce * 0.42);
        } else if (braking) {
          longForce = -Math.sign(vLong) * s.brakeForce * (isFront ? 0.3 : 0.2);
        } else if (Math.abs(input.throttle) > 0.02) {
          const share = isFront ? 0.35 : 0.65;
          const speedRatio = Math.min(1, Math.abs(forwardSpeed) / maxSpeedMs);
          const torqueCurve = Math.max(0.18, 1 - speedRatio * speedRatio * 0.85);
          const boostMul = nitroActive ? 1.55 : 1.0;
          longForce = input.throttle * s.maxEngineForce * share * torqueCurve * boostMul * wetScale;
        } else {
          // Rolling resistance coast-down
          longForce = -vLong * 220;
        }

        // 3. Lateral tire grip with handbrake drift threshold!
        const isRearSlip = input.handbrake && !isFront;
        const latGripBase = isRearSlip ? s.gripDrift : s.gripLat;
        // Slight front turn-in bite + high-speed drift ease
        const gripMul = (isFront ? 1.08 : 0.96) * wetScale;
        const latAccel = THREE.MathUtils.clamp(-vLat * latGripBase * gripMul, -28, 28);
        const latForce = latAccel * (totalMass * 0.25);

        const slip = Math.min(1, Math.abs(vLat) / (Math.max(4, Math.abs(vLong)) + 1.5));
        wData.slipRatio = isRearSlip ? Math.max(slip, 0.72) : slip;
        avgSlip += wData.slipRatio;

        const totalX = wForward.x * longForce + wRight.x * latForce;
        const totalY = wForward.y * longForce + wRight.y * latForce;
        const totalZ = wForward.z * longForce + wRight.z * latForce;
        this.chassisBody.addForceAtPoint(
          { x: totalX, y: totalY, z: totalZ },
          { x: contactPt.x, y: contactPt.y, z: contactPt.z },
          true
        );

        // Update wheel visual spin from ground speed
        this.wheelSpin[i] += (vLong / s.wheelRadius) * dt;
        wData.spinAngle = this.wheelSpin[i];
      } else {
        this.wheelPrevLen[i] = s.suspensionRest;
        wData.grounded = false;
        wData.compression = 0;
        wData.suspensionLength = s.suspensionRest;
        wData.worldCenter.copy(worldOrigin).addScaledVector(rayDir, s.suspensionRest);
        wData.worldContact.copy(wData.worldCenter).addScaledVector(rayDir, s.wheelRadius);
        wData.slipRatio = 0;
        this.wheelSpin[i] += (forwardSpeed / s.wheelRadius) * dt;
        wData.spinAngle = this.wheelSpin[i];
      }
    }

    // 4. Anti-Roll Bar (prevents frustrating rollovers while keeping natural GTA body lean!)
    const arbStiff = 12500;
    const applyArb = (lIdx: number, rIdx: number) => {
      const diff = compressions[lIdx] - compressions[rIdx];
      if (Math.abs(diff) < 0.002) return;
      const force = diff * arbStiff;
      const lp = hardpoints[lIdx].clone().applyQuaternion(this._quat).add(this._pos);
      const rp = hardpoints[rIdx].clone().applyQuaternion(this._quat).add(this._pos);
      this.chassisBody.addForceAtPoint(
        { x: this._up.x * force, y: this._up.y * force, z: this._up.z * force },
        { x: lp.x, y: lp.y, z: lp.z },
        true
      );
      this.chassisBody.addForceAtPoint(
        { x: -this._up.x * force, y: -this._up.y * force, z: -this._up.z * force },
        { x: rp.x, y: rp.y, z: rp.z },
        true
      );
    };
    if (groundedCount >= 2) {
      applyArb(0, 1);
      applyArb(2, 3);
    }

    // 5. Gentle aerodynamic downforce & upright pitch/roll stabilizer at high speeds
    if (groundedCount === 0) {
      // Mid-air subtle yaw/pitch leveling so ramp jumps look heroic like GTA!
      this.chassisBody.addTorque({ x: -av.x * s.mass * 0.35, y: 0, z: -av.z * s.mass * 0.35 }, true);
    } else if (speedKmh > 60) {
      const downforce = Math.min(s.mass * 6.5, (forwardSpeed * forwardSpeed) * 2.4);
      this.chassisBody.addForce({ x: 0, y: -downforce, z: 0 }, true);
    }

    // Stunt jump airtime & distance tracking
    let landingEvent: StuntLandingEvent | null = null;
    if (groundedCount === 0) {
      if (!this.airStartPos) {
        this.airStartPos = this._pos.clone();
        this.airTime = 0;
        this.maxAirHeight = this._pos.y;
      }
      this.airTime += dt;
      this.maxAirHeight = Math.max(this.maxAirHeight, this._pos.y);
    } else if (this.airStartPos) {
      const dist = this._pos.distanceTo(this.airStartPos);
      const lift = this.maxAirHeight - this.airStartPos.y;
      if (this.airTime > 0.65 && dist > 12 && lift > 1.8) {
        landingEvent = { distance: Math.round(dist), airTime: Number(this.airTime.toFixed(1)) };
      }
      this.airStartPos = null;
      this.airTime = 0;
    }

    // Automatic transmission gear + RPM readout
    let gear = 'N';
    let rpm = 0.12;
    if (forwardSpeed < -0.8) {
      gear = 'R';
      rpm = Math.min(1, 0.25 + (Math.abs(forwardSpeed) / 14) * 0.72);
    } else if (speedKmh > 2) {
      const thresholds = [0, 38, 76, 118, 162, 210, 320];
      let gIdx = 1;
      for (let g = 1; g <= 6; g++) {
        if (speedKmh < thresholds[g]) { gIdx = g; break; }
      }
      gear = String(gIdx);
      const lo = thresholds[gIdx - 1];
      const hi = thresholds[gIdx];
      rpm = THREE.MathUtils.clamp(0.28 + ((speedKmh - lo) / Math.max(10, hi - lo)) * 0.7, 0.2, 1.0);
    } else if (Math.abs(input.throttle) > 0.1) {
      rpm = 0.38;
    }

    const heading = Math.atan2(-this._forward.x, -this._forward.z);
    const isDrifting = groundedCount >= 2 && speedKmh > 22 && (input.handbrake || avgSlip / 4 > 0.32);

    return {
      speedKmh: Math.round(speedKmh),
      signedSpeedMs: forwardSpeed,
      gear,
      rpm,
      nitro: Math.round(this.nitro),
      durability: Math.round(this.durability),
      isDrifting,
      isAirborne: groundedCount === 0,
      steerAngle: this.smoothedSteer,
      wheels: this.wheelData,
      position: this._pos,
      quaternion: this._quat,
      heading,
      landingEvent,
      impactStrength,
    };
  }

  dispose(): void {
    this.world.removeRigidBody(this.chassisBody);
  }
}
