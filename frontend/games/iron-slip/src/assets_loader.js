import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

function makeCanvas(size = 1024) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

function hash2D(x, y) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function configureTex(tex, maxAniso, isColor = false, repeat = 1) {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = Math.min(8, maxAniso || 4);
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createProceduralLeatherMaps(maxAniso) {
  const size = 512;
  const cDiff = makeCanvas(size);
  const ctxD = cDiff.getContext('2d');
  ctxD.fillStyle = '#5c1018';
  ctxD.fillRect(0, 0, size, size);

  const cNor = makeCanvas(size);
  const ctxN = cNor.getContext('2d');
  ctxN.fillStyle = 'rgb(128,128,255)';
  ctxN.fillRect(0, 0, size, size);

  const cRough = makeCanvas(size);
  const ctxR = cRough.getContext('2d');
  ctxR.fillStyle = 'rgb(98,98,98)';
  ctxR.fillRect(0, 0, size, size);

  for (let i = 0; i < 4200; i++) {
    const x = hash2D(i, 1.3) * size;
    const y = hash2D(i, 7.1) * size;
    const r = 1.6 + hash2D(i, 3.7) * 3.8;
    const shade = Math.floor(hash2D(i, 9.2) * 28);
    ctxD.fillStyle = `rgba(${110 + shade}, ${18 + Math.floor(shade * 0.25)}, ${24 + Math.floor(shade * 0.3)}, 0.45)`;
    ctxD.beginPath();
    ctxD.arc(x, y, r, 0, Math.PI * 2);
    ctxD.fill();

    ctxN.fillStyle = `rgba(${108 + (i % 40)}, ${108 + ((i * 7) % 40)}, 248, 0.55)`;
    ctxN.beginPath();
    ctxN.arc(x, y, r * 0.85, 0, Math.PI * 2);
    ctxN.fill();

    const rv = 70 + Math.floor(hash2D(i, 5.5) * 65);
    ctxR.fillStyle = `rgba(${rv},${rv},${rv},0.45)`;
    ctxR.beginPath();
    ctxR.arc(x, y, r, 0, Math.PI * 2);
    ctxR.fill();
  }

  return {
    map: configureTex(new THREE.CanvasTexture(cDiff), maxAniso, true, 2),
    normalMap: configureTex(new THREE.CanvasTexture(cNor), maxAniso, false, 2),
    roughnessMap: configureTex(new THREE.CanvasTexture(cRough), maxAniso, false, 2),
  };
}

function createProceduralCanvasMaps(maxAniso) {
  const size = 512;
  const cDiff = makeCanvas(size);
  const ctxD = cDiff.getContext('2d');
  ctxD.fillStyle = '#202630';
  ctxD.fillRect(0, 0, size, size);

  const cNor = makeCanvas(size);
  const ctxN = cNor.getContext('2d');
  ctxN.fillStyle = 'rgb(128,128,255)';
  ctxN.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 4) {
    const shade = (y / 4) % 2 === 0 ? 38 : 30;
    ctxD.fillStyle = `rgba(${shade}, ${shade + 6}, ${shade + 14}, 0.65)`;
    ctxD.fillRect(0, y, size, 2);
    ctxN.fillStyle = (y / 4) % 2 === 0 ? 'rgba(128,148,255,0.45)' : 'rgba(128,108,255,0.45)';
    ctxN.fillRect(0, y, size, 2);
  }
  for (let x = 0; x < size; x += 4) {
    const shade = (x / 4) % 2 === 0 ? 44 : 26;
    ctxD.fillStyle = `rgba(${shade}, ${shade + 5}, ${shade + 12}, 0.35)`;
    ctxD.fillRect(x, 0, 2, size);
    ctxN.fillStyle = (x / 4) % 2 === 0 ? 'rgba(148,128,255,0.35)' : 'rgba(108,128,255,0.35)';
    ctxN.fillRect(x, 0, 2, size);
  }

  // Subtle scuff marks
  for (let i = 0; i < 180; i++) {
    const x = hash2D(i, 11.1) * size;
    const y = hash2D(i, 23.7) * size;
    ctxD.fillStyle = 'rgba(14, 16, 22, 0.22)';
    ctxD.fillRect(x, y, 8 + hash2D(i, 4.1) * 28, 1.5);
  }

  return {
    map: configureTex(new THREE.CanvasTexture(cDiff), maxAniso, true, 4),
    normalMap: configureTex(new THREE.CanvasTexture(cNor), maxAniso, false, 4),
  };
}

function createSkinMicroNormal(maxAniso) {
  const size = 256;
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgb(128,128,255)';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 2400; i++) {
    const x = hash2D(i, 2.2) * size;
    const y = hash2D(i, 8.8) * size;
    const r = 0.8 + hash2D(i, 6.4) * 1.4;
    ctx.fillStyle = 'rgba(110,118,242,0.55)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return configureTex(new THREE.CanvasTexture(c), maxAniso, false, 5);
}

