// Global contracts for IRON SLIP 3D (ES Module, Three.js 0.170.0)

export const GTAO_EXCLUDE_TAG = 'gtaoExclude';

export const StrikeType = Object.freeze({
  NONE: 'none',
  JAB: 'jab',
  CROSS: 'cross',
  LEFT_HOOK: 'left_hook',
  RIGHT_HOOK: 'right_hook',
  UPPERCUT: 'uppercut',
  FEINT: 'feint',
});

export const StrikePhase = Object.freeze({
  IDLE: 'idle',
  WINDUP: 'windup',
  ACTIVE: 'active',
  RECOVERY: 'recovery',
});

export const GuardState = Object.freeze({
  OPEN: 'open',
  HIGH: 'high',
  BROKEN: 'broken',
});

export const GameState = Object.freeze({
  TITLE: 'title',
  INTRO: 'intro',
  FIGHTING: 'fighting',
  ROUND_END: 'round_end',
  KO_SLOWMO: 'ko_slowmo',
  VICTORY: 'victory',
  DEFEAT: 'defeat',
});

export const CombatEventType = Object.freeze({
  ROUND_START: 'round_start',
  ROUND_END: 'round_end',
  STRIKE_LAUNCH: 'strike_launch',
  HIT_CLEAN: 'hit_clean',
  HIT_COUNTER: 'hit_counter',
  HIT_BLOCKED: 'hit_blocked',
  GUARD_BREAK: 'guard_break',
  SLIP: 'slip',
  WHIFF: 'whiff',
  FEINT: 'feint',
  KNOCKOUT: 'knockout',
  PLAYER_DOWN: 'player_down',
});

export function createEmptySnapshot() {
  return {
    round: 1,
    roundTimer: 90.0,
    gameState: GameState.TITLE,
    timeScale: 1.0,
    hitstopRemaining: 0.0,
    matchTension: 0.15,
    player: {
      hp: 100,
      maxHp: 100,
      stamina: 100,
      maxStamina: 100,
      headOffset: { x: 0, y: 0, roll: 0, pitch: 0 },
      guardState: GuardState.OPEN,
      activeStrike: {
        type: StrikeType.NONE,
        hand: 'left',
        phase: StrikePhase.IDLE,
        progress: 0,
      },
      slipWindow: 0,
      counterWindow: 0,
      stats: {
        landed: 0,
        slips: 0,
        counters: 0,
        blocked: 0,
        combo: 0,
      },
    },
    opponent: {
      hp: 100,
      maxHp: 100,
      stamina: 100,
      maxStamina: 100,
      sweatLevel: 0.08,
      damageMap: {
        leftCheek: 0,
        rightCheek: 0,
        brow: 0,
      },
      guardState: GuardState.OPEN,
      activeStrike: {
        type: StrikeType.NONE,
        hand: 'left',
        phase: StrikePhase.IDLE,
        progress: 0,
        targetHeadPos: { x: 0, y: 1.65, z: 0.2 },
        isFeint: false,
      },
      hitReaction: {
        dirX: 0,
        dirY: 0,
        intensity: 0,
      },
      isKnockedOut: false,
    },
    events: [],
  };
}
