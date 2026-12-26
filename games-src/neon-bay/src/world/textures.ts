import * as THREE from 'three';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

export interface ProceduralTexturePack {
  glassDiffuse: THREE.CanvasTexture;
  glassEmissive: THREE.CanvasTexture;
  decoDiffuse: THREE.CanvasTexture;
  decoEmissive: THREE.CanvasTexture;
  warehouseDiffuse: THREE.CanvasTexture;
  asphaltMap: THREE.CanvasTexture;
  asphaltBump: THREE.CanvasTexture;
  rampHazard: THREE.CanvasTexture;
  billboards: THREE.CanvasTexture[];
  dispose: () => void;
}

export function createProceduralTextures(): ProceduralTexturePack {
  // 1. Skyscraper glass facade + glowing night windows
  const [gc, gctx] = makeCanvas(256, 512);
  const [gec, gectx] = makeCanvas(256, 512);

  gctx.fillStyle = '#182436';
  gctx.fillRect(0, 0, 256, 512);
  gectx.fillStyle = '#000000';
  gectx.fillRect(0, 0, 256, 512);

  const cols = 8;
  const rows = 20;
  const cw = 256 / cols;
  const rh = 512 / rows;
  let s = 918273;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * cw + 4;
      const y = r * rh + 4;
      const w = cw - 8;
      const h = rh - 8;
      gctx.fillStyle = rnd() > 0.5 ? '#263a59' : '#1e304a';
      gctx.fillRect(x, y, w, h);

      const lit = rnd();
      if (lit > 0.42) {
        const pal = ['#ffe9b5', '#c8f4ff', '#ffd6e7', '#fff6dc', '#9ceeff'];
        const col = pal[Math.floor(rnd() * pal.length)];
        gectx.fillStyle = col;
        gectx.globalAlpha = 0.55 + rnd() * 0.45;
        gectx.fillRect(x + 1, y + 1, w - 2, h - 2);
        gectx.globalAlpha = 1;
      }
    }
    // Floor slab divider line
    gctx.fillStyle = '#101826';
    gctx.fillRect(0, r * rh, 256, 2);
  }

  const glassDiffuse = new THREE.CanvasTexture(gc);
  glassDiffuse.wrapS = THREE.RepeatWrapping;
  glassDiffuse.wrapT = THREE.RepeatWrapping;
  glassDiffuse.colorSpace = THREE.SRGBColorSpace;

  const glassEmissive = new THREE.CanvasTexture(gec);
  glassEmissive.wrapS = THREE.RepeatWrapping;
  glassEmissive.wrapT = THREE.RepeatWrapping;
  glassEmissive.colorSpace = THREE.SRGBColorSpace;

  // 2. Art-Deco Beach Hotel facade
  const [dc, dctx] = makeCanvas(256, 256);
  const [dec, dectx] = makeCanvas(256, 256);
  dctx.fillStyle = '#f8f0f4';
  dctx.fillRect(0, 0, 256, 256);
  dectx.fillStyle = '#000000';
  dectx.fillRect(0, 0, 256, 256);

  // Horizontal pastel deco bands
  for (let y = 0; y < 256; y += 32) {
    dctx.fillStyle = y % 64 === 0 ? '#ffd1e3' : '#d6f6f2';
    dctx.fillRect(0, y, 256, 6);
    for (let x = 12; x < 248; x += 32) {
      dctx.fillStyle = '#2d3b4e';
      dctx.fillRect(x, y + 10, 18, 16);
      if (rnd() > 0.35) {
        dectx.fillStyle = rnd() > 0.4 ? '#ffe0b5' : '#ff7ab8';
        dectx.fillRect(x + 1, y + 11, 16, 14);
      }
    }
  }
  const decoDiffuse = new THREE.CanvasTexture(dc);
  decoDiffuse.wrapS = THREE.RepeatWrapping;
  decoDiffuse.wrapT = THREE.RepeatWrapping;
  decoDiffuse.colorSpace = THREE.SRGBColorSpace;

  const decoEmissive = new THREE.CanvasTexture(dec);
  decoEmissive.wrapS = THREE.RepeatWrapping;
  decoEmissive.wrapT = THREE.RepeatWrapping;
  decoEmissive.colorSpace = THREE.SRGBColorSpace;

  // 3. Warehouse corrugated facade
  const [wc, wctx] = makeCanvas(256, 256);
  wctx.fillStyle = '#404856';
  wctx.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 12) {
    wctx.fillStyle = x % 24 === 0 ? '#4e5768' : '#353c48';
    wctx.fillRect(x, 0, 6, 256);
  }
  wctx.fillStyle = '#242933';
  wctx.fillRect(42, 148, 72, 108);
  wctx.fillRect(142, 148, 72, 108);
  const warehouseDiffuse = new THREE.CanvasTexture(wc);
  warehouseDiffuse.wrapS = THREE.RepeatWrapping;
  warehouseDiffuse.wrapT = THREE.RepeatWrapping;
  warehouseDiffuse.colorSpace = THREE.SRGBColorSpace;

  // 4. Asphalt texture with subtle grain + bump
  const [ac, actx] = makeCanvas(256, 256);
  const [abc, abctx] = makeCanvas(256, 256);
  actx.fillStyle = '#22262f';
  actx.fillRect(0, 0, 256, 256);
  abctx.fillStyle = '#808080';
  abctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4200; i++) {
    const px = Math.floor(rnd() * 256);
    const py = Math.floor(rnd() * 256);
    const v = 28 + Math.floor(rnd() * 22);
    actx.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
    actx.fillRect(px, py, 2, 2);
    const bv = 96 + Math.floor(rnd() * 64);
    abctx.fillStyle = `rgb(${bv},${bv},${bv})`;
    abctx.fillRect(px, py, 2, 2);
  }
  const asphaltMap = new THREE.CanvasTexture(ac);
  asphaltMap.wrapS = THREE.RepeatWrapping;
  asphaltMap.wrapT = THREE.RepeatWrapping;
  asphaltMap.repeat.set(3, 3);
  asphaltMap.colorSpace = THREE.SRGBColorSpace;

  const asphaltBump = new THREE.CanvasTexture(abc);
  asphaltBump.wrapS = THREE.RepeatWrapping;
  asphaltBump.wrapT = THREE.RepeatWrapping;
  asphaltBump.repeat.set(3, 3);

  // 5. Stunt ramp yellow hazard chevrons
  const [rc, rctx] = makeCanvas(256, 256);
  rctx.fillStyle = '#facc15';
  rctx.fillRect(0, 0, 256, 256);
  rctx.fillStyle = '#18181b';
  for (let y = -64; y < 320; y += 44) {
    rctx.beginPath();
    rctx.moveTo(0, y + 26);
    rctx.lineTo(128, y);
    rctx.lineTo(256, y + 26);
    rctx.lineTo(256, y + 42);
    rctx.lineTo(128, y + 16);
    rctx.lineTo(0, y + 42);
    rctx.closePath();
    rctx.fill();
  }
  // Edge stripes
  rctx.fillStyle = '#ff6b00';
  rctx.fillRect(0, 0, 14, 256);
  rctx.fillRect(242, 0, 14, 256);
  const rampHazard = new THREE.CanvasTexture(rc);
  rampHazard.colorSpace = THREE.SRGBColorSpace;

  // 6. Neon rooftop billboards
  const boardDefs: Array<{ title: string; sub: string; bg1: string; bg2: string; accent: string }> = [
    { title: 'NEON BAY', sub: 'SUNSET DRIVE · 24H', bg1: '#1a062e', bg2: '#3f0e40', accent: '#ff2e93' },
    { title: 'LEO.QUANT', sub: 'ALPHA ENGINE V2', bg1: '#07192b', bg2: '#0f2d4a', accent: '#00e5ff' },
    { title: 'OCEAN CLUB', sub: 'VICE BEACHFRONT', bg1: '#1c0f2b', bg2: '#0f2f3f', accent: '#ffb020' },
  ];
  const billboards = boardDefs.map((b) => {
    const [bc, bctx] = makeCanvas(512, 160);
    const g = bctx.createLinearGradient(0, 0, 512, 160);
    g.addColorStop(0, b.bg1);
    g.addColorStop(1, b.bg2);
    bctx.fillStyle = g;
    bctx.fillRect(0, 0, 512, 160);
    bctx.strokeStyle = b.accent;
    bctx.lineWidth = 8;
    bctx.strokeRect(10, 10, 492, 140);
    bctx.fillStyle = '#ffffff';
    bctx.font = 'bold 64px -apple-system, Helvetica Neue, Arial, sans-serif';
    bctx.textAlign = 'center';
    bctx.textBaseline = 'middle';
    bctx.fillText(b.title, 256, 68);
    bctx.fillStyle = b.accent;
    bctx.font = 'bold 26px -apple-system, Helvetica Neue, Arial, sans-serif';
    bctx.fillText(b.sub, 256, 120);
    const tex = new THREE.CanvasTexture(bc);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  });

  return {
    glassDiffuse,
    glassEmissive,
    decoDiffuse,
    decoEmissive,
    warehouseDiffuse,
    asphaltMap,
    asphaltBump,
    rampHazard,
    billboards,
    dispose: () => {
      glassDiffuse.dispose();
      glassEmissive.dispose();
      decoDiffuse.dispose();
      decoEmissive.dispose();
      warehouseDiffuse.dispose();
      asphaltMap.dispose();
      asphaltBump.dispose();
      rampHazard.dispose();
      billboards.forEach((t) => t.dispose());
    },
  };
}
