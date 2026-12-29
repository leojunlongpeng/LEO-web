import {
  CombatEventType,
  GameState,
  GuardState,
  StrikePhase,
  StrikeType,
  createEmptySnapshot,
} from './contracts.js';

const DEADZONE = 0.05;
const GUARD_CHORD_MS = 0.055; // 55ms dual-button chord buffer
const STRIKE_BUFFER_MS = 0.120; // 120ms input buffer
const ROUND_DURATION = 90.0;

const STRIKE_SPECS = {
  [StrikeType.JAB]: { windup: 0.09, active: 0.09, recovery: 0.14, dmg: 7, stam: 7, reach: 1.0 },
  [StrikeType.CROSS]: { windup: 0.12, active: 0.10, recovery: 0.18, dmg: 10, stam: 10, reach: 1.0 },
  [StrikeType.LEFT_HOOK]: { windup: 0.15, active: 0.10, recovery: 0.21, dmg: 14, stam: 13, reach: 1.0 },
  [StrikeType.RIGHT_HOOK]: { windup: 0.15, active: 0.10, recovery: 0.21, dmg: 15, stam: 14, reach: 1.0 },
  [StrikeType.UPPERCUT]: { windup: 0.17, active: 0.11, recovery: 0.24, dmg: 18, stam: 16, reach: 1.0 },
  [StrikeType.FEINT]: { windup: 0.24, active: 0.04, recovery: 0.14, dmg: 0, stam: 5, reach: 0 },
};

const OPP_SPECS = {
  [StrikeType.JAB]: { windup: 0.42, active: 0.11, recovery: 0.34, dmg: 8, dodgeX: 0.18 },
  [StrikeType.CROSS]: { windup: 0.50, active: 0.12, recovery: 0.42, dmg: 12, dodgeX: 0.20 },
  [StrikeType.LEFT_HOOK]: { windup: 0.58, active: 0.13, recovery: 0.46, dmg: 15, dodgeX: 0.26 },
  [StrikeType.RIGHT_HOOK]: { windup: 0.58, active: 0.13, recovery: 0.46, dmg: 16, dodgeX: 0.26 },
  [StrikeType.UPPERCUT]: { windup: 0.62, active: 0.13, recovery: 0.52, dmg: 19, dodgeX: 0.24 },
  [StrikeType.FEINT]: { windup: 0.32, active: 0.05, recovery: 0.22, dmg: 0, dodgeX: 0 },
};

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function applyDeadzone(v) {
  const a = Math.abs(v);
  if (a < DEADZONE) return 0;
  return Math.sign(v) * ((a - DEADZONE) / (1 - DEADZONE));
}

