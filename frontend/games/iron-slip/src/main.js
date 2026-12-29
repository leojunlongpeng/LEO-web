import * as THREE from 'three';
import { loadGameAssets } from './assets_loader.js';
import { createCombatEngine } from './combat_math.js';
import { createAiController } from './ai_controller.js';
import { createArena } from './arena.js';
import { createOpponentRig } from './boxer_rig.js';
import { createPlayerGloves } from './player_gloves.js';
import { createPostPipeline } from './postprocess.js';
import { createVfx } from './vfx.js';
import { createAudioEngine } from './audio.js';
import { createUiController } from './ui.js';
import { CombatEventType, GameState } from './contracts.js';

const CAMERA_BASE_POS = new THREE.Vector3(0, 1.62, 0.35);
const CAMERA_BASE_FOV = 52;

async function bootstrap() {
  const canvas = document.getElementById('game-canvas');
  const w = window.innerWidth || 1280;
  const h = window.innerHeight || 720;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();

  // Patch B: fov = 52, near = 0.04, far = 120
  const camera = new THREE.PerspectiveCamera(CAMERA_BASE_FOV, w / h, 0.04, 120);
  camera.position.copy(CAMERA_BASE_POS);
  camera.lookAt(0, 1.56, -1.25);
  scene.add(camera);

  const combat = createCombatEngine();
  const ai = createAiController();
  const audio = createAudioEngine();

  const ui = createUiController({
    onStart: () => {
      audio.unlock();
      ai.resetForRound(1);
      rig.resetForRound();
      combat.startFight();
    },
    onRestart: () => {
      audio.unlock();
      ai.resetForRound(1);
      rig.resetForRound();
      combat.startFight();
    },
    onQualityChange: (level) => {
      post.setQuality(level);
    },
    onMuteToggle: (muted) => {
      audio.setMuted(muted);
    },
  });
  ui.bindActions();
  ui.setLoadingStatus('加载 HDR 环境与写实 PBR 材质...');

  const loadedAssets = await loadGameAssets(renderer);

  const arena = createArena(scene, loadedAssets);
  const rig = createOpponentRig(scene, loadedAssets);
  const gloves = createPlayerGloves(camera, loadedAssets);
  const vfx = createVfx(scene);
  const post = createPostPipeline(renderer, scene, camera);

  // Patch E: register all transparent objects excluded from GTAO pass
  post.setGtaoExcludedObjects([
    ...arena.getGtaoExcludedObjects(),
    ...vfx.getGtaoExcludedObjects(),
  ]);

  // Precompile shaders before entering the ring
  try {
    renderer.compile(scene, camera);
  } catch {
    // non-fatal
  }

  ui.setLoadingStatus('READY — CLICK ENTER THE RING');

  // Input state (pure mouse + Space guard fallback)
  const inputState = {
    mouseX: 0,
    mouseY: 0,
    leftDown: false,
    rightDown: false,
    guardKey: false,
  };

  // Prevent browser context menu / text selection / drag interfering with punches
  const preventDefault = (e) => e.preventDefault();
  window.addEventListener('contextmenu', preventDefault);
  window.addEventListener('selectstart', preventDefault);
  window.addEventListener('dragstart', preventDefault);

  window.addEventListener('pointermove', (e) => {
    const rw = window.innerWidth || 1;
    const rh = window.innerHeight || 1;
    inputState.mouseX = THREE.MathUtils.clamp((e.clientX / rw) * 2 - 1, -1, 1);
    inputState.mouseY = THREE.MathUtils.clamp(-((e.clientY / rh) * 2 - 1), -1, 1);
  });

  window.addEventListener('pointerleave', () => {
    inputState.mouseX = 0;
    inputState.mouseY = 0;
  });

  window.addEventListener('blur', () => {
    inputState.mouseX = 0;
    inputState.mouseY = 0;
    inputState.leftDown = false;
    inputState.rightDown = false;
    inputState.guardKey = false;
  });

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 0) inputState.leftDown = true;
    else if (e.button === 2) inputState.rightDown = true;
  });

  window.addEventListener('pointerup', (e) => {
    if (e.button === 0) inputState.leftDown = false;
    else if (e.button === 2) inputState.rightDown = false;
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') {
      inputState.guardKey = true;
      e.preventDefault();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      inputState.guardKey = false;
    }
  });

  window.addEventListener('resize', () => {
    const nw = window.innerWidth || 1280;
    const nh = window.innerHeight || 720;
    camera.aspect = nw / nh;
    camera.updateProjectionMatrix();
    renderer.setSize(nw, nh);
    post.setSize(nw, nh);
  });

  let camShake = 0;
  let fovKick = 0;
  let lastTime = performance.now();
  let lastRound = 1;

  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    const prevSnap = combat.getSnapshot();
    const aiCmd = prevSnap.gameState === GameState.FIGHTING ? ai.decide(dt, prevSnap) : null;
    const snap = combat.step(dt, inputState, aiCmd);

    if (snap.round !== lastRound) {
      lastRound = snap.round;
      ai.resetForRound(snap.round);
    }

    if (snap.events?.length) {
      for (const ev of snap.events) {
        if (ev.type === CombatEventType.HIT_COUNTER) {
          camShake = Math.max(camShake, 1.0);
          fovKick = Math.max(fovKick, 6.5);
          arena.onImpactShake(1.0);
        } else if (ev.type === CombatEventType.HIT_CLEAN) {
          camShake = Math.max(camShake, ev.who === 'player' ? 0.9 : 0.45);
          fovKick = Math.max(fovKick, ev.who === 'player' ? 5.0 : 2.8);
          arena.onImpactShake(0.5);
        } else if (ev.type === CombatEventType.SLIP) {
          fovKick = Math.max(fovKick, 4.0);
        } else if (ev.type === CombatEventType.KNOCKOUT) {
          camShake = 1.2;
          fovKick = 8.0;
          arena.onImpactShake(1.4);
        }
      }
    }

    camShake = Math.max(0, camShake - dt * 5.2);
    fovKick = Math.max(0, fovKick - dt * 18.0);

    // Apply head slip spring + impact shake to camera
    const ho = snap.player.headOffset;
    const sx = (Math.random() - 0.5) * 0.045 * camShake;
    const sy = (Math.random() - 0.5) * 0.045 * camShake;
    camera.position.set(
      CAMERA_BASE_POS.x + ho.x + sx,
      CAMERA_BASE_POS.y + ho.y + sy,
      CAMERA_BASE_POS.z
    );
    camera.lookAt(ho.x * 0.25, 1.56 + ho.y * 0.2, -1.25);
    camera.rotation.z += ho.roll;
    camera.rotation.x += ho.pitch;

    const targetFov = CAMERA_BASE_FOV + fovKick;
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov = targetFov;
      camera.updateProjectionMatrix();
    }

    arena.update(dt, snap);
    rig.update(dt, snap);
    gloves.update(dt, snap);
    vfx.update(dt, snap, rig);
    audio.update(dt, snap);
    ui.update(snap);

    post.render(dt, snap);
  }

  requestAnimationFrame(tick);
}

bootstrap().catch((err) => {
  console.error('[IRON SLIP 3D] Bootstrap error:', err);
  const status = document.getElementById('loading-status');
  if (status) status.textContent = `初始化失败: ${err.message}`;
});