function createSweatNormal(maxAniso) {
  const size = 256;
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgb(128,128,255)';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 180; i++) {
    const x = hash2D(i, 15.3) * size;
    const y = hash2D(i, 31.7) * size;
    const r = 1.8 + hash2D(i, 12.9) * 3.8;
    const grad = ctx.createRadialGradient(x - r * 0.25, y - r * 0.25, 0.2, x, y, r);
    grad.addColorStop(0, 'rgba(155,155,255,0.9)');
    grad.addColorStop(0.7, 'rgba(110,110,235,0.6)');
    grad.addColorStop(1, 'rgba(128,128,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return configureTex(new THREE.CanvasTexture(c), maxAniso, false, 3);
}

async function tryLoadTexture(loader, url, maxAniso, isColor, repeat) {
  return new Promise((resolve) => {
    loader.load(
      url,
      (tex) => resolve(configureTex(tex, maxAniso, isColor, repeat)),
      undefined,
      () => resolve(null)
    );
  });
}

async function tryLoadHdri(renderer, url) {
  return new Promise((resolve) => {
    const rgbe = new RGBELoader();
    rgbe.load(
      url,
      (hdrTex) => {
        try {
          const pmrem = new THREE.PMREMGenerator(renderer);
          pmrem.compileEquirectangularShader();
          const envMap = pmrem.fromEquirectangular(hdrTex).texture;
          hdrTex.dispose();
          pmrem.dispose();
          resolve(envMap);
        } catch {
          resolve(null);
        }
      },
      undefined,
      () => resolve(null)
    );
  });
}

async function tryLoadGltf(url) {
  return new Promise((resolve) => {
    const loader = new GLTFLoader();
    loader.load(url, (gltf) => resolve(gltf), undefined, () => resolve(null));
  });
}

export async function loadGameAssets(renderer) {
  const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() || 4;
  const sourceReport = { env: 'procedural_room', leather: 'procedural', canvas: 'procedural', opponentGltf: 'procedural_rig' };

  const leatherMaps = createProceduralLeatherMaps(maxAniso);
  const canvasMaps = createProceduralCanvasMaps(maxAniso);
  const skinMicroNormal = createSkinMicroNormal(maxAniso);
  const sweatNormal = createSweatNormal(maxAniso);

  // Build guaranteed RoomEnvironment fallback
  let envMap = null;
  if (renderer) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
  }

  // Non-blocking optional external CC0 upgrades (never reject, 0 browser 404s via manifest.json)
  const texLoader = new THREE.TextureLoader();
  try {
    let manifest = {};
    try {
      const mRes = await fetch('./assets/manifest.json', { cache: 'no-store' });
      if (mRes.ok) manifest = await mRes.json();
    } catch {
      manifest = {};
    }

    const [hdrEnv, lDiff, lNor, lRough, cDiff, cNor, gltf] = await Promise.all([
      renderer && manifest.env ? tryLoadHdri(renderer, manifest.env) : Promise.resolve(null),
      manifest.leatherDiff ? tryLoadTexture(texLoader, manifest.leatherDiff, maxAniso, true, 2) : Promise.resolve(null),
      manifest.leatherNor ? tryLoadTexture(texLoader, manifest.leatherNor, maxAniso, false, 2) : Promise.resolve(null),
      manifest.leatherRough ? tryLoadTexture(texLoader, manifest.leatherRough, maxAniso, false, 2) : Promise.resolve(null),
      manifest.canvasDiff ? tryLoadTexture(texLoader, manifest.canvasDiff, maxAniso, true, 4) : Promise.resolve(null),
      manifest.canvasNor ? tryLoadTexture(texLoader, manifest.canvasNor, maxAniso, false, 4) : Promise.resolve(null),
      manifest.opponentGltf ? tryLoadGltf(manifest.opponentGltf) : Promise.resolve(null),
    ]);

    if (hdrEnv) {
      envMap = hdrEnv;
      sourceReport.env = 'polyhaven_hdr';
    }
    if (lDiff) {
      leatherMaps.map = lDiff;
      sourceReport.leather = 'polyhaven_pbr';
    }
    if (lNor) leatherMaps.normalMap = lNor;
    if (lRough) leatherMaps.roughnessMap = lRough;
    if (cDiff) {
      canvasMaps.map = cDiff;
      sourceReport.canvas = 'polyhaven_pbr';
    }
    if (cNor) canvasMaps.normalMap = cNor;
    if (gltf) sourceReport.opponentGltf = 'custom_glb';

    return {
      envMap,
      leatherMaps,
      canvasMaps,
      skinMicroNormal,
      sweatNormal,
      opponentGltf: gltf,
      sourceReport,
    };
  } catch {
    return {
      envMap,
      leatherMaps,
      canvasMaps,
      skinMicroNormal,
      sweatNormal,
      opponentGltf: null,
      sourceReport,
    };
  }
}
