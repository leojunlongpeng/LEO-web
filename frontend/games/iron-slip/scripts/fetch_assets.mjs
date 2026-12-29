import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '../assets');
const USER_AGENT = 'IronSlip3D/1.0 (local-dev; photoreal-boxing)';
const MAX_TOTAL_BYTES = 15 * 1024 * 1024;

function checkMagic(buf, ext) {
  if (buf.length < 8) return false;
  if (ext === '.hdr') {
    const head = buf.subarray(0, 11).toString('ascii');
    return head.startsWith('#?RADIANCE') || head.startsWith('#?RGBE');
  }
  if (ext === '.png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  return true;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function downloadFile(url, destPath, totalRef) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const arr = new Uint8Array(await res.arrayBuffer());
  const buf = Buffer.from(arr);
  if (totalRef.bytes + buf.length > MAX_TOTAL_BYTES) {
    throw new Error(`Exceeded 15MB budget trying to save ${path.basename(destPath)}`);
  }
  const ext = path.extname(destPath).toLowerCase();
  if (!checkMagic(buf, ext)) {
    throw new Error(`Invalid magic bytes for ${destPath}`);
  }
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, buf);
  totalRef.bytes += buf.length;
  console.log(`[ok] ${path.relative(ASSETS_DIR, destPath)} (${(buf.length / 1024).toFixed(1)} KB)`);
}

async function main() {
  const totalRef = { bytes: 0 };
  console.log('Fetching CC0 assets from Poly Haven API...');

  // 1. Dark indoor HDRI (1K)
  try {
    const hdriMeta = await fetchJson('https://api.polyhaven.com/files/studio_small_09');
    const hdrUrl = hdriMeta?.hdri?.['1k']?.hdr?.url;
    if (hdrUrl) {
      await downloadFile(hdrUrl, path.join(ASSETS_DIR, 'env/arena_1k.hdr'), totalRef);
    }
  } catch (err) {
    console.warn(`[skip] HDRI: ${err.message}`);
  }

  // 2. Leather 1K PBR
  try {
    const leatherMeta = await fetchJson('https://api.polyhaven.com/files/leather_red_02');
    const diff = leatherMeta?.Diffuse?.['1k']?.jpg?.url || leatherMeta?.Diffuse?.['1k']?.png?.url;
    const nor = leatherMeta?.nor_gl?.['1k']?.jpg?.url || leatherMeta?.nor_gl?.['1k']?.png?.url;
    const rough = leatherMeta?.Rough?.['1k']?.jpg?.url || leatherMeta?.Rough?.['1k']?.png?.url;
    if (diff) await downloadFile(diff, path.join(ASSETS_DIR, 'textures/leather_diff.jpg'), totalRef);
    if (nor) await downloadFile(nor, path.join(ASSETS_DIR, 'textures/leather_nor.jpg'), totalRef);
    if (rough) await downloadFile(rough, path.join(ASSETS_DIR, 'textures/leather_rough.jpg'), totalRef);
  } catch (err) {
    console.warn(`[skip] Leather PBR: ${err.message}`);
  }

  // 3. Canvas fabric 1K PBR
  try {
    const canvasMeta = await fetchJson('https://api.polyhaven.com/files/dirty_carpet');
    const diff = canvasMeta?.Diffuse?.['1k']?.jpg?.url;
    const nor = canvasMeta?.nor_gl?.['1k']?.jpg?.url;
    if (diff) await downloadFile(diff, path.join(ASSETS_DIR, 'textures/canvas_diff.jpg'), totalRef);
    if (nor) await downloadFile(nor, path.join(ASSETS_DIR, 'textures/canvas_nor.jpg'), totalRef);
  } catch (err) {
    console.warn(`[skip] Canvas PBR: ${err.message}`);
  }

  console.log(`Done. Total downloaded: ${(totalRef.bytes / (1024 * 1024)).toFixed(2)} MB`);
  console.log('Note: Missing assets seamlessly fall back to 1024x1024 procedural PBR in src/assets_loader.js.');
}

main().catch((err) => {
  console.warn('[fetch_assets] Non-fatal error:', err.message);
  process.exitCode = 0;
});
