import * as THREE from 'three';

function mkCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function mulberry(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export interface HkTexturePack {
  asphaltMap: THREE.CanvasTexture;
  asphaltRough: THREE.CanvasTexture;
  officeDiffuse: THREE.CanvasTexture;
  officeEmissive: THREE.CanvasTexture;
  ifcDiffuse: THREE.CanvasTexture;
  ifcEmissive: THREE.CanvasTexture;
  jardineDiffuse: THREE.CanvasTexture;
  jardineEmissive: THREE.CanvasTexture;
  bocDiffuse: THREE.CanvasTexture;
  bocEmissive: THREE.CanvasTexture;
  centerDiffuse: THREE.CanvasTexture;
  centerEmissive: THREE.CanvasTexture;
  yellowBox: THREE.CanvasTexture;
  makeStreetSign: (zh: string, en: string) => THREE.CanvasTexture;
  dispose: () => void;
}

export function createHkTextures(): HkTexturePack {
  const created: THREE.Texture[] = [];
  const reg = <T extends THREE.Texture>(t: T): T => {
    created.push(t);
    return t;
  };

  // 1. Realistic HK aggregate dark asphalt + subtle wear roughness map
  const [ac, actx] = mkCanvas(256, 256);
  const [arc, arctx] = mkCanvas(256, 256);
  const rndA = mulberry(1024);
  actx.fillStyle = '#2d323b';
  actx.fillRect(0, 0, 256, 256);
  arctx.fillStyle = '#d4d4d8';
  arctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6500; i++) {
    const x = Math.floor(rndA() * 256);
    const y = Math.floor(rndA() * 256);
    const v = 36 + Math.floor(rndA() * 28);
    actx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    actx.fillRect(x, y, 2, 2);
    const rv = 175 + Math.floor(rndA() * 70);
    arctx.fillStyle = `rgb(${rv},${rv},${rv})`;
    arctx.fillRect(x, y, 2, 2);
  }
  // Faint tire wear tracks
  arctx.fillStyle = 'rgba(110,110,115,0.28)';
  arctx.fillRect(42, 0, 24, 256);
  arctx.fillRect(190, 0, 24, 256);

  const asphaltMap = reg(new THREE.CanvasTexture(ac));
  asphaltMap.wrapS = asphaltMap.wrapT = THREE.RepeatWrapping;
  asphaltMap.repeat.set(8, 2);
  asphaltMap.colorSpace = THREE.SRGBColorSpace;
  const asphaltRough = reg(new THREE.CanvasTexture(arc));
  asphaltRough.wrapS = asphaltRough.wrapT = THREE.RepeatWrapping;
  asphaltRough.repeat.set(8, 2);

  // 2. Realistic Central curtain-wall office facade (mullions, blinds, warm/cool depth)
  const buildCurtainWall = (seed: number, base: string, mullion: string, cols: number, rows: number, litProb: number, tintCool = '#c8e4ff', tintWarm = '#ffe8be') => {
    const [dc, dctx] = mkCanvas(512, 512);
    const [ec, ectx] = mkCanvas(512, 512);
    const rnd = mulberry(seed);
    dctx.fillStyle = base;
    dctx.fillRect(0, 0, 512, 512);
    ectx.fillStyle = '#000000';
    ectx.fillRect(0, 0, 512, 512);
    const cw = 512 / cols;
    const rh = 512 / rows;
    for (let r = 0; r < rows; r++) {
      const floorLit = rnd();
      const floorColor = floorLit > 0.5 ? tintWarm : tintCool;
      for (let c = 0; c < cols; c++) {
        const x = c * cw + 2;
        const y = r * rh + 3;
        const w = cw - 4;
        const h = rh - 6;
        const g = dctx.createLinearGradient(0, y, 0, y + h);
        g.addColorStop(0, rnd() > 0.5 ? '#26384d' : '#1d2d40');
        g.addColorStop(1, '#152030');
        dctx.fillStyle = g;
        dctx.fillRect(x, y, w, h);

        // Office blind variation + realistic cluster lighting
        const p = rnd();
        if (p < litProb * (0.6 + floorLit * 0.8)) {
          const alpha = 0.32 + rnd() * 0.62;
          ectx.fillStyle = rnd() > 0.35 ? floorColor : '#fff7e6';
          ectx.globalAlpha = alpha;
          const blindH = rnd() > 0.7 ? h * 0.55 : h;
          ectx.fillRect(x + 1, y + (h - blindH), w - 2, blindH);
          ectx.globalAlpha = 1;
        }
      }
      // Slab band
      dctx.fillStyle = mullion;
      dctx.fillRect(0, r * rh, 512, 4);
    }
    // Vertical aluminum mullions
    dctx.fillStyle = mullion;
    for (let c = 0; c < cols; c++) {
      dctx.fillRect(c * cw, 0, 2, 512);
    }
    const diff = reg(new THREE.CanvasTexture(dc));
    diff.wrapS = diff.wrapT = THREE.RepeatWrapping;
    diff.colorSpace = THREE.SRGBColorSpace;
    const emis = reg(new THREE.CanvasTexture(ec));
    emis.wrapS = emis.wrapT = THREE.RepeatWrapping;
    emis.colorSpace = THREE.SRGBColorSpace;
    return [diff, emis] as const;
  };

  const [officeDiffuse, officeEmissive] = buildCurtainWall(2026, '#1a2736', '#2b394a', 12, 24, 0.52);
  const [ifcDiffuse, ifcEmissive] = buildCurtainWall(4120, '#1e3447', '#6c879e', 14, 30, 0.58, '#d4efff', '#f6f9ff');
  const [bocDiffuse, bocEmissive] = buildCurtainWall(3674, '#1a2d40', '#9fb3c8', 10, 22, 0.44, '#cfeaff', '#eef7ff');
  const [centerDiffuse, centerEmissive] = buildCurtainWall(3460, '#192638', '#3c4d66', 12, 28, 0.48, '#7dd3fc', '#c084fc');

  // 3. Jardine House iconic circular porthole facade!
  const [jc, jctx] = mkCanvas(512, 512);
  const [jec, jectx] = mkCanvas(512, 512);
  const rndJ = mulberry(1785);
  jctx.fillStyle = '#c8ced6';
  jctx.fillRect(0, 0, 512, 512);
  jectx.fillStyle = '#000000';
  jectx.fillRect(0, 0, 512, 512);
  for (let r = 0; r < 18; r++) {
    for (let c = 0; c < 14; c++) {
      const cx = (c + 0.5) * (512 / 14);
      const cy = (r + 0.5) * (512 / 18);
      const rad = 8.5;
      jctx.fillStyle = '#334155';
      jctx.beginPath();
      jctx.arc(cx, cy, rad + 1.5, 0, Math.PI * 2);
      jctx.fill();
      jctx.fillStyle = '#1b2838';
      jctx.beginPath();
      jctx.arc(cx, cy, rad, 0, Math.PI * 2);
      jctx.fill();
      if (rndJ() > 0.35) {
        jectx.fillStyle = rndJ() > 0.3 ? '#ffe8b8' : '#e0f2fe';
        jectx.globalAlpha = 0.45 + rndJ() * 0.5;
        jectx.beginPath();
        jectx.arc(cx, cy, rad - 1.2, 0, Math.PI * 2);
        jectx.fill();
        jectx.globalAlpha = 1;
      }
    }
  }
  const jardineDiffuse = reg(new THREE.CanvasTexture(jc));
  jardineDiffuse.wrapS = jardineDiffuse.wrapT = THREE.RepeatWrapping;
  jardineDiffuse.colorSpace = THREE.SRGBColorSpace;
  const jardineEmissive = reg(new THREE.CanvasTexture(jec));
  jardineEmissive.wrapS = jardineEmissive.wrapT = THREE.RepeatWrapping;
  jardineEmissive.colorSpace = THREE.SRGBColorSpace;

  // 4. Hong Kong Yellow Box Junction hatch texture
  const [yc, yctx] = mkCanvas(256, 256);
  yctx.clearRect(0, 0, 256, 256);
  yctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
  yctx.lineWidth = 10;
  yctx.strokeRect(8, 8, 240, 240);
  yctx.lineWidth = 6;
  for (let i = -256; i < 512; i += 44) {
    yctx.beginPath();
    yctx.moveTo(i, 0);
    yctx.lineTo(i + 256, 256);
    yctx.stroke();
    yctx.beginPath();
    yctx.moveTo(i + 256, 0);
    yctx.lineTo(i, 256);
    yctx.stroke();
  }
  const yellowBox = reg(new THREE.CanvasTexture(yc));
  yellowBox.colorSpace = THREE.SRGBColorSpace;

  // 5. Authentic HK Bilingual Street Sign generator (black-bordered white or classic forest green)
  const makeStreetSign = (zh: string, en: string): THREE.CanvasTexture => {
    const [sc, sctx] = mkCanvas(512, 160);
    sctx.fillStyle = '#0f3d2e'; // authentic HK heritage green street sign
    sctx.fillRect(0, 0, 512, 160);
    sctx.strokeStyle = '#ffffff';
    sctx.lineWidth = 10;
    sctx.strokeRect(10, 10, 492, 140);
    sctx.fillStyle = '#ffffff';
    sctx.textAlign = 'center';
    sctx.textBaseline = 'middle';
    sctx.font = 'bold 54px "PingFang HK", "Noto Sans HK", -apple-system, sans-serif';
    sctx.fillText(zh, 256, 62);
    sctx.font = 'bold 28px -apple-system, "Helvetica Neue", Arial, sans-serif';
    sctx.fillText(en, 256, 118);
    const t = reg(new THREE.CanvasTexture(sc));
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };

  return {
    asphaltMap,
    asphaltRough,
    officeDiffuse,
    officeEmissive,
    ifcDiffuse,
    ifcEmissive,
    jardineDiffuse,
    jardineEmissive,
    bocDiffuse,
    bocEmissive,
    centerDiffuse,
    centerEmissive,
    yellowBox,
    makeStreetSign,
    dispose: () => created.forEach((t) => t.dispose()),
  };
}
