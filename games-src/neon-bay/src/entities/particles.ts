import * as THREE from 'three';

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  growth: number;
  gravity: number;
}

export class ParticleSystem {
  public group = new THREE.Group();
  private particles: Particle[] = [];
  private skidMarks: THREE.Mesh[] = [];
  private skidCursor = 0;
  private readonly maxSkids = 220;

  private smokeGeo = new THREE.SphereGeometry(0.32, 6, 6);
  private sparkGeo = new THREE.BoxGeometry(0.14, 0.14, 0.4);
  private waterGeo = new THREE.SphereGeometry(0.24, 5, 5);
  private fireGeo = new THREE.SphereGeometry(0.85, 8, 8);
  private skidGeo = new THREE.PlaneGeometry(0.32, 0.85);

  private smokeMat = new THREE.MeshBasicMaterial({ color: '#e2e8f0', transparent: true, opacity: 0.45 });
  private sparkMat = new THREE.MeshBasicMaterial({ color: '#fde047' });
  private waterMat = new THREE.MeshBasicMaterial({ color: '#7dd3fc', transparent: true, opacity: 0.75 });
  private fireMat = new THREE.MeshBasicMaterial({ color: '#ff6b00', transparent: true, opacity: 0.9 });
  private skidMat = new THREE.MeshBasicMaterial({ color: '#0f172a', transparent: true, opacity: 0.48, depthWrite: false });

  // Rain streaks attached near player
  private rainLines!: THREE.LineSegments;
  private rainPositions!: Float32Array;
  private readonly rainCount = 420;

  constructor() {
    this.skidGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < this.maxSkids; i++) {
      const m = new THREE.Mesh(this.skidGeo, this.skidMat);
      m.visible = false;
      this.group.add(m);
      this.skidMarks.push(m);
    }

    // 3D neon rain curtain
    this.rainPositions = new Float32Array(this.rainCount * 6);
    for (let i = 0; i < this.rainCount; i++) {
      const x = (Math.random() - 0.5) * 90;
      const y = Math.random() * 42;
      const z = (Math.random() - 0.5) * 90;
      this.rainPositions[i * 6] = x;
      this.rainPositions[i * 6 + 1] = y;
      this.rainPositions[i * 6 + 2] = z;
      this.rainPositions[i * 6 + 3] = x + 0.15;
      this.rainPositions[i * 6 + 4] = y - 1.9;
      this.rainPositions[i * 6 + 5] = z;
    }
    const rGeo = new THREE.BufferGeometry();
    rGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    const rMat = new THREE.LineBasicMaterial({ color: '#93c5fd', transparent: true, opacity: 0.42 });
    this.rainLines = new THREE.LineSegments(rGeo, rMat);
    this.rainLines.visible = false;
    this.group.add(this.rainLines);
  }

  private spawn(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    maxLife: number,
    growth: number,
    gravity: number
  ): void {
    if (this.particles.length > 180) {
      const oldest = this.particles.shift()!;
      this.group.remove(oldest.mesh);
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(pos);
    this.group.add(mesh);
    this.particles.push({ mesh, vel, life: maxLife, maxLife, growth, gravity });
  }

  emitTireSmoke(pos: THREE.Vector3): void {
    this.spawn(
      this.smokeGeo,
      this.smokeMat,
      pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.25, 0.2, (Math.random() - 0.5) * 0.25)),
      new THREE.Vector3((Math.random() - 0.5) * 1.4, 1.3 + Math.random() * 1.0, (Math.random() - 0.5) * 1.4),
      0.55,
      3.2,
      -0.4
    );
  }

  emitSkidMark(pos: THREE.Vector3, heading: number): void {
    const m = this.skidMarks[this.skidCursor];
    this.skidCursor = (this.skidCursor + 1) % this.maxSkids;
    m.visible = true;
    m.position.set(pos.x, pos.y + 0.045, pos.z);
    m.rotation.set(0, heading, 0);
  }

  emitSparks(pos: THREE.Vector3, count = 8): void {
    for (let i = 0; i < count; i++) {
      this.spawn(
        this.sparkGeo,
        this.sparkMat,
        pos.clone(),
        new THREE.Vector3((Math.random() - 0.5) * 12, 3 + Math.random() * 7, (Math.random() - 0.5) * 12),
        0.38,
        -0.5,
        18
      );
    }
  }

  emitHydrantJet(pos: THREE.Vector3): void {
    this.spawn(
      this.waterGeo,
      this.waterMat,
      pos.clone(),
      new THREE.Vector3((Math.random() - 0.5) * 1.8, 11 + Math.random() * 3.5, (Math.random() - 0.5) * 1.8),
      0.95,
      1.6,
      14
    );
  }

  emitExplosion(pos: THREE.Vector3): void {
    for (let i = 0; i < 16; i++) {
      this.spawn(
        this.fireGeo,
        i % 2 === 0 ? this.fireMat : this.smokeMat,
        pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.6, 0.8, (Math.random() - 0.5) * 1.6)),
        new THREE.Vector3((Math.random() - 0.5) * 14, 5 + Math.random() * 11, (Math.random() - 0.5) * 14),
        0.75 + Math.random() * 0.4,
        2.8,
        3.5
      );
    }
    this.emitSparks(pos, 16);
  }

  update(dt: number, playerPos: THREE.Vector3, rainFactor: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.group.remove(p.mesh);
        this.particles.splice(i, 1);
        continue;
      }
      p.vel.y -= p.gravity * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      const t = 1 - p.life / p.maxLife;
      const sc = Math.max(0.15, 1 + t * p.growth);
      p.mesh.scale.setScalar(sc);
    }

    // Rain follows player seamlessly
    this.rainLines.visible = rainFactor > 0.08;
    if (this.rainLines.visible) {
      this.rainLines.position.set(playerPos.x, playerPos.y, playerPos.z);
      const attr = this.rainLines.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < this.rainCount; i++) {
        let y = this.rainPositions[i * 6 + 1] - 46 * dt;
        if (y < -2) y = 40;
        this.rainPositions[i * 6 + 1] = y;
        this.rainPositions[i * 6 + 4] = y - 1.9;
      }
      attr.needsUpdate = true;
    }
  }

  dispose(): void {
    this.smokeGeo.dispose();
    this.sparkGeo.dispose();
    this.waterGeo.dispose();
    this.fireGeo.dispose();
    this.skidGeo.dispose();
    this.smokeMat.dispose();
    this.sparkMat.dispose();
    this.waterMat.dispose();
    this.fireMat.dispose();
    this.skidMat.dispose();
    this.rainLines.geometry.dispose();
    (this.rainLines.material as THREE.Material).dispose();
  }
}
