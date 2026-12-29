import { GameState, StrikePhase, StrikeType } from './contracts.js';

export function createAiController() {
  let cooldown = 1.1;
  let guardTimer = 0;
  let leftBias = 0;
  let rightBias = 0;
  let comboQueue = [];
  let rngState = 1337;

  function nextRand() {
    rngState = (rngState * 1664525 + 1013904223) >>> 0;
    return rngState / 0xffffffff;
  }

  function resetForRound(round = 1) {
    cooldown = Math.max(0.55, 1.25 - (round - 1) * 0.25);
    guardTimer = 0;
    comboQueue = [];
  }

  function decide(dt, snapshot) {
    if (!snapshot || snapshot.gameState !== GameState.FIGHTING) return null;

    // Track player handedness bias for Round 3 adaptation
    if (snapshot.player.activeStrike.phase === StrikePhase.WINDUP) {
      if (snapshot.player.activeStrike.hand === 'left') leftBias += dt * 3;
      else rightBias += dt * 3;
    }

    if (snapshot.opponent.activeStrike.phase !== StrikePhase.IDLE) {
      return { guard: false };
    }

    cooldown -= dt;
    guardTimer = Math.max(0, guardTimer - dt);

    const round = snapshot.round || 1;
    const isPlayerAttacking = snapshot.player.activeStrike.phase === StrikePhase.WINDUP || snapshot.player.activeStrike.phase === StrikePhase.ACTIVE;

    // Round 3 reacts smarter to player spam
    if (isPlayerAttacking && round >= 3 && Math.abs(leftBias - rightBias) > 0.4 && nextRand() < 0.55) {
      guardTimer = 0.55;
      return { guard: true };
    }
    if (isPlayerAttacking && nextRand() < 0.22 + round * 0.08) {
      guardTimer = 0.42;
      return { guard: true };
    }

    if (guardTimer > 0) return { guard: true };
    if (cooldown > 0) return { guard: false };

    // Execute queued combo
    if (comboQueue.length > 0) {
      const next = comboQueue.shift();
      cooldown = 0.34;
      return next;
    }

    const r = nextRand();
    if (round === 1) {
      // Round 1: clear single strikes
      cooldown = 1.15 + nextRand() * 0.55;
      const type = r < 0.4 ? StrikeType.JAB : r < 0.72 ? StrikeType.CROSS : StrikeType.LEFT_HOOK;
      return { type, isFeint: false, targetHeadPos: { x: 0, y: 1.65, z: 0.2 } };
    }

    if (round === 2) {
      // Round 2: combos + 40% feints
      if (r < 0.40) {
        cooldown = 0.45;
        comboQueue.push({ type: StrikeType.RIGHT_HOOK, isFeint: false });
        return { type: StrikeType.FEINT, isFeint: true };
      }
      cooldown = 0.95 + nextRand() * 0.45;
      comboQueue.push({ type: StrikeType.CROSS, isFeint: false });
      return { type: StrikeType.JAB, isFeint: false };
    }

    // Round 3: aggressive pressure + feint mixups
    if (r < 0.36) {
      cooldown = 0.38;
      comboQueue.push({ type: StrikeType.LEFT_HOOK, isFeint: false });
      return { type: StrikeType.FEINT, isFeint: true };
    }
    cooldown = 0.72 + nextRand() * 0.42;
    if (r < 0.72) {
      comboQueue.push({ type: StrikeType.CROSS, isFeint: false });
      comboQueue.push({ type: StrikeType.LEFT_HOOK, isFeint: false });
      return { type: StrikeType.JAB, isFeint: false };
    }
    return { type: StrikeType.UPPERCUT, isFeint: false };
  }

  return {
    resetForRound,
    decide,
  };
}