export function createCombatEngine() {
  let snap = createEmptySnapshot();

  // Spring damper state for head slip/duck
  let hx = 0;
  let hy = 0;
  let vx = 0;
  let vy = 0;

  // Input buffers
  let chordPending = null; // { hand, timer }
  let strikeBuffer = null; // { hand, timer }
  let prevLeft = false;
  let prevRight = false;

  // Internal strike clocks
  let playerStrikeClock = 0;
  let playerStrikeHitApplied = false;
  let oppStrikeClock = 0;
  let oppStrikeHitApplied = false;
  let koClock = 0;
  let slipSlowmoTimer = 0;
  let playerGuardBreakTimer = 0;
  let oppGuardBreakTimer = 0;

  function emit(type, payload = {}) {
    snap.events.push({ ...payload, type });
  }

  function resetMatch() {
    snap = createEmptySnapshot();
    hx = 0; hy = 0; vx = 0; vy = 0;
    chordPending = null;
    strikeBuffer = null;
    prevLeft = false; prevRight = false;
    playerStrikeClock = 0;
    playerStrikeHitApplied = false;
    oppStrikeClock = 0;
    oppStrikeHitApplied = false;
    koClock = 0;
    slipSlowmoTimer = 0;
    playerGuardBreakTimer = 0;
    oppGuardBreakTimer = 0;
  }

  function startFight() {
    resetMatch();
    snap.gameState = GameState.FIGHTING;
    emit(CombatEventType.ROUND_START, { round: snap.round });
  }

  function choosePlayerStrike(hand) {
    if (hy < -0.35) return StrikeType.UPPERCUT;
    if (hand === 'left' && hx < -0.30) return StrikeType.LEFT_HOOK;
    if (hand === 'right' && hx > 0.30) return StrikeType.RIGHT_HOOK;
    return hand === 'left' ? StrikeType.JAB : StrikeType.CROSS;
  }

  function launchPlayerStrike(hand) {
    const type = choosePlayerStrike(hand);
    const spec = STRIKE_SPECS[type];
    if (snap.player.stamina < Math.max(4, spec.stam * 0.6)) return false;

    snap.player.stamina = clamp(snap.player.stamina - spec.stam, 0, snap.player.maxStamina);
    snap.player.activeStrike = {
      type,
      hand,
      phase: StrikePhase.WINDUP,
      progress: 0,
    };
    playerStrikeClock = 0;
    playerStrikeHitApplied = false;
    emit(CombatEventType.STRIKE_LAUNCH, { who: 'player', type, hand });
    return true;
  }

  function launchOppStrike(cmd) {
    const type = cmd.type;
    const hand = cmd.hand || (type === StrikeType.LEFT_HOOK || type === StrikeType.JAB ? 'left' : 'right');
    snap.opponent.activeStrike = {
      type,
      hand,
      phase: StrikePhase.WINDUP,
      progress: 0,
      targetHeadPos: cmd.targetHeadPos || { x: 0, y: 1.65, z: 0.2 },
      isFeint: !!cmd.isFeint || type === StrikeType.FEINT,
    };
    oppStrikeClock = 0;
    oppStrikeHitApplied = false;
    if (snap.opponent.activeStrike.isFeint) {
      emit(CombatEventType.FEINT, { hand });
    } else {
      emit(CombatEventType.STRIKE_LAUNCH, { who: 'opponent', type, hand });
    }
  }

  function resolvePlayerHit() {
    const st = snap.player.activeStrike;
    const spec = STRIKE_SPECS[st.type];
    if (!spec || spec.dmg <= 0) return;

    const isCounter = snap.player.counterWindow > 0 || snap.opponent.activeStrike.phase === StrikePhase.WINDUP;
    let dmg = spec.dmg * (isCounter ? 2.0 : 1.0);

    // Check opponent guard
    const oppGuarding = snap.opponent.guardState === GuardState.HIGH && !isCounter && st.type !== StrikeType.UPPERCUT;
    if (oppGuarding) {
      snap.opponent.stamina = clamp(snap.opponent.stamina - dmg * 0.9, 0, snap.opponent.maxStamina);
      snap.opponent.hp = clamp(snap.opponent.hp - dmg * 0.16, 0, snap.opponent.maxHp);
      snap.player.stats.blocked += 1;
      snap.player.stats.combo = 0;
      emit(CombatEventType.HIT_BLOCKED, { who: 'opponent', hand: st.hand, dmg: dmg * 0.16 });
      if (snap.opponent.stamina <= 0.1) {
        snap.opponent.guardState = GuardState.BROKEN;
        oppGuardBreakTimer = 1.6;
        emit(CombatEventType.GUARD_BREAK, { who: 'opponent' });
      }
      return;
    }

    // Clean hit or Counter!
    snap.opponent.hp = clamp(snap.opponent.hp - dmg, 0, snap.opponent.maxHp);
    snap.opponent.sweatLevel = clamp(snap.opponent.sweatLevel + 0.032, 0.08, 0.92);
    if (st.hand === 'left') {
      snap.opponent.damageMap.rightCheek = clamp(snap.opponent.damageMap.rightCheek + (isCounter ? 0.24 : 0.12), 0, 1);
    } else {
      snap.opponent.damageMap.leftCheek = clamp(snap.opponent.damageMap.leftCheek + (isCounter ? 0.24 : 0.12), 0, 1);
    }
    if (st.type === StrikeType.UPPERCUT) {
      snap.opponent.damageMap.brow = clamp(snap.opponent.damageMap.brow + 0.18, 0, 1);
    }

    snap.opponent.hitReaction = {
      dirX: st.hand === 'left' ? 1 : -1,
      dirY: st.type === StrikeType.UPPERCUT ? 1 : 0.25,
      intensity: isCounter ? 1.0 : 0.65,
    };

    snap.player.stats.landed += 1;
    snap.player.stats.combo += 1;

    if (isCounter) {
      snap.player.stats.counters += 1;
      snap.player.counterWindow = 0;
      snap.hitstopRemaining = 0.072;
      emit(CombatEventType.HIT_COUNTER, { hand: st.hand, type: st.type, dmg });
    } else {
      snap.hitstopRemaining = 0.042;
      emit(CombatEventType.HIT_CLEAN, { who: 'opponent', hand: st.hand, type: st.type, dmg });
    }

    if (snap.opponent.hp <= 0) {
      snap.opponent.isKnockedOut = true;
      snap.gameState = GameState.KO_SLOWMO;
      snap.timeScale = 0.24;
      koClock = 0;
      emit(CombatEventType.KNOCKOUT, { winner: 'player', round: snap.round });
    }
  }

  function resolveOppHit() {
    const st = snap.opponent.activeStrike;
    if (st.isFeint) return;
    const spec = OPP_SPECS[st.type];
    if (!spec) return;

    // Check if player slipped!
    const slippedLeft = st.type === StrikeType.RIGHT_HOOK && hx < -0.35;
    const slippedRight = st.type === StrikeType.LEFT_HOOK && hx > 0.35;
    const slippedDuck = (st.type === StrikeType.JAB || st.type === StrikeType.CROSS || st.type === StrikeType.LEFT_HOOK || st.type === StrikeType.RIGHT_HOOK) && hy < -0.35;
    const slippedSide = (st.type === StrikeType.JAB || st.type === StrikeType.CROSS || st.type === StrikeType.UPPERCUT) && Math.abs(hx) > 0.38;

    if (slippedLeft || slippedRight || slippedDuck || slippedSide) {
      snap.player.slipWindow = 0.45;
      snap.player.counterWindow = 0.65;
      slipSlowmoTimer = 0.38;
      snap.timeScale = 0.25;
      snap.player.stamina = clamp(snap.player.stamina + 15, 0, snap.player.maxStamina);
      snap.player.stats.slips += 1;
      emit(CombatEventType.SLIP, { hand: st.hand, type: st.type });
      return;
    }

    // Check player guard
    if (snap.player.guardState === GuardState.HIGH) {
      snap.player.stamina = clamp(snap.player.stamina - spec.dmg * 1.15, 0, snap.player.maxStamina);
      snap.player.hp = clamp(snap.player.hp - spec.dmg * 0.14, 0, snap.player.maxHp);
      emit(CombatEventType.HIT_BLOCKED, { who: 'player', hand: st.hand, dmg: spec.dmg * 0.14 });
      if (snap.player.stamina <= 0.1) {
        snap.player.guardState = GuardState.BROKEN;
        playerGuardBreakTimer = 1.4;
        emit(CombatEventType.GUARD_BREAK, { who: 'player' });
      }
      return;
    }

    // Player hit cleanly
    snap.player.hp = clamp(snap.player.hp - spec.dmg, 0, snap.player.maxHp);
    snap.player.stats.combo = 0;
    snap.hitstopRemaining = 0.055;
    emit(CombatEventType.HIT_CLEAN, { who: 'player', hand: st.hand, type: st.type, dmg: spec.dmg });

    if (snap.player.hp <= 0) {
      snap.gameState = GameState.DEFEAT;
      emit(CombatEventType.PLAYER_DOWN, { round: snap.round });
    }
  }

  function step(rawDt, inputState = {}, aiCommand = null) {
    snap.events.length = 0;
    const dt = clamp(rawDt || 0, 0, 0.05);

    // Handle hitstop
    if (snap.hitstopRemaining > 0) {
      snap.hitstopRemaining = Math.max(0, snap.hitstopRemaining - dt);
      return snap;
    }

    // Handle KO slow-mo ending
    if (snap.gameState === GameState.KO_SLOWMO) {
      koClock += dt;
      if (koClock >= 2.2) {
        snap.gameState = GameState.VICTORY;
        snap.timeScale = 1.0;
      }
      return snap;
    }

    if (snap.gameState !== GameState.FIGHTING) {
      return snap;
    }

    // Dynamic slowmo decay
    if (slipSlowmoTimer > 0) {
      slipSlowmoTimer -= dt;
      if (slipSlowmoTimer <= 0) snap.timeScale = 1.0;
    } else {
      snap.timeScale += (1.0 - snap.timeScale) * Math.min(1, dt * 8);
    }

    const simDt = dt * snap.timeScale;

    // 1. Update head slip spring damper (pure mouse)
    const targetX = applyDeadzone(clamp(inputState.mouseX || 0, -1, 1));
    const targetY = applyDeadzone(clamp(inputState.mouseY || 0, -1, 1));
    const stiffness = 130;
    const damping = 18;
    vx += (stiffness * (targetX - hx) - damping * vx) * dt;
    vy += (stiffness * (targetY - hy) - damping * vy) * dt;
    hx = clamp(hx + vx * dt, -1, 1);
    hy = clamp(hy + vy * dt, -1, 1);

    snap.player.headOffset = {
      x: hx * 0.34,
      y: hy * 0.24,
      roll: -hx * 0.28,
      pitch: hy * 0.14,
    };

    // 2. Round timer & gradual sweat
    snap.roundTimer = Math.max(0, snap.roundTimer - simDt);
    snap.opponent.sweatLevel = clamp(snap.opponent.sweatLevel + simDt * 0.0085, 0.08, 0.92);
    snap.matchTension = clamp(
      0.25 + (snap.round - 1) * 0.22 + (1 - Math.min(snap.player.hp, snap.opponent.hp) / 100) * 0.45,
      0.15,
      1.0
    );

    if (snap.roundTimer <= 0) {
      if (snap.round < 3) {
        snap.round += 1;
        snap.roundTimer = ROUND_DURATION;
        snap.player.stamina = Math.min(snap.player.maxStamina, snap.player.stamina + 35);
        snap.opponent.stamina = Math.min(snap.opponent.maxStamina, snap.opponent.stamina + 35);
        emit(CombatEventType.ROUND_END, { round: snap.round - 1 });
        emit(CombatEventType.ROUND_START, { round: snap.round });
      } else {
        snap.gameState = snap.player.hp >= snap.opponent.hp ? GameState.VICTORY : GameState.DEFEAT;
      }
      return snap;
    }

    // 3. Stamina & guard recovery
    if (playerGuardBreakTimer > 0) {
      playerGuardBreakTimer -= simDt;
      if (playerGuardBreakTimer <= 0) snap.player.guardState = GuardState.OPEN;
    }
    if (oppGuardBreakTimer > 0) {
      oppGuardBreakTimer -= simDt;
      if (oppGuardBreakTimer <= 0) snap.opponent.guardState = GuardState.OPEN;
    }

    snap.player.slipWindow = Math.max(0, snap.player.slipWindow - dt);
    snap.player.counterWindow = Math.max(0, snap.player.counterWindow - dt);

    const leftDown = !!inputState.leftDown;
    const rightDown = !!inputState.rightDown;
    const guardKey = !!inputState.guardKey;
    const leftEdge = leftDown && !prevLeft;
    const rightEdge = rightDown && !prevRight;
    prevLeft = leftDown;
    prevRight = rightDown;

    const bothHeld = (leftDown && rightDown) || guardKey;

    // 55ms dual-button guard chord buffer
    if (bothHeld) {
      chordPending = null;
      if (playerGuardBreakTimer <= 0 && snap.player.activeStrike.phase === StrikePhase.IDLE) {
        snap.player.guardState = GuardState.HIGH;
      }
    } else {
      if (snap.player.guardState === GuardState.HIGH) {
        snap.player.guardState = GuardState.OPEN;
      }
      if (leftEdge) {
        chordPending = { hand: 'left', timer: GUARD_CHORD_MS };
      } else if (rightEdge) {
        chordPending = { hand: 'right', timer: GUARD_CHORD_MS };
      }
      if (chordPending) {
        chordPending.timer -= dt;
        if (chordPending.timer <= 0) {
          strikeBuffer = { hand: chordPending.hand, timer: STRIKE_BUFFER_MS };
          chordPending = null;
        }
      }
    }

    // Passive stamina regen
    if (snap.player.activeStrike.phase === StrikePhase.IDLE) {
      snap.player.stamina = clamp(snap.player.stamina + (bothHeld ? 5 : 18) * simDt, 0, snap.player.maxStamina);
    }
    if (snap.opponent.activeStrike.phase === StrikePhase.IDLE) {
      snap.opponent.stamina = clamp(snap.opponent.stamina + 14 * simDt, 0, snap.opponent.maxStamina);
    }

    // 120ms strike input buffer execution
    if (strikeBuffer) {
      strikeBuffer.timer -= dt;
      if (snap.player.activeStrike.phase === StrikePhase.IDLE && playerGuardBreakTimer <= 0) {
        launchPlayerStrike(strikeBuffer.hand);
        strikeBuffer = null;
      } else if (strikeBuffer.timer <= 0) {
        strikeBuffer = null;
      }
    }

    // 4. Advance player strike state machine
    if (snap.player.activeStrike.phase !== StrikePhase.IDLE) {
      const st = snap.player.activeStrike;
      const spec = STRIKE_SPECS[st.type];
      playerStrikeClock += simDt;
      const total = spec.windup + spec.active + spec.recovery;
      if (playerStrikeClock < spec.windup) {
        st.phase = StrikePhase.WINDUP;
        st.progress = playerStrikeClock / spec.windup;
      } else if (playerStrikeClock < spec.windup + spec.active) {
        st.phase = StrikePhase.ACTIVE;
        st.progress = (playerStrikeClock - spec.windup) / spec.active;
        if (!playerStrikeHitApplied) {
          playerStrikeHitApplied = true;
          resolvePlayerHit();
        }
      } else if (playerStrikeClock < total) {
        st.phase = StrikePhase.RECOVERY;
        st.progress = (playerStrikeClock - spec.windup - spec.active) / spec.recovery;
      } else {
        st.phase = StrikePhase.IDLE;
        st.type = StrikeType.NONE;
        st.progress = 0;
      }
    }

    // 5. Opponent guard & strike commands
    if (aiCommand && oppGuardBreakTimer <= 0) {
      if (aiCommand.guard !== undefined && snap.opponent.activeStrike.phase === StrikePhase.IDLE) {
        snap.opponent.guardState = aiCommand.guard ? GuardState.HIGH : GuardState.OPEN;
      }
      if (aiCommand.type && aiCommand.type !== StrikeType.NONE && snap.opponent.activeStrike.phase === StrikePhase.IDLE) {
        snap.opponent.guardState = GuardState.OPEN;
        launchOppStrike(aiCommand);
      }
    }

    // 6. Advance opponent strike state machine
    if (snap.opponent.activeStrike.phase !== StrikePhase.IDLE) {
      const st = snap.opponent.activeStrike;
      const spec = OPP_SPECS[st.type] || OPP_SPECS[StrikeType.JAB];
      oppStrikeClock += simDt;
      const total = spec.windup + spec.active + spec.recovery;
      if (oppStrikeClock < spec.windup) {
        st.phase = StrikePhase.WINDUP;
        st.progress = oppStrikeClock / spec.windup;
      } else if (oppStrikeClock < spec.windup + spec.active) {
        st.phase = StrikePhase.ACTIVE;
        st.progress = (oppStrikeClock - spec.windup) / spec.active;
        if (!oppStrikeHitApplied) {
          oppStrikeHitApplied = true;
          resolveOppHit();
        }
      } else if (oppStrikeClock < total) {
        st.phase = StrikePhase.RECOVERY;
        st.progress = (oppStrikeClock - spec.windup - spec.active) / spec.recovery;
      } else {
        st.phase = StrikePhase.IDLE;
        st.type = StrikeType.NONE;
        st.isFeint = false;
        st.progress = 0;
      }
    }

    // Decay hit reaction
    snap.opponent.hitReaction.intensity = Math.max(0, snap.opponent.hitReaction.intensity - dt * 4.5);

    return snap;
  }

  return {
    resetMatch,
    startFight,
    step,
    getSnapshot: () => snap,
  };
}
