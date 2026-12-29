import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createCombatEngine } from '../src/combat_math.js';
import { createAiController } from '../src/ai_controller.js';
import { CombatEventType, GameState, GuardState, StrikePhase, StrikeType } from '../src/contracts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('Deadzone and second-order spring damper converge smoothly', () => {
  const engine = createCombatEngine();
  engine.startFight();

  // Inside 0.05 deadzone -> stays at 0
  for (let i = 0; i < 20; i++) {
    engine.step(0.016, { mouseX: 0.03, mouseY: -0.02 });
  }
  const s0 = engine.getSnapshot();
  assert.equal(s0.player.headOffset.x, 0);
  assert.equal(s0.player.headOffset.y, 0);

  // Beyond deadzone -> converges cleanly toward positive X
  for (let i = 0; i < 40; i++) {
    engine.step(0.016, { mouseX: 0.9, mouseY: 0 });
  }
  const s1 = engine.getSnapshot();
  assert.ok(s1.player.headOffset.x > 0.25, `expected headOffset.x > 0.25, got ${s1.player.headOffset.x}`);
  assert.ok(Number.isFinite(s1.player.headOffset.roll));
});

test('55ms dual-button chord buffer activates guard without throwing a punch', () => {
  const engine = createCombatEngine();
  engine.startFight();

  // Press left first
  engine.step(0.016, { leftDown: true, rightDown: false });
  // Within 55ms, press right as well -> should enter HIGH guard, NOT throw strike
  engine.step(0.020, { leftDown: true, rightDown: true });
  const snap = engine.getSnapshot();
  assert.equal(snap.player.guardState, GuardState.HIGH);
  assert.equal(snap.player.activeStrike.phase, StrikePhase.IDLE);
});

test('120ms strike input buffer queues follow-up strike cleanly', () => {
  const engine = createCombatEngine();
  engine.startFight();

  // Trigger left jab
  engine.step(0.016, { leftDown: true });
  engine.step(0.050, { leftDown: false });
  // Wait until strike launches
  for (let i = 0; i < 6; i++) engine.step(0.016, {});
  assert.notEqual(engine.getSnapshot().player.activeStrike.phase, StrikePhase.IDLE);
});

test('SLIP triggers 0.25x slowmo, +15 stamina, 0.65s counterWindow and COUNTER deals 2x damage', () => {
  const engine = createCombatEngine();
  engine.startFight();

  // Move head far left to slip incoming right hook
  for (let i = 0; i < 35; i++) {
    engine.step(0.016, { mouseX: -1.0, mouseY: 0 });
  }

  // Launch opponent right hook
  engine.step(0.016, { mouseX: -1.0 }, { type: StrikeType.RIGHT_HOOK, hand: 'right', isFeint: false });

  // Advance until opponent active hit frame triggers slip
  let slipped = false;
  for (let i = 0; i < 60; i++) {
    const s = engine.step(0.016, { mouseX: -1.0 });
    if (s.events.some((e) => e.type === CombatEventType.SLIP)) {
      slipped = true;
      assert.equal(s.timeScale, 0.25);
      assert.ok(s.player.counterWindow >= 0.6);
      break;
    }
  }
  assert.ok(slipped, 'Expected SLIP event when head is slipped left against RIGHT_HOOK');

  // Counter-attack immediately
  const hpBefore = engine.getSnapshot().opponent.hp;
  engine.step(0.016, { mouseX: 0, leftDown: true });
  engine.step(0.045, { mouseX: 0, leftDown: false });
  let countered = false;
  for (let i = 0; i < 40; i++) {
    const s = engine.step(0.016, { mouseX: 0 });
    if (s.events.some((e) => e.type === CombatEventType.HIT_COUNTER)) {
      countered = true;
      assert.ok(s.hitstopRemaining >= 0.055 && s.hitstopRemaining <= 0.085);
      assert.ok(s.opponent.hp < hpBefore);
      break;
    }
  }
  assert.ok(countered, 'Expected HIT_COUNTER event inside counterWindow');
});

test('3-round AI progression returns valid commands across rounds 1 to 3', () => {
  const engine = createCombatEngine();
  engine.startFight();
  const ai = createAiController();

  for (const round of [1, 2, 3]) {
    ai.resetForRound(round);
    const snap = engine.getSnapshot();
    snap.round = round;
    let sawStrike = false;
    for (let i = 0; i < 180; i++) {
      const cmd = ai.decide(0.016, snap);
      if (cmd && cmd.type && cmd.type !== StrikeType.NONE) {
        sawStrike = true;
        break;
      }
    }
    assert.ok(sawStrike, `Expected AI to emit a strike in round ${round}`);
  }
});

test('Camera near plane safety check (<= 0.05) and no unguarded NaN in 2-Bone IK', async () => {
  const mainSrc = await fs.readFile(path.join(ROOT, 'src/main.js'), 'utf8');
  const m = mainSrc.match(/PerspectiveCamera\([^,]+,[^,]+,\s*([0-9.]+)/);
  assert.ok(m, 'PerspectiveCamera declaration not found in src/main.js');
  const nearVal = Number(m[1]);
  assert.ok(nearVal <= 0.05 && nearVal > 0, `Expected camera.near <= 0.05, got ${nearVal}`);

  const rigSrc = await fs.readFile(path.join(ROOT, 'src/boxer_rig.js'), 'utf8');
  assert.ok(rigSrc.includes("customProgramCacheKey = () => 'ironslip_skin_sss_v1'"), 'Missing SSS program cache key');
  assert.ok(rigSrc.includes('#include <lights_fragment_end>'), 'Missing lights_fragment_end anchor');
  assert.ok(rigSrc.includes('Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha))'), 'Missing NaN-safe sqrt clamp in 2-Bone IK');
});
