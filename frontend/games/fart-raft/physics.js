/* ============================================================================
   Fart Raft — 60FPS 2D Rigid-Body River Physics & 5-Stage Course Engine
   ============================================================================ */
'use strict';

window.FartPhysics = (() => {
  const COURSE_START_X = 240;
  const FINISH_X = 8420;
  const COURSE_END_X = 8850;
  const RAFT_RADIUS = 46;
  const RAFT_MASS = 1.0;
  const RAFT_INERTIA = 1450; // tuned for hilarious yet controllable spinning

  const SEAT_OFFSETS = [
    { x: -24, y: -20 },
    { x: 24, y: -20 },
    { x: -24, y: 20 },
    { x: 24, y: 20 },
  ];

  const CHECKPOINTS = [
    { idx: 0, x: 240,  label: '起點 · 新手平緩灣' },
    { idx: 1, x: 1700, label: '檢查點 1 · S 型暗礁急流' },
    { idx: 2, x: 3500, label: '檢查點 2 · 風車與擺錘地獄' },
    { idx: 3, x: 5280, label: '檢查點 3 · 逆流瀑布加速坡' },
    { idx: 4, x: 7000, label: '檢查點 4 · 尖刺開合閘門' },
  ];

  const STAGES = [
    { id: 1, startX: 0,    endX: 1700, name: '第 1 段 · 新手平緩灣', short: '平緩灣' },
    { id: 2, startX: 1700, endX: 3500, name: '第 2 段 · S 型暗礁急流', short: '暗礁急流' },
    { id: 3, startX: 3500, endX: 5280, name: '第 3 段 · 風車與擺錘地獄', short: '風車擺錘' },
    { id: 4, startX: 5280, endX: 7000, name: '第 4 段 · 逆流瀑布加速坡', short: '逆流瀑布' },
    { id: 5, startX: 7000, endX: 8900, name: '第 5 段 · 尖刺閘門＆終點', short: '尖刺衝刺' },
  ];

  const QUICK_CHATS = [
    '往左！',
    '往右！',
    '123一起放！',
    '誰偷放的？！',
    '要撞牆啦！',
    '快補氣！',
  ];

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function smoothstep(a, b, x) {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // Analytical river centerline & half-width across all 5 stages
  function getRiverBounds(x) {
    let cy = 0;
    let hw = 255;

    if (x < 1700) {
      cy = Math.sin(x * 0.0028) * 32;
      hw = 270 - smoothstep(1400, 1700, x) * 65;
    } else if (x < 3500) {
      const k = smoothstep(1700, 1950, x) * (1 - smoothstep(3250, 3500, x));
      cy = Math.sin((x - 1700) * 0.0053) * 185 * k;
      hw = 195 + (1 - k) * 45;
    } else if (x < 5280) {
      cy = Math.sin((x - 3500) * 0.0036) * 58;
      hw = 232;
    } else if (x < 7000) {
      cy = Math.sin((x - 5280) * 0.0032) * 34;
      hw = 198;
    } else {
      cy = Math.sin((x - 7000) * 0.003) * 28;
      hw = 225 + smoothstep(8100, 8450, x) * 75;
    }

    return { cy, hw, top: cy - hw, bottom: cy + hw };
  }

  function getRiverTangent(x) {
    const d = 10;
    const y1 = getRiverBounds(x - d).cy;
    const y2 = getRiverBounds(x + d).cy;
    const len = Math.hypot(2 * d, y2 - y1) || 1;
    return { tx: (2 * d) / len, ty: (y2 - y1) / len };
  }

  function getStageAt(x) {
    for (let i = STAGES.length - 1; i >= 0; i -= 1) {
      if (x >= STAGES[i].startX) return STAGES[i];
    }
    return STAGES[0];
  }

  function getCurrentVector(x, y, t) {
    const { tx, ty } = getRiverTangent(x);
    let speed = 32;
    if (x < 1700) {
      speed = 32;
    } else if (x < 3500) {
      speed = 62;
    } else if (x < 5280) {
      speed = 46;
    } else if (x < 7000) {
      // Stage 4 fierce reverse waterfall rapids!
      const ramp = smoothstep(5280, 5580, x) * (1 - smoothstep(6760, 7000, x));
      speed = 35 - ramp * 172; // up to -137 px/s pushing backward!
    } else {
      speed = 55;
    }
    const swirl = Math.sin(x * 0.012 + t * 1.4) * 6;
    return { cx: tx * speed, cy: ty * speed + swirl, speed };
  }

  function buildCourse() {
    const rocks = [
      // Stage 1: gentle intro buoys/rocks off-center
      { x: 960,  y: -155, r: 30 },
      { x: 1320, y: 155,  r: 32 },
      // Stage 2: S-bend reefs
      { x: 2040, y: getRiverBounds(2040).cy - 98, r: 34 },
      { x: 2370, y: getRiverBounds(2370).cy + 102, r: 36 },
      { x: 2740, y: getRiverBounds(2740).cy - 92, r: 34 },
      { x: 3080, y: getRiverBounds(3080).cy + 88, r: 32 },
      // Stage 3: flanking rocks
      { x: 4050, y: -155, r: 28 },
      { x: 4680, y: 155,  r: 28 },
      // Stage 4: reverse rapids side boulders
      { x: 5820, y: -120, r: 30 },
      { x: 6360, y: 118,  r: 30 },
    ];

    const logs = [
      { x: 2220, y0: getRiverBounds(2220).cy, amp: 105, spd: 1.2, phase: 0.2, len: 92, w: 24 },
      { x: 2900, y0: getRiverBounds(2900).cy, amp: 110, spd: 1.45, phase: 2.0, len: 86, w: 24 },
      { x: 6120, y0: getRiverBounds(6120).cy, amp: 95, spd: 1.5, phase: 1.1, len: 84, w: 24 },
    ];

    const windmills = [
      { x: 3860, y: getRiverBounds(3860).cy - 22, bladeLen: 132, bladeW: 22, spd: 1.15, phase: 0 },
      { x: 4520, y: getRiverBounds(4520).cy + 26, bladeLen: 138, bladeW: 22, spd: -1.35, phase: 0.8 },
    ];

    const pendulums = [
      { x: 4180, pivotY: getRiverBounds(4180).top - 20, armLen: 265, maxAngle: 0.66, spd: 1.75, phase: 0, bobR: 32 },
      { x: 4920, pivotY: getRiverBounds(4920).bottom + 20, armLen: 265, maxAngle: 0.66, spd: 1.95, phase: 1.6, bobR: 32 },
    ];

    const spikeGates = [
      { x: 7340, spd: 1.55, phase: 0,    maxGap: 148, minGap: 48 },
      { x: 7780, spd: 1.85, phase: 1.7,  maxGap: 146, minGap: 42 },
      { x: 8160, spd: 2.05, phase: 3.1,  maxGap: 144, minGap: 42 },
    ];

    const whirlpools = [
      { x: 7560, y: getRiverBounds(7560).cy - 52, r: 96, pull: 95, spin: 145 },
      { x: 7980, y: getRiverBounds(7980).cy + 58, r: 100, pull: 105, spin: -155 },
    ];

    const buoys = [];
    for (let x = 520; x < 1620; x += 260) {
      const b = getRiverBounds(x);
      buoys.push({ x, y: b.top + 38 });
      buoys.push({ x, y: b.bottom - 38 });
    }

    const pickupsTemplate = [
      // Stage 1
      { id: 'p1', kind: 'beans', x: 720,  y: getRiverBounds(720).cy - 45 },
      { id: 'p2', kind: 'soda',  x: 1120, y: getRiverBounds(1120).cy + 50 },
      { id: 'p3', kind: 'beans', x: 1520, y: getRiverBounds(1520).cy },
      // Stage 2
      { id: 'p4', kind: 'soda',  x: 2180, y: getRiverBounds(2180).cy + 40 },
      { id: 'p5', kind: 'beans', x: 2620, y: getRiverBounds(2620).cy - 20 },
      { id: 'p6', kind: 'soda',  x: 3250, y: getRiverBounds(3250).cy - 25 },
      // Stage 3
      { id: 'p7', kind: 'beans', x: 3680, y: getRiverBounds(3680).cy },
      { id: 'p8', kind: 'soda',  x: 4350, y: getRiverBounds(4350).cy - 30 },
      { id: 'p9', kind: 'beans', x: 5120, y: getRiverBounds(5120).cy + 15 },
      // Stage 4 (critical turbo fuel for reverse waterfall!)
      { id: 'p10', kind: 'beans', x: 5400, y: getRiverBounds(5400).cy },
      { id: 'p11', kind: 'soda',  x: 5680, y: getRiverBounds(5680).cy + 45 },
      { id: 'p12', kind: 'beans', x: 6040, y: getRiverBounds(6040).cy - 40 },
      { id: 'p13', kind: 'soda',  x: 6480, y: getRiverBounds(6480).cy },
      { id: 'p14', kind: 'beans', x: 6820, y: getRiverBounds(6820).cy - 20 },
      // Stage 5
      { id: 'p15', kind: 'soda',  x: 7160, y: getRiverBounds(7160).cy },
      { id: 'p16', kind: 'beans', x: 7670, y: getRiverBounds(7670).cy + 15 },
      { id: 'p17', kind: 'soda',  x: 8040, y: getRiverBounds(8040).cy - 10 },
    ];

    return { rocks, logs, windmills, pendulums, spikeGates, whirlpools, buoys, pickupsTemplate };
  }

  function createRaft(team, yOffset = 0) {
    const startY = getRiverBounds(COURSE_START_X).cy + yOffset;
    return {
      team,
      x: COURSE_START_X,
      y: startY,
      vx: 0,
      vy: 0,
      angle: 0,
      omega: 0,
      hp: 100,
      maxHp: 100,
      checkpointIdx: 0,
      respawnTimer: 0,
      invulnTimer: 0,
      finished: false,
      finishTime: null,
      lastBumpAt: -10,
    };
  }

  function createPlayerState(meta) {
    return {
      id: meta.id,
      name: meta.name || '玩家',
      avatar: meta.avatar || 'hippo',
      accessory: meta.accessory || 'none',
      fart_color: meta.fart_color || 'toxic',
      team: meta.team || 0,
      seat: meta.seat || 0,
      isAI: Boolean(meta.isAI),
      isLocalP2: Boolean(meta.isLocalP2),
      aim: Math.PI, // default butt pointing left -> pushes raft RIGHT!
      gas: 100,
      charging: false,
      charge: 0,
      goldenTimer: 0,
      dizzyTimer: 0,
      blushTimer: 0,
      shakeTimer: 0,
      slapCd: 0,
      aiCd: 0.6 + Math.random() * 1.1,
      aiHold: 0,
      aiMisfire: false,
      forwardImpulse: 0,
      chaosTorque: 0,
      fartsCount: 0,
      slapsGiven: 0,
      chatText: '',
      chatTimer: 0,
    };
  }

  function getSeatWorld(raft, seatIdx) {
    const off = SEAT_OFFSETS[seatIdx % 4];
    const cos = Math.cos(raft.angle);
    const sin = Math.sin(raft.angle);
    const rx = off.x * cos - off.y * sin;
    const ry = off.x * sin + off.y * cos;
    return { x: raft.x + rx, y: raft.y + ry, rx, ry };
  }

  function createWorld(mode, playersMeta) {
    const course = buildCourse();
    const pickups = course.pickupsTemplate.map((p) => ({
      ...p,
      active: true,
      respawnAt: 0,
    }));
    const rafts = mode === 'versus'
      ? [createRaft(0, -68), createRaft(1, 68)]
      : [createRaft(0, 0)];
    const players = playersMeta.map(createPlayerState);
    return {
      mode,
      t: 0,
      status: 'playing',
      winnerTeam: null,
      course,
      pickups,
      rafts,
      players,
      events: [],
    };
  }

  function triggerFart(world, player, charge01, aimAngle, emit) {
    const raft = world.rafts.find((r) => r.team === player.team);
    if (!raft || raft.respawnTimer > 0 || raft.finished) return;
    if (player.dizzyTimer > 0) return;

    const isGolden = player.goldenTimer > 0;
    const cost = isGolden ? 0 : (13 + charge01 * 27);
    if (!isGolden && player.gas < 8) {
      // Embarrassing empty-gas fizzle penalty!
      player.dizzyTimer = 1.5;
      player.gas = 4;
      player.charging = false;
      player.charge = 0;
      const seat = getSeatWorld(raft, player.seat);
      emit({ type: 'fizzle', player_id: player.id, x: seat.x, y: seat.y });
      return;
    }

    if (!isGolden) {
      player.gas = Math.max(0, player.gas - cost);
    }

    const powerMult = isGolden ? 1.58 : 1.0;
    const c = clamp(charge01, 0.12, 1.0);
    const thrust = (210 + c * 390) * powerMult;
    // Recoil force is OPPOSITE to the butt blast direction (aimAngle)
    const fx = -Math.cos(aimAngle) * thrust;
    const fy = -Math.sin(aimAngle) * thrust;

    raft.vx += (fx / RAFT_MASS) * 0.42;
    raft.vy += (fy / RAFT_MASS) * 0.42;

    const seat = getSeatWorld(raft, player.seat);
    const tau = seat.rx * fy - seat.ry * fx;
    raft.omega += (tau / RAFT_INERTIA) * 0.36;

    // Award stats tracking
    const tang = getRiverTangent(raft.x);
    const fwdDot = fx * tang.tx + fy * tang.ty;
    if (fwdDot > 0) {
      player.forwardImpulse += fwdDot * 0.01;
    } else {
      player.chaosTorque += Math.abs(fwdDot) * 0.014;
    }
    const offAxis = Math.abs(Math.sin(aimAngle - Math.atan2(-tang.ty, -tang.tx)));
    player.chaosTorque += Math.abs(tau) * 0.00055 * (0.4 + offAxis);
    player.fartsCount += 1;

    emit({
      type: 'fart',
      player_id: player.id,
      team: player.team,
      x: seat.x + Math.cos(aimAngle) * 18,
      y: seat.y + Math.sin(aimAngle) * 18,
      aim: aimAngle,
      charge: c,
      color: isGolden ? 'gold' : player.fart_color,
      golden: isGolden,
    });
  }

  function triggerSlap(world, player, emit) {
    if (player.slapCd > 0) return;
    const raft = world.rafts.find((r) => r.team === player.team);
    if (!raft || raft.respawnTimer > 0) return;
    const mates = world.players.filter((p) => p.team === player.team && p.id !== player.id);
    if (!mates.length) return;
    const mySeat = getSeatWorld(raft, player.seat);
    let target = mates[0];
    let bestD = Infinity;
    for (const m of mates) {
      const ms = getSeatWorld(raft, m.seat);
      const d = Math.hypot(ms.x - mySeat.x, ms.y - mySeat.y);
      if (d < bestD) {
        bestD = d;
        target = m;
      }
    }
    player.slapCd = 0.65;
    player.slapsGiven += 1;
    target.blushTimer = 1.25;
    target.shakeTimer = 0.55;
    // Slight comedic spin wobble
    raft.omega += (Math.random() > 0.5 ? 1 : -1) * 0.45;
    const ts = getSeatWorld(raft, target.seat);
    emit({
      type: 'slap',
      player_id: player.id,
      target_id: target.id,
      x: ts.x,
      y: ts.y,
    });
  }

  function triggerChat(world, player, text, emit) {
    const clean = String(text || '').trim().slice(0, 20);
    if (!clean) return;
    player.chatText = clean;
    player.chatTimer = 3.1;
    emit({
      type: 'chat',
      player_id: player.id,
      text: clean,
    });
  }

  function getLogPos(log, t) {
    return { x: log.x, y: log.y0 + Math.sin(t * log.spd + log.phase) * log.amp };
  }

  function getPendulumBob(p, t) {
    const ang = Math.sin(t * p.spd + p.phase) * p.maxAngle;
    const isTop = p.pivotY < 0;
    const dirY = isTop ? 1 : -1;
    return {
      x: p.x + Math.sin(ang) * p.armLen,
      y: p.pivotY + Math.cos(ang) * p.armLen * dirY,
    };
  }

  function getSpikeGateOpenGap(gate, t) {
    const cyc = (Math.sin(t * gate.spd + gate.phase) + 1) * 0.5;
    return gate.minGap + (gate.maxGap - gate.minGap) * cyc;
  }

  function damageRaft(raft, dmg, emit, x, y, reason) {
    if (raft.respawnTimer > 0 || raft.invulnTimer > 0 || raft.finished) return;
    raft.hp = Math.max(0, raft.hp - dmg);
    raft.invulnTimer = 0.28;
    if (raft.hp <= 0) {
      raft.respawnTimer = 1.5;
      raft.vx = 0;
      raft.vy = 0;
      raft.omega = 0;
      emit({ type: 'capsize', team: raft.team, x: raft.x, y: raft.y, reason });
    } else if (x != null) {
      emit({ type: 'bump', team: raft.team, x, y, intensity: clamp(dmg / 32, 0.25, 1) });
    }
  }

  function computeAwards(world) {
    if (!world.players.length) return { mvp: null, troll: null, board: [] };
    const sortedMvp = [...world.players].sort((a, b) => b.forwardImpulse - a.forwardImpulse);
    const sortedTroll = [...world.players].sort((a, b) => b.chaosTorque - a.chaosTorque);
    const mvp = sortedMvp[0];
    let troll = sortedTroll[0];
    if (troll && mvp && troll.id === mvp.id && sortedTroll.length > 1) {
      troll = sortedTroll[1];
    }
    return {
      mvp: mvp ? { id: mvp.id, name: mvp.name, avatar: mvp.avatar, score: Math.round(mvp.forwardImpulse) } : null,
      troll: troll ? { id: troll.id, name: troll.name, avatar: troll.avatar, score: Math.round(troll.chaosTorque) } : null,
      board: sortedMvp.map((p) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        team: p.team,
        forward: Math.round(p.forwardImpulse),
        chaos: Math.round(p.chaosTorque),
        farts: p.fartsCount,
        slaps: p.slapsGiven,
      })),
    };
  }

  function stepAI(world, player, dt, emit) {
    const raft = world.rafts.find((r) => r.team === player.team);
    if (!raft || raft.respawnTimer > 0 || raft.finished) return;
    if (player.dizzyTimer > 0) return;

    const bounds = getRiverBounds(raft.x + 80);
    const centerErr = bounds.cy - raft.y;
    const isWaterfall = raft.x >= 5200 && raft.x <= 7050;

    // Aim behind raft to push forward + slight steering correction toward river center
    let desiredThrustAngle = clamp(centerErr * 0.004, -0.58, 0.58);
    let desiredBlastAngle = desiredThrustAngle + Math.PI;

    player.aiCd -= dt;
    if (player.charging) {
      player.charge = Math.min(1, player.charge + dt * 1.15);
      player.aiHold -= dt;
      if (player.aiHold <= 0 || player.charge >= 0.96) {
        if (player.aiMisfire) {
          // Hilarious goofy mistake!
          desiredBlastAngle += (Math.random() > 0.5 ? 1 : -1) * (1.2 + Math.random() * 0.6);
          if (Math.random() < 0.65) {
            triggerChat(world, player, Math.random() > 0.5 ? '誰偷放的？！' : '對唔住滑手！', emit);
          }
        }
        player.aim = desiredBlastAngle;
        triggerFart(world, player, player.charge, player.aim, emit);
        player.charging = false;
        player.charge = 0;
        player.aiCd = isWaterfall ? (0.35 + Math.random() * 0.45) : (0.9 + Math.random() * 1.3);
      }
    } else if (player.aiCd <= 0 && player.gas > (isWaterfall ? 24 : 34)) {
      player.aiMisfire = !isWaterfall && Math.random() < 0.13;
      player.aim = player.aiMisfire
        ? desiredBlastAngle + (Math.random() > 0.5 ? 1.25 : -1.25)
        : desiredBlastAngle;
      player.charging = true;
      player.charge = 0.1;
      player.aiHold = isWaterfall ? (0.45 + Math.random() * 0.35) : (0.28 + Math.random() * 0.45);
    } else {
      // Smoothly swivel arrow
      player.aim += (desiredBlastAngle - player.aim) * Math.min(1, dt * 4);
    }
  }

  function stepWorld(world, dt, onEvent) {
    if (world.status !== 'playing') return;
    world.t += dt;

    const emit = (ev) => {
      if (onEvent) onEvent(ev);
    };

    // Update players timers & AI
    for (const p of world.players) {
      if (p.goldenTimer > 0) p.goldenTimer = Math.max(0, p.goldenTimer - dt);
      if (p.dizzyTimer > 0) p.dizzyTimer = Math.max(0, p.dizzyTimer - dt);
      if (p.blushTimer > 0) p.blushTimer = Math.max(0, p.blushTimer - dt);
      if (p.shakeTimer > 0) p.shakeTimer = Math.max(0, p.shakeTimer - dt);
      if (p.slapCd > 0) p.slapCd = Math.max(0, p.slapCd - dt);
      if (p.chatTimer > 0) {
        p.chatTimer = Math.max(0, p.chatTimer - dt);
        if (p.chatTimer === 0) p.chatText = '';
      }
      if (p.goldenTimer > 0) {
        p.gas = 100;
      } else {
        p.gas = Math.min(100, p.gas + (p.dizzyTimer > 0 ? 18 : 13.5) * dt);
      }
      if (p.isAI) {
        stepAI(world, p, dt, emit);
      }
    }

    // Update pickups respawn
    for (const pk of world.pickups) {
      if (!pk.active && world.t >= pk.respawnAt) {
        pk.active = true;
      }
    }

    const { rocks, logs, windmills, pendulums, spikeGates, whirlpools } = world.course;

    for (const raft of world.rafts) {
      if (raft.invulnTimer > 0) raft.invulnTimer = Math.max(0, raft.invulnTimer - dt);

      if (raft.respawnTimer > 0) {
        raft.respawnTimer = Math.max(0, raft.respawnTimer - dt);
        if (raft.respawnTimer === 0) {
          const cp = CHECKPOINTS[raft.checkpointIdx] || CHECKPOINTS[0];
          const b = getRiverBounds(cp.x);
          raft.x = cp.x + 25;
          raft.y = b.cy + (world.mode === 'versus' ? (raft.team === 0 ? -45 : 45) : 0);
          raft.vx = 0;
          raft.vy = 0;
          raft.angle = 0;
          raft.omega = 0;
          raft.hp = raft.maxHp;
          raft.invulnTimer = 1.4;
          for (const p of world.players) {
            if (p.team === raft.team) {
              p.gas = 100;
              p.dizzyTimer = 0;
            }
          }
          emit({ type: 'respawn', team: raft.team, x: raft.x, y: raft.y });
        }
        continue;
      }

      if (raft.finished) {
        raft.vx *= Math.pow(0.15, dt);
        raft.vy *= Math.pow(0.15, dt);
        raft.omega *= Math.pow(0.15, dt);
        raft.x += raft.vx * dt;
        raft.y += raft.vy * dt;
        raft.angle += raft.omega * dt;
        continue;
      }

      // River current force
      const cur = getCurrentVector(raft.x, raft.y, world.t);
      raft.vx += (cur.cx - raft.vx * 0.42) * dt * 1.45;
      raft.vy += (cur.cy - raft.vy * 0.42) * dt * 1.45;

      // Whirlpool suction + vortex spin
      for (const wp of whirlpools) {
        const dx = wp.x - raft.x;
        const dy = wp.y - raft.y;
        const d = Math.hypot(dx, dy);
        if (d < wp.r && d > 1) {
          const str = 1 - d / wp.r;
          raft.vx += (dx / d) * wp.pull * str * dt;
          raft.vy += (dy / d) * wp.pull * str * dt;
          const sgn = wp.spin >= 0 ? 1 : -1;
          raft.vx += (-dy / d) * Math.abs(wp.spin) * str * sgn * dt;
          raft.vy += (dx / d) * Math.abs(wp.spin) * str * sgn * dt;
          raft.omega += sgn * 1.6 * str * dt;
        }
      }

      // Water linear & angular drag
      const linDrag = Math.pow(0.28, dt);
      const angDrag = Math.pow(0.20, dt);
      raft.vx *= linDrag;
      raft.vy *= linDrag;
      raft.omega *= angDrag;

      // Soft speed cap
      const sp = Math.hypot(raft.vx, raft.vy);
      if (sp > 540) {
        raft.vx = (raft.vx / sp) * 540;
        raft.vy = (raft.vy / sp) * 540;
      }
      raft.omega = clamp(raft.omega, -6.5, 6.5);

      // Integrate
      raft.x = Math.max(80, raft.x + raft.vx * dt);
      raft.y += raft.vy * dt;
      raft.angle += raft.omega * dt;

      // River bank collisions
      const bounds = getRiverBounds(raft.x);
      if (raft.y - RAFT_RADIUS < bounds.top) {
        raft.y = bounds.top + RAFT_RADIUS;
        if (raft.vy < -55) {
          damageRaft(raft, Math.min(18, Math.abs(raft.vy) * 0.05), emit, raft.x, bounds.top, 'bank');
        }
        raft.vy = Math.abs(raft.vy) * 0.52 + 22;
        raft.omega += (Math.random() - 0.5) * 0.5;
      } else if (raft.y + RAFT_RADIUS > bounds.bottom) {
        raft.y = bounds.bottom - RAFT_RADIUS;
        if (raft.vy > 55) {
          damageRaft(raft, Math.min(18, Math.abs(raft.vy) * 0.05), emit, raft.x, bounds.bottom, 'bank');
        }
        raft.vy = -Math.abs(raft.vy) * 0.52 - 22;
        raft.omega += (Math.random() - 0.5) * 0.5;
      }

      // Rocks
      for (const rk of rocks) {
        const dx = raft.x - rk.x;
        const dy = raft.y - rk.y;
        const dist = Math.hypot(dx, dy) || 0.001;
        const minD = RAFT_RADIUS + rk.r;
        if (dist < minD) {
          const nx = dx / dist;
          const ny = dy / dist;
          raft.x += nx * (minD - dist);
          raft.y += ny * (minD - dist);
          const vn = raft.vx * nx + raft.vy * ny;
          if (vn < 0) {
            raft.vx -= 1.6 * vn * nx;
            raft.vy -= 1.6 * vn * ny;
            raft.omega += (nx * raft.vy - ny * raft.vx) * 0.008;
            damageRaft(raft, Math.min(24, Math.abs(vn) * 0.09 + 6), emit, rk.x, rk.y, 'rock');
          }
        }
      }

      // Moving logs
      for (const lg of logs) {
        const pos = getLogPos(lg, world.t);
        const halfLen = lg.len * 0.5;
        const dx = clamp(raft.x - (pos.x - lg.w * 0.5), 0, lg.w) + (pos.x - lg.w * 0.5) - raft.x;
        const dy = clamp(raft.y - (pos.y - halfLen), 0, lg.len) + (pos.y - halfLen) - raft.y;
        const d = Math.hypot(dx, dy);
        if (d < RAFT_RADIUS) {
          const nx = raft.x >= pos.x ? 1 : -1;
          const ny = (raft.y - pos.y) / (halfLen + 10);
          const norm = Math.hypot(nx, ny) || 1;
          raft.x += (nx / norm) * (RAFT_RADIUS - d + 4);
          raft.vx += (nx / norm) * 140;
          raft.vy += (ny / norm) * 90;
          raft.omega += (Math.random() > 0.5 ? 1 : -1) * 1.4;
          damageRaft(raft, 12, emit, pos.x, pos.y, 'log');
        }
      }

      // Rotating wooden windmills (4 blades)
      for (const wm of windmills) {
        const rot = world.t * wm.spd + wm.phase;
        for (let bIdx = 0; bIdx < 2; bIdx += 1) {
          const ang = rot + bIdx * (Math.PI * 0.5);
          const cos = Math.cos(ang);
          const sin = Math.sin(ang);
          const relX = raft.x - wm.x;
          const relY = raft.y - wm.y;
          const localU = clamp(relX * cos + relY * sin, -wm.bladeLen, wm.bladeLen);
          const closeX = wm.x + cos * localU;
          const closeY = wm.y + sin * localU;
          const dist = Math.hypot(raft.x - closeX, raft.y - closeY);
          const hitD = RAFT_RADIUS + wm.bladeW * 0.5;
          if (dist < hitD) {
            const nx = (raft.x - closeX) / (dist || 1);
            const ny = (raft.y - closeY) / (dist || 1);
            raft.x += nx * (hitD - dist + 5);
            raft.y += ny * (hitD - dist + 5);
            const tangX = -sin * localU * wm.spd;
            const tangY = cos * localU * wm.spd;
            raft.vx = nx * 210 + tangX * 1.35;
            raft.vy = ny * 210 + tangY * 1.35;
            raft.omega += Math.sign(wm.spd) * 3.1;
            damageRaft(raft, 18, emit, closeX, closeY, 'windmill');
          }
        }
      }

      // Swinging iron pendulums
      for (const p of pendulums) {
        const bob = getPendulumBob(p, world.t);
        const dx = raft.x - bob.x;
        const dy = raft.y - bob.y;
        const dist = Math.hypot(dx, dy) || 1;
        const minD = RAFT_RADIUS + p.bobR;
        if (dist < minD) {
          const nx = dx / dist;
          const ny = dy / dist;
          raft.x += nx * (minD - dist + 8);
          raft.y += ny * (minD - dist + 8);
          raft.vx += nx * 320;
          raft.vy += ny * 260;
          raft.omega += (Math.random() > 0.5 ? 1 : -1) * 3.6;
          damageRaft(raft, 24, emit, bob.x, bob.y, 'hammer');
        }
      }

      // Spike opening/closing gates
      for (const g of spikeGates) {
        if (Math.abs(raft.x - g.x) < RAFT_RADIUS + 20) {
          const b = getRiverBounds(g.x);
          const gap = getSpikeGateOpenGap(g, world.t);
          if (Math.abs(raft.y - b.cy) + RAFT_RADIUS * 0.72 > gap) {
            damageRaft(raft, 55, emit, g.x, raft.y, 'spikes');
            raft.vx = -220;
            raft.x -= 28;
          }
        }
      }

      // Pickups (🥫 Baked Beans / 🥤 Soda)
      for (const pk of world.pickups) {
        if (!pk.active) continue;
        if (Math.hypot(raft.x - pk.x, raft.y - pk.y) < RAFT_RADIUS + 26) {
          pk.active = false;
          pk.respawnAt = world.t + 9.0;
          for (const p of world.players) {
            if (p.team === raft.team) {
              p.gas = 100;
              p.goldenTimer = 3.0;
              p.dizzyTimer = 0;
            }
          }
          emit({ type: 'pickup', team: raft.team, kind: pk.kind, x: pk.x, y: pk.y });
        }
      }

      // Checkpoints
      for (const cp of CHECKPOINTS) {
        if (cp.idx > raft.checkpointIdx && raft.x >= cp.x) {
          raft.checkpointIdx = cp.idx;
          raft.hp = Math.min(raft.maxHp, raft.hp + 35);
          emit({ type: 'checkpoint', team: raft.team, idx: cp.idx, label: cp.label, x: cp.x, y: raft.y });
        }
      }

      // Finish line!
      if (raft.x >= FINISH_X) {
        raft.finished = true;
        raft.finishTime = world.t;
        if (world.status === 'playing') {
          world.winnerTeam = raft.team;
          world.status = 'finished';
          emit({ type: 'finish', team: raft.team, time: world.t, x: raft.x, y: raft.y });
        }
      }
    }
  }

  return {
    COURSE_START_X,
    FINISH_X,
    COURSE_END_X,
    RAFT_RADIUS,
    SEAT_OFFSETS,
    CHECKPOINTS,
    STAGES,
    QUICK_CHATS,
    getRiverBounds,
    getStageAt,
    getCurrentVector,
    getLogPos,
    getPendulumBob,
    getSpikeGateOpenGap,
    getSeatWorld,
    createWorld,
    triggerFart,
    triggerSlap,
    triggerChat,
    stepWorld,
    computeAwards,
  };
})();
