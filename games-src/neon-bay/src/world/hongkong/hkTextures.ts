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
  stoneMap: THREE.CanvasTexture;
  stoneBump: THREE.CanvasTexture;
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
  lightPool: THREE.CanvasTexture;
  makeStreetSign: (zh: string, en: string) => THREE.CanvasTexture;
  makeBillboard: (title: string, sub: string, accent: string, bg: string) => THREE.CanvasTexture;
  dispose: () => void;
}

export function createHkTextures(): HkTexturePack {
  const created: THREE.Texture[] = [];
  const reg = <T extends THREE.Texture>(t: T): T => { created.push(t); return t; };

  // 1. Dark aggregate Hong Kong asphalt with subtle lane sheen variation
  const [ac, actx] = mkCanvas(512, 512);
  const [arc, arctx] = mkCanvas(512, 512);
  const rndA = mulberry(1024);
  actx.fillStyle = '#242933';
  actx.fillRect(0, 0, 512, 512);
  arctx.fillStyle = '#b4b8c2';
  arctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 14000; i++) {
    const x = Math.floor(rndA() * 512);
    const y = Math.floor(rndA() * 512);
    const v = 30 + Math.floor(rndA() * 24);
    actx.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
    actx.fillRect(x, y, 2, 2);
    const rv = 150 + Math.floor(rndA() * 80);
    arctx.fillStyle = `rgb(${rv},${rv},${rv})`;
    arctx.fillRect(x, y, 2, 2);
  }
  arctx.fillStyle = 'rgba(70,74,84,0.34)';
  arctx.fillRect(88, 0, 52, 512);
  arctx.fillRect(372, 0, 52, 512);
  const asphaltMap = reg(new THREE.CanvasTexture(ac));
  asphaltMap.wrapS = asphaltMap.wrapT = THREE.RepeatWrapping;
  asphaltMap.repeat.set(10, 2);
  asphaltMap.colorSpace = THREE.SRGBColorSpace;
  const asphaltRough = reg(new THREE.CanvasTexture(arc));
  asphaltRough.wrapS = asphaltRough.wrapT = THREE.RepeatWrapping;
  asphaltRough.repeat.set(10, 2);

  // 2. Waterfront Granite Flagstone Pavers + Bump Map (real architectural promenade!)
  const [sc, sctx] = mkCanvas(512, 512);
  const [sbc, sbctx] = mkCanvas(512, 512);
  const rndS = mulberry(4401);
  sctx.fillStyle = '#333c4c'; // mortar joints
  sctx.fillRect(0, 0, 512, 512);
  sbctx.fillStyle = '#383838';
  sbctx.fillRect(0, 0, 512, 512);
  const rows = 8;
  const cols = 4;
  const th = 512 / rows;
  const tw = 512 / cols;
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (tw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const x = c * tw + off + 3;
      const y = r * th + 3;
      const v = 98 + Math.floor(rndS() * 26);
      sctx.fillStyle = `rgb(${v - 4},${v},${v + 8})`;
      sctx.fillRect(x, y, tw - 6, th - 6);
      const bv = 195 + Math.floor(rndS() * 45);
      sbctx.fillStyle = `rgb(${bv},${bv},${bv})`;
      sbctx.fillRect(x, y, tw - 6, th - 6);
    }
  }
  const stoneMap = reg(new THREE.CanvasTexture(sc));
  stoneMap.wrapS = stoneMap.wrapT = THREE.RepeatWrapping;
  stoneMap.repeat.set(22, 3);
  stoneMap.colorSpace = THREE.SRGBColorSpace;
  const stoneBump = reg(new THREE.CanvasTexture(sbc));
  stoneBump.wrapS = stoneBump.wrapT = THREE.RepeatWrapping;
  stoneBump.repeat.set(22, 3);

  // 3. Refined Photorealistic Glass Curtain Wall (NO dense barcode checkerboard!)
  // 65-72% deep reflective midnight sapphire glass + 28-35% tasteful warm-gold/soft-cyan office bands
  const buildSkyscraperFacade = (
    seed: number,
    baseGlass: string,
    mullion: string,
    cols: number,
    rows: number,
    litRatio: number,
    palette: string[]
  ) => {
    const [dc, dctx] = mkCanvas(512, 512);
    const [ec, ectx] = mkCanvas(512, 512);
    const rnd = mulberry(seed);

    dctx.fillStyle = baseGlass;
    dctx.fillRect(0, 0, 512, 512);
    ectx.fillStyle = '#000000';
    ectx.fillRect(0, 0, 512, 512);

    const cw = 512 / cols;
    const rh = 512 / rows;

    for (let r = 0; r < rows; r++) {
      // Cluster occupancy per floor so lit rooms look like authentic corporate offices!
      const floorActive = rnd() < 0.72;
      const floorBias = floorActive ? litRatio * (0.65 + rnd() * 0.9) : litRatio * 0.15;
      const floorTone = palette[Math.floor(rnd() * palette.length)];

      // Subtle dark architectural sky-reflection vertical gradient per floor
      const fg = dctx.createLinearGradient(0, r * rh, 0, (r + 1) * rh);
      fg.addColorStop(0, '#0e2038');
      fg.addColorStop(0.5, baseGlass);
      fg.addColorStop(1, '#060d1c');
      dctx.fillStyle = fg;
      dctx.fillRect(0, r * rh, 512, rh);

      for (let c = 0; c < cols; c++) {
        if (rnd() < floorBias) {
          const x = c * cw + 2;
          const y = r * rh + 4;
          const w = cw - 4;
          const h = rh - 8;
          const alpha = 0.28 + rnd() * 0.52;
          const col = rnd() < 0.7 ? floorTone : palette[Math.floor(rnd() * palette.length)];
          const eg = ectx.createLinearGradient(0, y, 0, y + h);
          eg.addColorStop(0, '#000000');
          eg.addColorStop(0.35, col);
          eg.addColorStop(1, col);
          ectx.globalAlpha = alpha;
          ectx.fillStyle = eg;
          ectx.fillRect(x, y, w, h);
          ectx.globalAlpha = 1;
        }
      }

      // Crisp horizontal floor slab band
      dctx.fillStyle = mullion;
      dctx.fillRect(0, r * rh, 512, 3);
    }

    // Ultra-thin aluminum mullions
    dctx.fillStyle = mullion;
    for (let c = 0; c < cols; c++) {
      dctx.fillRect(c * cw, 0, 1.5, 512);
    }

    const diff = reg(new THREE.CanvasTexture(dc));
    diff.wrapS = diff.wrapT = THREE.RepeatWrapping;
    diff.colorSpace = THREE.SRGBColorSpace;
    const emis = reg(new THREE.CanvasTexture(ec));
    emis.wrapS = emis.wrapT = THREE.RepeatWrapping;
    emis.colorSpace = THREE.SRGBColorSpace;
    return [diff, emis] as const;
  };

  const warmPal = ['#ffdf9e', '#f5e6c8', '#b8dcff'];
  const ifcPal = ['#d4ecff', '#fff0cf', '#a6d4ff'];
  const bocPal = ['#bfe3ff', '#e8f4ff', '#ffdca8'];
  const centerPal = ['#60d5ff', '#f0a6ff', '#ffe29c'];

  const [officeDiffuse, officeEmissive] = buildSkyscraperFacade(2026, '#0a1930', '#182b47', 16, 26, 0.30, warmPal);
  const [ifcDiffuse, ifcEmissive] = buildSkyscraperFacade(4120, '#102742', '#3c5d7e', 18, 32, 0.34, ifcPal);
  const [bocDiffuse, bocEmissive] = buildSkyscraperFacade(3674, '#0d223b', '#335070', 12, 24, 0.26, bocPal);
  const [centerDiffuse, centerEmissive] = buildSkyscraperFacade(3460, '#0a1c36', '#213a5e', 14, 28, 0.32, centerPal);

  // 4. Refined Jardine House metallic porthole facade (low contrast, warm subtle glow!)
  const [jc, jctx] = mkCanvas(512, 512);
  const [jec, jectx] = mkCanvas(512, 512);
  const rndJ = mulberry(1785);
  jctx.fillStyle = '#5c6b7f';
  jctx.fillRect(0, 0, 512, 512);
  jectx.fillStyle = '#000000';
  jectx.fillRect(0, 0, 512, 512);
  for (let r = 0; r < 18; r++) {
    for (let c = 0; c < 14; c++) {
      const cx = (c + 0.5) * (512 / 14);
      const cy = (r + 0.5) * (512 / 18);
      const rad = 7.2;
      jctx.fillStyle = '#202d42';
      jctx.beginPath();
      jctx.arc(cx, cy, rad + 1.0, 0, Math.PI * 2);
      jctx.fill();
      jctx.fillStyle = '#0f1c30';
      jctx.beginPath();
      jctx.arc(cx, cy, rad, 0, Math.PI * 2);
      jctx.fill();
      if (rndJ() < 0.36) {
        jectx.fillStyle = rndJ() > 0.35 ? '#ffdea0' : '#cbe6ff';
        jectx.globalAlpha = 0.35 + rndJ() * 0.45;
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

  // 5. Yellow Box Junction
  const [yc, yctx] = mkCanvas(256, 256);
  yctx.clearRect(0, 0, 256, 256);
  yctx.strokeStyle = 'rgba(245, 198, 42, 0.72)';
  yctx.lineWidth = 9;
  yctx.strokeRect(8, 8, 240, 240);
  yctx.lineWidth = 5;
  for (let i = -256; i < 512; i += 44) {
    yctx.beginPath(); yctx.moveTo(i, 0); yctx.lineTo(i + 256, 256); yctx.stroke();
    yctx.beginPath(); yctx.moveTo(i + 256, 0); yctx.lineTo(i, 256); yctx.stroke();
  }
  const yellowBox = reg(new THREE.CanvasTexture(yc));
  yellowBox.colorSpace = THREE.SRGBColorSpace;

  // 6. Soft warm radial streetlamp ground glow decal
  const [lc, lctx] = mkCanvas(128, 128);
  const lg = lctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  lg.addColorStop(0, 'rgba(255, 224, 158, 0.58)');
  lg.addColorStop(0.45, 'rgba(255, 198, 118, 0.22)');
  lg.addColorStop(1, 'rgba(255, 198, 118, 0)');
  lctx.fillStyle = lg;
  lctx.fillRect(0, 0, 128, 128);
  const lightPool = reg(new THREE.CanvasTexture(lc));
  lightPool.colorSpace = THREE.SRGBColorSpace;

  // 7. Authentic HK Bilingual Street Sign
  const makeStreetSign = (zh: string, en: string): THREE.CanvasTexture => {
    const [tc, tctx] = mkCanvas(512, 160);
    tctx.fillStyle = '#0f3d2e';
    tctx.fillRect(0, 0, 512, 160);
    tctx.strokeStyle = '#ffffff';
    tctx.lineWidth = 10;
    tctx.strokeRect(10, 10, 492, 140);
    tctx.fillStyle = '#ffffff';
    tctx.textAlign = 'center';
    tctx.textBaseline = 'middle';
    tctx.font = 'bold 54px "PingFang HK", "Noto Sans HK", -apple-system, sans-serif';
    tctx.fillText(zh, 256, 62);
    tctx.font = 'bold 28px -apple-system, Arial, sans-serif';
    tctx.fillText(en, 256, 118);
    const t = reg(new THREE.CanvasTexture(tc));
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };

  // 8. Tasteful Glowing Rooftop LED Brand Signs across Kowloon & Central
  const makeBillboard = (title: string, sub: string, accent: string, bg: string): THREE.CanvasTexture => {
    const [bc, bctx] = mkCanvas(512, 128);
    bctx.fillStyle = bg;
    bctx.fillRect(0, 0, 512, 128);
    bctx.strokeStyle = accent;
    bctx.lineWidth = 5;
    bctx.strokeRect(6, 6, 500, 116);
    bctx.fillStyle = accent;
    bctx.textAlign = 'center';
    bctx.textBaseline = 'middle';
    bctx.font = 'bold 62px -apple-system, "Helvetica Neue", Arial, sans-serif';
    bctx.fillText(title, 256, 52);
    bctx.fillStyle = '#ffffff';
    bctx.font = 'bold 20px -apple-system, Arial, sans-serif';
    bctx.fillText(sub, 256, 98);
    const t = reg(new THREE.CanvasTexture(bc));
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };

  return {
    asphaltMap,
    asphaltRough,
    stoneMap,
    stoneBump,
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
    lightPool,
    makeStreetSign,
    makeBillboard,
    dispose: () => created.forEach((t) => t.dispose()),
  };
}
