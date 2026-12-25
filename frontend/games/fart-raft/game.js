/* ============================================================================
   Fart Raft — Main Game Controller (Solo+AI, Local 2P, Online Room Relay)
   ============================================================================ */
'use strict';

(() => {
  const A = window.FartAudio;
  const P = window.FartPhysics;
  const R = window.FartRenderer;

  // Player customization (persisted locally)
  const savedName = localStorage.getItem('fr_name') || '';
  const profile = {
    name: savedName || `河馬玩家${Math.floor(Math.random() * 90 + 10)}`,
    avatar: localStorage.getItem('fr_avatar') || 'hippo',
    accessory: localStorage.getItem('fr_accessory') || 'sunglasses',
    fart_color: localStorage.getItem('fr_fart_color') || 'toxic',
  };

  // App state
  let screen = 'lobby'; // 'lobby' | 'room_wait' | 'playing' | 'finished'
  let sessionMode = 'solo'; // 'solo' | 'local2p' | 'online'
  let selectedRoomMode = 'coop';
  let world = null;
  let room = null;
  let myPlayerId = 'local_p1';
  let isHost = true;
  let lastEventSeq = 0;
  let syncBusy = false;
  let syncTimer = null;
  let pollLobbyTimer = null;
  let outgoingEvents = [];
  let guestLastBlast = {};
  let guestLastSlap = {};
  let guestLastChat = {};
  let lastMatchSeqSeen = 0;

  // Local input states
  const keys = {};
  let pointerWorldAim = Math.PI;
  let pointerActive = false;
  let p1BlastSeq = 0;
  let p1SlapSeq = 0;
  let p1ChatSeq = 0;
  let p1LastChatText = '';
  let lastSentBlast = { power: 0, aim: Math.PI };
  let p1Charging = false;
  let p1Charge = 0;
  let p2Charging = false;
  let p2Charge = 0;

  // Virtual touch joystick
  const isTouchDevice = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
  let joyActive = false;
  let joyId = null;

  // DOM helpers
  const $ = (id) => document.getElementById(id);
  const canvas = $('gameCanvas');
  const previewCanvas = $('previewCanvas');

  function toast(msg, ms = 2400) {
    const el = $('frToast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), ms);
  }

  function fmtTime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const m = Math.floor(s / 60);
    const rem = s - m * 60;
    return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
  }

  function saveProfile() {
    localStorage.setItem('fr_name', profile.name);
    localStorage.setItem('fr_avatar', profile.avatar);
    localStorage.setItem('fr_accessory', profile.accessory);
    localStorage.setItem('fr_fart_color', profile.fart_color);
  }

  function buildPickers() {
    $('playerNameInput').value = profile.name;
    $('playerNameInput').addEventListener('input', (e) => {
      profile.name = e.target.value.trim() || '呆萌玩家';
      saveProfile();
      syncProfileToRoom();
    });

    const mkGrid = (elId, items, key) => {
      const host = $(elId);
      host.innerHTML = items.map((it) => `
        <button type="button" class="fr-chip${profile[key] === it.id ? ' active' : ''}" data-val="${it.id}">
          ${it.emoji} ${it.label}
        </button>
      `).join('');
      host.addEventListener('click', (e) => {
        const b = e.target.closest('[data-val]');
        if (!b) return;
        profile[key] = b.dataset.val;
        host.querySelectorAll('.fr-chip').forEach((c) => c.classList.toggle('active', c === b));
        saveProfile();
        syncProfileToRoom();
        A.unlock();
      });
    };

    mkGrid('avatarPicker', R.AVATARS, 'avatar');
    mkGrid('accessoryPicker', R.ACCESSORIES, 'accessory');
    mkGrid('fartColorPicker', Object.entries(R.FART_THEMES).map(([id, v]) => ({ id, label: v.label, emoji: v.emoji })), 'fart_color');
  }

  async function syncProfileToRoom() {
    if (!room || sessionMode !== 'online') return;
    try {
      const res = await fetch(`/api/fart-raft/rooms/${encodeURIComponent(room.code)}/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player_id: myPlayerId, ...profile }),
      }).then((r) => r.json());
      if (res.ok && res.room) {
        room = res.room;
        renderRoomWait();
      }
    } catch (_) {}
  }

  function setScreen(next) {
    screen = next;
    $('lobbyOverlay').style.display = (next === 'lobby' || next === 'room_wait') ? 'flex' : 'none';
    $('lobbyHubView').style.display = next === 'lobby' ? 'block' : 'none';
    $('roomWaitView').style.display = next === 'room_wait' ? 'block' : 'none';
    $('hudPills').style.display = (next === 'playing' || next === 'finished') ? 'flex' : 'none';
    $('chatBar').style.display = next === 'playing' ? 'flex' : 'none';
    $('controlsHint').style.display = (next === 'playing' && !isTouchDevice) ? 'block' : 'none';
    $('touchHud').style.display = (next === 'playing' && isTouchDevice) ? 'block' : 'none';
    $('backLobbyBtn').style.display = (next === 'playing' || next === 'finished') ? 'inline-flex' : 'none';
    $('resultModal').style.display = next === 'finished' ? 'flex' : 'none';
    const inRoom = Boolean(room && sessionMode === 'online');
    $('topRoomBadge').style.display = inRoom ? 'inline-flex' : 'none';
    if (inRoom) $('topRoomCode').textContent = room.code;
  }

  function getInviteUrl() {
    if (!room) return window.location.href;
    const url = new URL(window.location.href);
    url.searchParams.set('room', room.code);
    return url.toString();
  }

  async function copyInviteLink() {
    const link = getInviteUrl();
    try {
      await navigator.clipboard.writeText(link);
      toast(`已複製邀請連結！房號 ${room ? room.code : ''}`);
    } catch (_) {
      window.prompt('複製以下邀請連結傳畀同學：', link);
    }
  }

  function renderRoomWait() {
    if (!room) return;
    $('waitRoomCode').textContent = room.code;
    $('topRoomCode').textContent = room.code;
    $('waitRoomModeLabel').textContent = room.mode === 'versus'
      ? '雙船競速（最多 8 人 2 隊 PK）'
      : '合作闖關（1–4 人同船）';
    $('waitRoomCount').textContent = `${room.players.length} / ${room.max_players} 人`;
    $('switchTeamBtn').style.display = room.mode === 'versus' ? 'inline-flex' : 'none';
    $('hostStartBtn').style.display = isHost ? 'inline-flex' : 'none';
    $('hostStartBtn').textContent = isHost ? '🎬 開始漂流！' : '等待房主開始…';

    const avatarEmoji = Object.fromEntries(R.AVATARS.map((a) => [a.id, a.emoji]));
    $('roomRoster').innerHTML = room.players.map((p) => {
      const f = R.FART_THEMES[p.fart_color] || R.FART_THEMES.toxic;
      return `
        <div class="fr-roster-card team-${p.team}">
          <span class="fr-roster-emoji">${avatarEmoji[p.avatar] || '🦛'}</span>
          <div class="fr-roster-info">
            <strong>${p.is_host ? '👑 ' : ''}${esc(p.name)}${p.id === myPlayerId ? ' (你)' : ''}</strong>
            <small>${room.mode === 'versus' ? (p.team === 0 ? '橘船隊' : '藍船隊') + ' · ' : ''}${f.emoji} ${f.label}</small>
          </div>
        </div>
      `;
    }).join('');
  }

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  async function refreshPublicRooms() {
    try {
      const res = await fetch('/api/fart-raft/rooms').then((r) => r.json());
      const host = $('publicRoomsList');
      if (!res.ok || !res.rooms || !res.rooms.length) {
        host.innerHTML = '<div class="fr-empty">暫時未有公開房間，即刻開一間啦！</div>';
        return;
      }
      host.innerHTML = res.rooms.map((rm) => `
        <div class="fr-pr-item">
          <div>
            <strong>#${rm.code}</strong> · ${esc(rm.host_name)}
            <small style="color:#a5d8ff">(${rm.mode === 'versus' ? '競速' : '合作'} ${rm.player_count}/${rm.max_players})</small>
          </div>
          <button type="button" class="fr-btn-mini" data-join-code="${rm.code}">加入</button>
        </div>
      `).join('');
    } catch (_) {}
  }

  async function createOnlineRoom() {
    A.unlock();
    try {
      const res = await fetch('/api/fart-raft/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...profile, mode: selectedRoomMode, is_public: true }),
      }).then((r) => r.json());
      if (!res.ok) return toast(res.error || '創建失敗');
      room = res.room;
      myPlayerId = res.player_id;
      isHost = room.host_id === myPlayerId;
      sessionMode = 'online';
      lastMatchSeqSeen = room.match_seq || 1;
      lastEventSeq = 0;
      guestLastBlast = {};
      guestLastSlap = {};
      guestLastChat = {};
      history.replaceState({}, '', `?room=${room.code}`);
      renderRoomWait();
      setScreen('room_wait');
      startSyncLoop();
      toast(`已創建房間 #${room.code}！快複製連結叫同學入嚟～`);
    } catch (e) {
      toast('連線伺服器失敗，請重試');
    }
  }

  async function joinOnlineRoom(code) {
    A.unlock();
    const clean = String(code || '').trim();
    if (!/^\d{4}$/.test(clean)) return toast('請輸入 4 位數字房號');
    try {
      const res = await fetch(`/api/fart-raft/rooms/${encodeURIComponent(clean)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...profile }),
      }).then((r) => r.json());
      if (!res.ok) return toast(res.error || '加入失敗');
      room = res.room;
      myPlayerId = res.player_id;
      isHost = room.host_id === myPlayerId;
      sessionMode = 'online';
      lastMatchSeqSeen = room.match_seq || 1;
      lastEventSeq = 0;
      history.replaceState({}, '', `?room=${room.code}`);
      renderRoomWait();
      setScreen('room_wait');
      startSyncLoop();
      toast(`已加入房間 #${room.code}！`);
    } catch (_) {
      toast('加入房間失敗，請檢查網絡');
    }
  }

  async function leaveOnlineRoom() {
    stopSyncLoop();
    if (room && sessionMode === 'online') {
      try {
        await fetch(`/api/fart-raft/rooms/${encodeURIComponent(room.code)}/leave`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ player_id: myPlayerId }),
        });
      } catch (_) {}
    }
    room = null;
    world = null;
    sessionMode = 'solo';
    isHost = true;
    const u = new URL(window.location.href);
    u.searchParams.delete('room');
    history.replaceState({}, '', u.pathname + u.search);
    setScreen('lobby');
    refreshPublicRooms();
  }

  function startSoloGame() {
    A.unlock();
    stopSyncLoop();
    room = null;
    sessionMode = 'solo';
    isHost = true;
    myPlayerId = 'local_p1';
    R.resetEffects();
    const playersMeta = [
      { id: 'local_p1', ...profile, team: 0, seat: 0 },
      { id: 'ai_1', name: '呆萌阿強', avatar: 'hippo', accessory: 'goggles', fart_color: 'rainbow', team: 0, seat: 1, isAI: true },
      { id: 'ai_2', name: '水豚阿珍', avatar: 'capybara', accessory: 'bow', fart_color: 'pink', team: 0, seat: 2, isAI: true },
      { id: 'ai_3', name: '暴躁阿明', avatar: 'duck', accessory: 'pirate', fart_color: 'ice', team: 0, seat: 3, isAI: true },
    ];
    world = P.createWorld('coop', playersMeta);
    setScreen('playing');
    toast('出發！齊心向船尾放屁衝去終點啦！');
  }

  function startLocal2pGame() {
    A.unlock();
    stopSyncLoop();
    room = null;
    sessionMode = 'local2p';
    isHost = true;
    myPlayerId = 'local_p1';
    R.resetEffects();
    const playersMeta = [
      { id: 'local_p1', name: `${profile.name} (P1)`, avatar: profile.avatar, accessory: profile.accessory, fart_color: profile.fart_color, team: 0, seat: 0 },
      { id: 'local_p2', name: 'P2 損友', avatar: 'shiba', accessory: 'crown', fart_color: 'rainbow', team: 0, seat: 1, isLocalP2: true },
      { id: 'ai_1', name: '胖熊貓阿呆', avatar: 'panda', accessory: 'sunglasses', fart_color: 'gold', team: 0, seat: 2, isAI: true },
      { id: 'ai_2', name: '粉紅小豬', avatar: 'pig', accessory: 'bow', fart_color: 'pink', team: 0, seat: 3, isAI: true },
    ];
    world = P.createWorld('coop', playersMeta);
    setScreen('playing');
    toast('P1: A/D+空白鍵+E ｜ P2: ←/→+Enter+Shift');
  }

  function startOnlineMatchFromRoom() {
    if (!room) return;
    R.resetEffects();
    lastEventSeq = 0;
    guestLastBlast = {};
    guestLastSlap = {};
    guestLastChat = {};
    outgoingEvents = [];
    if (isHost) {
      const playersMeta = room.players.map((p) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        accessory: p.accessory,
        fart_color: p.fart_color,
        team: p.team,
        seat: p.seat,
      }));
      // Add AI teammate if solo testing inside an online coop room
      if (room.mode === 'coop' && playersMeta.length === 1) {
        playersMeta.push({
          id: 'ai_helper', name: '呆萌AI隊友', avatar: 'capybara', accessory: 'goggles', fart_color: 'pink', team: 0, seat: 1, isAI: true,
        });
      }
      world = P.createWorld(room.mode, playersMeta);
    } else {
      world = P.createWorld(room.mode, room.players.map((p) => ({ ...p })));
    }
    setScreen('playing');
  }

  function handleGameEvent(ev) {
    if (!ev) return;
    if (ev.type === 'fart') {
      R.spawnFartBurst(ev.x, ev.y, ev.aim, ev.charge || 0.5, ev.color, Boolean(ev.golden));
      A.playFart(ev.charge || 0.5, Boolean(ev.golden));
    } else if (ev.type === 'fizzle') {
      A.playFizzle();
      toast('💨 氣量唔夠漏氣啦！暈眩 1.5 秒～', 1400);
    } else if (ev.type === 'slap') {
      R.spawnSlapBurst(ev.x, ev.y);
      A.playSlap();
    } else if (ev.type === 'pickup') {
      R.spawnSplash(ev.x, ev.y, 18, '#ffe066');
      A.playBeans();
      toast(ev.kind === 'beans' ? '🥫 焗豆滿氣！3 秒黃金渦輪屁！' : '🥤 氣泡水加速！3 秒黃金渦輪屁！', 1600);
    } else if (ev.type === 'bump') {
      R.spawnSplash(ev.x, ev.y, 10, '#ffffff');
      A.playBump(ev.intensity || 0.5);
      R.addShake(4 + (ev.intensity || 0.5) * 6);
    } else if (ev.type === 'capsize') {
      R.spawnSplash(ev.x, ev.y, 32, '#a5d8ff');
      A.playSplash();
      R.addShake(14);
      toast('💦 翻船啦！1.5 秒後於最新檢查點復活', 1500);
    } else if (ev.type === 'checkpoint') {
      A.playCheckpoint();
      toast(`✅ 通過 ${ev.label}`, 1800);
    } else if (ev.type === 'finish') {
      R.spawnFireworks(ev.x, ev.y - 60);
      R.spawnFireworks(ev.x + 80, ev.y + 40);
      A.playVictory();
      showFinishModal();
    }

    if (sessionMode === 'online' && isHost) {
      outgoingEvents.push(ev);
      if (outgoingEvents.length > 24) outgoingEvents.shift();
    }
  }

  function showFinishModal(serverAwards) {
    if (!world) return;
    const awards = serverAwards || P.computeAwards(world);
    const banner = world.mode === 'versus'
      ? (world.winnerTeam === 0 ? '🏆 橘船隊奪冠！' : '🏆 藍船隊奪冠！')
      : '🎉 全隊衝線通關！';
    $('resultBanner').textContent = banner;
    $('resultTime').textContent = fmtTime(world.t);
    $('awardMvpName').textContent = awards.mvp ? awards.mvp.name : '--';
    $('awardMvpScore').textContent = awards.mvp ? `有效推進 ${awards.mvp.score}` : '--';
    $('awardTrollName').textContent = awards.troll ? awards.troll.name : '--';
    $('awardTrollScore').textContent = awards.troll ? `亂轉力矩 ${awards.troll.score}` : '--';
    $('resultBoard').innerHTML = (awards.board || []).map((b, idx) => `
      <div class="fr-board-row">
        <span>#${idx + 1} ${esc(b.name)}</span>
        <span class="fr-num">推進 ${b.forward} · 亂轉 ${b.chaos} · 放屁 ${b.farts} 次</span>
      </div>
    `).join('');
    setScreen('finished');
  }

  function buildWorldSnapshot() {
    if (!world) return null;
    return {
      t: Number(world.t.toFixed(3)),
      status: world.status,
      winnerTeam: world.winnerTeam,
      rafts: world.rafts.map((r) => ({
        team: r.team, x: Math.round(r.x), y: Math.round(r.y),
        vx: Math.round(r.vx), vy: Math.round(r.vy),
        angle: Number(r.angle.toFixed(3)), omega: Number(r.omega.toFixed(3)),
        hp: Math.round(r.hp), checkpointIdx: r.checkpointIdx,
        respawnTimer: Number(r.respawnTimer.toFixed(2)),
        invulnTimer: Number(r.invulnTimer.toFixed(2)),
        finished: r.finished,
      })),
      players: world.players.map((p) => ({
        id: p.id, aim: Number(p.aim.toFixed(3)),
        gas: Math.round(p.gas), charging: p.charging,
        charge: Number(p.charge.toFixed(2)),
        goldenTimer: Number(p.goldenTimer.toFixed(2)),
        dizzyTimer: Number(p.dizzyTimer.toFixed(2)),
        blushTimer: Number(p.blushTimer.toFixed(2)),
        chatText: p.chatText, chatTimer: Number(p.chatTimer.toFixed(2)),
        forwardImpulse: Math.round(p.forwardImpulse),
        chaosTorque: Math.round(p.chaosTorque),
        fartsCount: p.fartsCount,
        slapsGiven: p.slapsGiven,
      })),
      pickups: world.pickups.map((pk) => pk.active ? 1 : 0),
      awards: world.status === 'finished' ? P.computeAwards(world) : null,
    };
  }

  function applyWorldSnapshot(snap) {
    if (!world || !snap) return;
    world.t += (snap.t - world.t) * 0.45;
    if (Array.isArray(snap.rafts)) {
      snap.rafts.forEach((sr) => {
        const r = world.rafts.find((lr) => lr.team === sr.team);
        if (!r) return;
        r.x += (sr.x - r.x) * 0.42;
        r.y += (sr.y - r.y) * 0.42;
        r.vx = sr.vx;
        r.vy = sr.vy;
        r.angle += (sr.angle - r.angle) * 0.42;
        r.omega = sr.omega;
        r.hp = sr.hp;
        r.checkpointIdx = sr.checkpointIdx;
        r.respawnTimer = sr.respawnTimer;
        r.invulnTimer = sr.invulnTimer;
        r.finished = sr.finished;
      });
    }
    if (Array.isArray(snap.players)) {
      snap.players.forEach((sp) => {
        const p = world.players.find((lp) => lp.id === sp.id);
        if (!p) return;
        if (p.id !== myPlayerId) {
          p.aim = sp.aim;
          p.charging = sp.charging;
          p.charge = sp.charge;
        }
        p.gas = sp.gas;
        p.goldenTimer = sp.goldenTimer;
        p.dizzyTimer = sp.dizzyTimer;
        p.blushTimer = sp.blushTimer;
        p.chatText = sp.chatText;
        p.chatTimer = sp.chatTimer;
        p.forwardImpulse = sp.forwardImpulse;
        p.chaosTorque = sp.chaosTorque;
        p.fartsCount = sp.fartsCount;
        p.slapsGiven = sp.slapsGiven;
      });
    }
    if (Array.isArray(snap.pickups)) {
      world.pickups.forEach((pk, idx) => {
        pk.active = Boolean(snap.pickups[idx]);
      });
    }
    if (snap.status === 'finished' && screen === 'playing') {
      world.status = 'finished';
      world.winnerTeam = snap.winnerTeam;
      showFinishModal(snap.awards);
    }
  }

  function startSyncLoop() {
    stopSyncLoop();
    syncTimer = setInterval(async () => {
      if (!room || sessionMode !== 'online' || syncBusy) return;
      syncBusy = true;
      try {
        const payload = {
          player_id: myPlayerId,
          since_event: lastEventSeq,
        };
        if (isHost) {
          if (world && (screen === 'playing' || screen === 'finished')) {
            payload.world = buildWorldSnapshot();
            payload.events = outgoingEvents.splice(0, outgoingEvents.length);
          }
        } else {
          payload.input = {
            aim: pointerWorldAim,
            charging: p1Charging,
            charge: p1Charge,
            blast_seq: p1BlastSeq,
            blast_power: lastSentBlast.power,
            blast_aim: lastSentBlast.aim,
            slap_seq: p1SlapSeq,
            chat_seq: p1ChatSeq,
            chat_text: p1LastChatText,
          };
        }

        const res = await fetch(`/api/fart-raft/rooms/${encodeURIComponent(room.code)}/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }).then((r) => r.json());

        if (!res.ok) {
          if (res.room_gone) {
            toast('房間已關閉，返回大廳');
            leaveOnlineRoom();
          }
          return;
        }

        room = res.room;
        isHost = room.host_id === myPlayerId;
        if (screen === 'room_wait') renderRoomWait();

        // Match lifecycle sync
        if (room.match_seq > lastMatchSeqSeen && room.status === 'playing') {
          lastMatchSeqSeen = room.match_seq;
          startOnlineMatchFromRoom();
        } else if (room.status === 'lobby' && (screen === 'playing' || screen === 'finished')) {
          world = null;
          renderRoomWait();
          setScreen('room_wait');
        }

        // Host consumes guest inputs
        if (isHost && world && res.guest_inputs) {
          Object.entries(res.guest_inputs).forEach(([gid, inp]) => {
            const gp = world.players.find((p) => p.id === gid);
            if (!gp) return;
            gp.aim = inp.aim;
            gp.charging = inp.charging;
            gp.charge = inp.charge;
            if ((inp.blast_seq || 0) > (guestLastBlast[gid] || 0)) {
              guestLastBlast[gid] = inp.blast_seq;
              P.triggerFart(world, gp, inp.blast_power || 0.4, inp.blast_aim ?? inp.aim, handleGameEvent);
            }
            if ((inp.slap_seq || 0) > (guestLastSlap[gid] || 0)) {
              guestLastSlap[gid] = inp.slap_seq;
              P.triggerSlap(world, gp, handleGameEvent);
            }
            if ((inp.chat_seq || 0) > (guestLastChat[gid] || 0) && inp.chat_text) {
              guestLastChat[gid] = inp.chat_seq;
              P.triggerChat(world, gp, inp.chat_text, handleGameEvent);
            }
          });
        }

        // Guest applies authoritative world snapshot & events
        if (!isHost && res.world && (screen === 'playing' || screen === 'finished')) {
          applyWorldSnapshot(res.world);
        }
        if (Array.isArray(res.events)) {
          res.events.forEach((ev) => {
            if (ev.id > lastEventSeq) {
              lastEventSeq = ev.id;
              if (!isHost && ['fart', 'slap', 'pickup', 'bump', 'capsize', 'checkpoint', 'finish', 'fizzle'].includes(ev.type)) {
                handleGameEvent(ev);
              }
            }
          });
        }
      } catch (_) {
      } finally {
        syncBusy = false;
      }
    }, 70);
  }

  function stopSyncLoop() {
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = null;
  }

  function releaseP1Fart() {
    if (!world || screen !== 'playing') return;
    if (!p1Charging) return;
    const power = Math.max(0.18, p1Charge);
    p1Charging = false;
    p1Charge = 0;
    lastSentBlast = { power, aim: pointerWorldAim };
    p1BlastSeq += 1;
    if (isHost) {
      const p1 = world.players.find((p) => p.id === myPlayerId);
      if (p1) {
        p1.charging = false;
        p1.charge = 0;
        P.triggerFart(world, p1, power, pointerWorldAim, handleGameEvent);
      }
    }
  }

  function doSlap() {
    if (!world || screen !== 'playing') return;
    A.unlock();
    p1SlapSeq += 1;
    if (isHost) {
      const p1 = world.players.find((p) => p.id === myPlayerId);
      if (p1) P.triggerSlap(world, p1, handleGameEvent);
    }
  }

  function sendQuickChat(text) {
    if (!world || screen !== 'playing') return;
    A.unlock();
    p1LastChatText = text;
    p1ChatSeq += 1;
    if (isHost) {
      const p1 = world.players.find((p) => p.id === myPlayerId);
      if (p1) P.triggerChat(world, p1, text, handleGameEvent);
    }
  }

  // Bind UI & Input listeners
  function bindEvents() {
    $('muteBtn').addEventListener('click', () => {
      const m = A.toggleMute();
      $('muteBtn').textContent = m ? '🔇' : '🔊';
    });
    if (A.isMuted()) $('muteBtn').textContent = '🔇';

    $('startSoloBtn').addEventListener('click', startSoloGame);
    $('startLocal2pBtn').addEventListener('click', startLocal2pGame);
    $('createRoomBtn').addEventListener('click', createOnlineRoom);
    $('joinRoomBtn').addEventListener('click', () => joinOnlineRoom($('joinCodeInput').value));
    $('refreshRoomsBtn').addEventListener('click', refreshPublicRooms);
    $('topCopyBtn').addEventListener('click', copyInviteLink);
    $('waitCopyLinkBtn').addEventListener('click', copyInviteLink);
    $('leaveRoomBtn').addEventListener('click', leaveOnlineRoom);

    $('roomModeToggle').addEventListener('click', (e) => {
      const b = e.target.closest('[data-mode]');
      if (!b) return;
      selectedRoomMode = b.dataset.mode;
      $('roomModeToggle').querySelectorAll('button').forEach((btn) => btn.classList.toggle('active', btn === b));
    });

    $('publicRoomsList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-join-code]');
      if (!b) return;
      joinOnlineRoom(b.dataset.joinCode);
    });

    $('switchTeamBtn').addEventListener('click', async () => {
      if (!room || sessionMode !== 'online') return;
      const me = room.players.find((p) => p.id === myPlayerId);
      const nextTeam = me && me.team === 0 ? 1 : 0;
      const res = await fetch(`/api/fart-raft/rooms/${encodeURIComponent(room.code)}/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player_id: myPlayerId, team: nextTeam }),
      }).then((r) => r.json());
      if (res.ok && res.room) {
        room = res.room;
        renderRoomWait();
      }
    });

    $('hostStartBtn').addEventListener('click', async () => {
      if (!room || !isHost) return;
      A.unlock();
      const res = await fetch(`/api/fart-raft/rooms/${encodeURIComponent(room.code)}/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player_id: myPlayerId, action: 'start' }),
      }).then((r) => r.json());
      if (res.ok && res.room) {
        room = res.room;
        lastMatchSeqSeen = room.match_seq;
        startOnlineMatchFromRoom();
      }
    });

    $('playAgainBtn').addEventListener('click', async () => {
      if (sessionMode === 'solo') return startSoloGame();
      if (sessionMode === 'local2p') return startLocal2pGame();
      if (sessionMode === 'online' && isHost) {
        const res = await fetch(`/api/fart-raft/rooms/${encodeURIComponent(room.code)}/update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ player_id: myPlayerId, action: 'restart' }),
        }).then((r) => r.json());
        if (res.ok && res.room) {
          room = res.room;
          lastMatchSeqSeen = room.match_seq;
          startOnlineMatchFromRoom();
        }
      } else {
        toast('等待房主重開新一局～');
      }
    });

    $('backLobbyBtn').addEventListener('click', () => {
      if (sessionMode === 'online') {
        if (isHost) {
          fetch(`/api/fart-raft/rooms/${encodeURIComponent(room.code)}/update`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ player_id: myPlayerId, action: 'back_to_lobby' }),
          }).catch(() => {});
        }
        renderRoomWait();
        setScreen('room_wait');
      } else {
        world = null;
        setScreen('lobby');
        refreshPublicRooms();
      }
    });

    $('resultLobbyBtn').addEventListener('click', () => $('backLobbyBtn').click());

    // Quick chats
    $('chatBar').addEventListener('click', (e) => {
      const b = e.target.closest('[data-chat]');
      if (b) sendQuickChat(b.dataset.chat);
    });

    // Keyboard controls
    window.addEventListener('keydown', (e) => {
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code) && screen === 'playing') {
        e.preventDefault();
      }
      if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
      keys[e.code] = true;
      if (screen !== 'playing') return;
      A.unlock();
      if (e.code === 'Space' || (sessionMode === 'local2p' && e.code === 'KeyW')) {
        p1Charging = true;
      }
      if (sessionMode === 'local2p' && (e.code === 'ArrowUp' || e.code === 'Enter')) {
        p2Charging = true;
      }
      if (e.code === 'KeyE') doSlap();
      if (sessionMode === 'local2p' && e.code === 'ShiftRight' && world) {
        const p2 = world.players.find((p) => p.isLocalP2);
        if (p2) P.triggerSlap(world, p2, handleGameEvent);
      }
      const chatIdx = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'].indexOf(e.code);
      if (chatIdx >= 0 && P.QUICK_CHATS[chatIdx]) {
        sendQuickChat(P.QUICK_CHATS[chatIdx]);
      }
    });

    window.addEventListener('keyup', (e) => {
      keys[e.code] = false;
      if (screen !== 'playing') return;
      if (e.code === 'Space' || (sessionMode === 'local2p' && e.code === 'KeyW')) {
        releaseP1Fart();
      }
      if (sessionMode === 'local2p' && (e.code === 'ArrowUp' || e.code === 'Enter') && world) {
        const p2 = world.players.find((p) => p.isLocalP2);
        if (p2 && p2Charging) {
          P.triggerFart(world, p2, Math.max(0.18, p2Charge), p2.aim, handleGameEvent);
        }
        p2Charging = false;
        p2Charge = 0;
      }
    });

    // Mouse aiming & click-charge on desktop canvas
    canvas.addEventListener('pointermove', (e) => {
      if (screen !== 'playing' || isTouchDevice) return;
      const rect = canvas.getBoundingClientRect();
      const cx = rect.width * 0.5;
      const cy = rect.height * 0.5;
      pointerWorldAim = Math.atan2(e.clientY - rect.top - cy, e.clientX - rect.left - (cx - 120));
      pointerActive = true;
    });
    canvas.addEventListener('pointerdown', (e) => {
      if (screen !== 'playing' || isTouchDevice || e.button !== 0) return;
      A.unlock();
      p1Charging = true;
    });
    window.addEventListener('pointerup', () => {
      if (!isTouchDevice && p1Charging && !keys.Space) {
        releaseP1Fart();
      }
    });

    // Touch Virtual Joystick
    const joyBase = $('joystickBase');
    const joyKnob = $('joystickKnob');
    const updateJoy = (clientX, clientY) => {
      const r = joyBase.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const maxR = r.width * 0.36;
      const d = Math.hypot(dx, dy);
      if (d > maxR) {
        dx = (dx / d) * maxR;
        dy = (dy / d) * maxR;
      }
      joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;
      if (d > 6) {
        pointerWorldAim = Math.atan2(dy, dx);
        pointerActive = true;
      }
    };
    joyBase.addEventListener('touchstart', (e) => {
      e.preventDefault();
      A.unlock();
      const t = e.changedTouches[0];
      joyActive = true;
      joyId = t.identifier;
      updateJoy(t.clientX, t.clientY);
    }, { passive: false });
    joyBase.addEventListener('touchmove', (e) => {
      if (!joyActive) return;
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.identifier === joyId) updateJoy(t.clientX, t.clientY);
      }
    }, { passive: false });
    const endJoy = () => {
      joyActive = false;
      joyId = null;
      joyKnob.style.transform = 'translate(0, 0)';
    };
    joyBase.addEventListener('touchend', endJoy);
    joyBase.addEventListener('touchcancel', endJoy);

    // Touch Charge & Slap Buttons
    const tFart = $('touchFartBtn');
    tFart.addEventListener('touchstart', (e) => {
      e.preventDefault();
      A.unlock();
      p1Charging = true;
      tFart.classList.add('active');
    }, { passive: false });
    const endTouchFart = (e) => {
      e.preventDefault();
      tFart.classList.remove('active');
      releaseP1Fart();
    };
    tFart.addEventListener('touchend', endTouchFart, { passive: false });
    tFart.addEventListener('touchcancel', endTouchFart, { passive: false });
    $('touchSlapBtn').addEventListener('touchstart', (e) => {
      e.preventDefault();
      doSlap();
    }, { passive: false });
  }

  // Main 60FPS loop
  let lastTs = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;

    if (screen === 'lobby' || screen === 'room_wait') {
      R.renderAvatarPreview(previewCanvas, profile);
    }

    if (world && (screen === 'playing' || screen === 'finished')) {
      // Smooth keyboard rotation for P1 & P2
      const p1 = world.players.find((p) => p.id === myPlayerId);
      if (keys.KeyA) { pointerWorldAim -= 2.9 * dt; pointerActive = true; }
      if (keys.KeyD) { pointerWorldAim += 2.9 * dt; pointerActive = true; }
      if (p1Charging) {
        p1Charge = Math.min(1, p1Charge + dt * 1.15);
      }
      if (p1) {
        if (pointerActive || isHost) p1.aim = pointerWorldAim;
        p1.charging = p1Charging;
        p1.charge = p1Charge;
      }

      if (sessionMode === 'local2p') {
        const p2 = world.players.find((p) => p.isLocalP2);
        if (p2) {
          if (keys.ArrowLeft) p2.aim -= 2.9 * dt;
          if (keys.ArrowRight) p2.aim += 2.9 * dt;
          if (p2Charging) p2Charge = Math.min(1, p2Charge + dt * 1.15);
          p2.charging = p2Charging;
          p2.charge = p2Charge;
        }
      }

      if (isHost) {
        P.stepWorld(world, dt, handleGameEvent);
      }
      R.stepParticles(dt);

      const localIds = sessionMode === 'local2p' ? ['local_p1', 'local_p2'] : [myPlayerId];
      R.renderWorld(canvas, world, localIds);

      // Update live top HUD
      const focusRaft = world.rafts.reduce((b, r) => (r.x > b.x ? r : b), world.rafts[0]);
      const st = P.getStageAt(focusRaft.x);
      const pct = Math.min(100, Math.max(0, Math.round(((focusRaft.x - P.COURSE_START_X) / (P.FINISH_X - P.COURSE_START_X)) * 100)));
      $('hudStage').textContent = st.name;
      $('hudCP').textContent = `🏁 ${focusRaft.checkpointIdx}/4`;
      $('hudTimer').textContent = fmtTime(world.t);
      $('hudProgress').textContent = `${pct}%`;
    }

    requestAnimationFrame(frame);
  }

  // Boot
  buildPickers();
  bindEvents();
  refreshPublicRooms();
  pollLobbyTimer = setInterval(() => {
    if (screen === 'lobby') refreshPublicRooms();
  }, 5000);

  // Auto-fill ?room=XXXX invite link
  const params = new URLSearchParams(window.location.search);
  const invited = params.get('room');
  if (invited && /^\d{4}$/.test(invited)) {
    $('joinCodeInput').value = invited;
    setTimeout(() => {
      toast(`偵測到好友邀請房號 #${invited}，按「加入房間」即刻開黑！`, 3500);
    }, 350);
  }

  requestAnimationFrame(frame);
})();
