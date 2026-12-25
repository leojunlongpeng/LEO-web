/* ============================================================================
   Fart Raft — 60FPS 2.5D Cartoon Canvas Renderer
   6 Animals · 5 Accessories · 6 Fart Particle Themes · Zero External Assets
   ============================================================================ */
'use strict';

window.FartRenderer = (() => {
  const P = window.FartPhysics;

  const AVATARS = [
    { id: 'hippo',    label: '呆萌河馬', emoji: '🦛' },
    { id: 'capybara', label: '水豚',     emoji: '🦫' },
    { id: 'duck',     label: '暴躁鴨鴨', emoji: '🦆' },
    { id: 'panda',    label: '胖熊貓',   emoji: '🐼' },
    { id: 'shiba',    label: '柴犬',     emoji: '🐕' },
    { id: 'pig',      label: '粉紅小豬', emoji: '🐷' },
  ];

  const ACCESSORIES = [
    { id: 'none',       label: '無',     emoji: '∅' },
    { id: 'sunglasses', label: '墨鏡',   emoji: '🕶️' },
    { id: 'crown',      label: '皇冠',   emoji: '👑' },
    { id: 'pirate',     label: '海盜帽', emoji: '🏴‍☠️' },
    { id: 'goggles',    label: '泳鏡',   emoji: '🥽' },
    { id: 'bow',        label: '蝴蝶結', emoji: '🎀' },
  ];

  const FART_THEMES = {
    toxic:   { label: '毒氣綠',   emoji: '🟢', colors: ['#7dff47', '#3de053', '#b8ff73', '#2ab844'], shape: 'cloud' },
    pink:    { label: '芭比粉',   emoji: '🌸', colors: ['#ff7ec7', '#ffb5df', '#ff4fa3', '#ffd6ee'], shape: 'heart' },
    rainbow: { label: '彩虹屁',   emoji: '🌈', colors: ['#ff595e', '#ffca3a', '#8ac926', '#1982c4', '#b565f2'], shape: 'cloud' },
    storm:   { label: '暗黑烏雲', emoji: '🌩️', colors: ['#3e4352', '#646b80', '#272a36', '#ffe066'], shape: 'storm' },
    gold:    { label: '金幣特效', emoji: '🪙', colors: ['#ffd43b', '#fcc419', '#fff3bf', '#f08c00'], shape: 'coin' },
    ice:     { label: '雪花冰霧', emoji: '❄️', colors: ['#d0ebff', '#74c0fc', '#ffffff', '#339af0'], shape: 'snow' },
  };

  const SEAT_COLORS = ['#ff6b35', '#22b8cf', '#ffd43b', '#ff6ec7'];

  const particles = [];
  const confetti = [];
  let shakeMag = 0;
  let camX = 320;
  let camY = 0;

  function addShake(amount) {
    shakeMag = Math.min(22, Math.max(shakeMag, amount));
  }

  function spawnFartBurst(x, y, aim, charge, colorKey, isGolden) {
    const theme = FART_THEMES[isGolden ? 'gold' : colorKey] || FART_THEMES.toxic;
    const count = Math.round(10 + charge * 20);
    for (let i = 0; i < count; i += 1) {
      const spread = (Math.random() - 0.5) * 0.9;
      const ang = aim + spread;
      const spd = (90 + Math.random() * 210) * (0.65 + charge * 0.85);
      particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: (7 + Math.random() * 14) * (0.7 + charge * 0.65),
        grow: 18 + Math.random() * 22,
        life: 0,
        maxLife: 0.48 + Math.random() * 0.45,
        color: theme.colors[i % theme.colors.length],
        shape: theme.shape,
        rot: Math.random() * Math.PI * 2,
      });
    }
    addShake(3 + charge * 8);
  }

  function spawnSplash(x, y, count = 20, color = '#d0ebff') {
    for (let i = 0; i < count; i += 1) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 60 + Math.random() * 210;
      particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 5 + Math.random() * 9,
        grow: 6,
        life: 0,
        maxLife: 0.4 + Math.random() * 0.35,
        color,
        shape: 'cloud',
        rot: 0,
      });
    }
  }

  function spawnSlapBurst(x, y) {
    for (let i = 0; i < 8; i += 1) {
      const ang = (i / 8) * Math.PI * 2;
      particles.push({
        x,
        y,
        vx: Math.cos(ang) * 140,
        vy: Math.sin(ang) * 140,
        r: 6,
        grow: -4,
        life: 0,
        maxLife: 0.32,
        color: i % 2 === 0 ? '#ffe066' : '#ff6b6b',
        shape: 'star',
        rot: ang,
      });
    }
    addShake(4.5);
  }

  function spawnFireworks(x, y) {
    const palette = ['#ff595e', '#ffca3a', '#8ac926', '#1982c4', '#ff7ec7', '#ffffff'];
    for (let i = 0; i < 95; i += 1) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 70 + Math.random() * 340;
      confetti.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 60,
        w: 6 + Math.random() * 8,
        h: 4 + Math.random() * 5,
        color: palette[i % palette.length],
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 12,
        life: 0,
        maxLife: 1.8 + Math.random() * 1.4,
      });
    }
  }

  function stepParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i -= 1) {
      const pt = particles[i];
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        particles.splice(i, 1);
        continue;
      }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vx *= Math.pow(0.18, dt);
      pt.vy *= Math.pow(0.18, dt);
      pt.r = Math.max(1, pt.r + pt.grow * dt);
      pt.rot += dt * 3;
    }
    for (let i = confetti.length - 1; i >= 0; i -= 1) {
      const c = confetti[i];
      c.life += dt;
      if (c.life >= c.maxLife) {
        confetti.splice(i, 1);
        continue;
      }
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.vy += 120 * dt;
      c.vx *= 0.985;
      c.rot += c.vr * dt;
    }
    shakeMag *= Math.pow(0.008, dt);
    if (shakeMag < 0.2) shakeMag = 0;
  }

  function resetEffects() {
    particles.length = 0;
    confetti.length = 0;
    shakeMag = 0;
  }

  // Hand-drawn cute cartoon character avatar (zero external images)
  function drawCharacter(ctx, avatar, accessory, scale = 1, opts = {}) {
    ctx.save();
    ctx.scale(scale, scale);

    if (opts.blush) {
      ctx.translate(Math.sin(Date.now() * 0.09) * 2.6, 0);
    }

    // Soft drop shadow
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.beginPath();
    ctx.ellipse(0, 14, 15, 7, 0, 0, Math.PI * 2);
    ctx.fill();

    // Base body colors by animal
    const styles = {
      hippo:    { body: '#8f9bb8', inner: '#c4cde0', snout: '#b2bcd4', ear: '#7884a1' },
      capybara: { body: '#9e7450', inner: '#c29972', snout: '#704e34', ear: '#7c583b' },
      duck:     { body: '#ffd43b', inner: '#fff3bf', snout: '#ff7b00', ear: '#f59f00' },
      panda:    { body: '#f8f9fa', inner: '#ffffff', snout: '#e9ecef', ear: '#212529' },
      shiba:    { body: '#e89d4c', inner: '#fff0d6', snout: '#fff0d6', ear: '#c77c2c' },
      pig:      { body: '#ffa8c5', inner: '#ffd6e5', snout: '#ff75a0', ear: '#f282a8' },
    };
    const st = styles[avatar] || styles.hippo;

    // Ears (behind head)
    ctx.fillStyle = st.ear;
    ctx.strokeStyle = '#1b1d24';
    ctx.lineWidth = 2;
    if (avatar === 'shiba') {
      [-1, 1].forEach((sgn) => {
        ctx.beginPath();
        ctx.moveTo(sgn * 6, -12);
        ctx.lineTo(sgn * 15, -24);
        ctx.lineTo(sgn * 16, -7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      });
    } else if (avatar === 'duck') {
      // Cute hair tuft
      ctx.beginPath();
      ctx.moveTo(-2, -16);
      ctx.quadraticCurveTo(0, -26, 6, -19);
      ctx.quadraticCurveTo(10, -24, 9, -15);
      ctx.fill();
      ctx.stroke();
    } else {
      [-11, 11].forEach((ex) => {
        ctx.beginPath();
        ctx.arc(ex, -13, avatar === 'panda' ? 6.5 : 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
    }

    // Round chunky head/body
    ctx.fillStyle = st.body;
    ctx.beginPath();
    ctx.arc(0, 0, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Panda eye patches
    if (avatar === 'panda') {
      ctx.fillStyle = '#212529';
      ctx.beginPath();
      ctx.ellipse(-6, -2, 4.5, 3.6, -0.25, 0, Math.PI * 2);
      ctx.ellipse(6, -2, 4.5, 3.6, 0.25, 0, Math.PI * 2);
      ctx.fill();
    }

    // Snout / beak
    ctx.fillStyle = st.snout;
    ctx.beginPath();
    if (avatar === 'duck') {
      ctx.ellipse(0, 6, 8, 5, 0, 0, Math.PI * 2);
    } else if (avatar === 'hippo' || avatar === 'pig') {
      ctx.ellipse(0, 6.5, 9.5, 6.5, 0, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 6, 7.5, 5.5, 0, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();

    // Nostrils for hippo / pig / capybara
    if (avatar === 'hippo' || avatar === 'pig') {
      ctx.fillStyle = '#2b2d38';
      ctx.beginPath();
      ctx.arc(-3.2, 6, 1.6, 0, Math.PI * 2);
      ctx.arc(3.2, 6, 1.6, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = '#1b1d24';
      ctx.beginPath();
      ctx.arc(0, 4.5, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Eyes
    if (opts.dizzy) {
      ctx.strokeStyle = '#1b1d24';
      ctx.lineWidth = 1.8;
      [-5.5, 5.5].forEach((ex) => {
        ctx.beginPath();
        ctx.moveTo(ex - 2.5, -5);
        ctx.lineTo(ex + 2.5, 0);
        ctx.moveTo(ex + 2.5, -5);
        ctx.lineTo(ex - 2.5, 0);
        ctx.stroke();
      });
    } else {
      [-5.8, 5.8].forEach((ex) => {
        ctx.fillStyle = avatar === 'panda' ? '#ffffff' : '#1b1d24';
        ctx.beginPath();
        ctx.arc(ex, -2.5, 2.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(ex + 0.7, -3.2, 0.9, 0, Math.PI * 2);
        ctx.fill();
      });
      if (avatar === 'duck') {
        // Grumpy eyebrows
        ctx.strokeStyle = '#1b1d24';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-9, -7);
        ctx.lineTo(-3, -4.5);
        ctx.moveTo(9, -7);
        ctx.lineTo(3, -4.5);
        ctx.stroke();
      }
    }

    // Blush cheeks (always cute, super red when slapped!)
    ctx.fillStyle = opts.blush ? 'rgba(255, 48, 82, 0.78)' : 'rgba(255, 118, 152, 0.42)';
    ctx.beginPath();
    ctx.ellipse(-10.5, 3, opts.blush ? 4.4 : 3.1, opts.blush ? 2.8 : 2.1, 0, 0, Math.PI * 2);
    ctx.ellipse(10.5, 3, opts.blush ? 4.4 : 3.1, opts.blush ? 2.8 : 2.1, 0, 0, Math.PI * 2);
    ctx.fill();

    // Accessories
    if (accessory === 'sunglasses') {
      ctx.fillStyle = '#161922';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(-12, -6.5, 10, 6.5, 2);
      ctx.roundRect(2, -6.5, 10, 6.5, 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillRect(-2, -4.5, 4, 2);
    } else if (accessory === 'crown') {
      ctx.fillStyle = '#ffd43b';
      ctx.strokeStyle = '#9c6b00';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-10, -13);
      ctx.lineTo(-11, -24);
      ctx.lineTo(-4, -18);
      ctx.lineTo(0, -27);
      ctx.lineTo(4, -18);
      ctx.lineTo(11, -24);
      ctx.lineTo(10, -13);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (accessory === 'pirate') {
      ctx.fillStyle = '#22242c';
      ctx.strokeStyle = '#f8f9fa';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-16, -11);
      ctx.quadraticCurveTo(0, -28, 16, -11);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffd43b';
      ctx.beginPath();
      ctx.arc(0, -15, 2.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (accessory === 'goggles') {
      ctx.fillStyle = '#339af0';
      ctx.strokeStyle = '#e7f5ff';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.roundRect(-12, -13, 10, 6, 3);
      ctx.roundRect(2, -13, 10, 6, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#1864ab';
      ctx.fillRect(-2, -11, 4, 2.5);
    } else if (accessory === 'bow') {
      ctx.fillStyle = '#ff4f87';
      ctx.strokeStyle = '#a61e4d';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(-7, -15, 6, 4, -0.3, 0, Math.PI * 2);
      ctx.ellipse(7, -15, 6, 4, 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffd6e5';
      ctx.beginPath();
      ctx.arc(0, -15, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Dizzy dark sweat lines & spinning stars
    if (opts.dizzy) {
      ctx.strokeStyle = '#1b1d24';
      ctx.lineWidth = 2;
      [-10, -6, 6, 10].forEach((sx) => {
        ctx.beginPath();
        ctx.moveTo(sx, -20);
        ctx.lineTo(sx, -13);
        ctx.stroke();
      });
      const stAng = Date.now() * 0.008;
      for (let i = 0; i < 3; i += 1) {
        const a = stAng + (i * Math.PI * 2) / 3;
        ctx.fillStyle = '#ffd43b';
        ctx.beginPath();
        ctx.arc(Math.cos(a) * 14, -22 + Math.sin(a) * 4, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Golden aura
    if (opts.golden) {
      ctx.strokeStyle = 'rgba(255, 224, 102, 0.9)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(0, 0, 20 + Math.sin(Date.now() * 0.015) * 2.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }

  function renderAvatarPreview(canvas, cfg) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Cheerful water spotlight circle
    const grad = ctx.createRadialGradient(w / 2, h / 2, 12, w / 2, h / 2, w * 0.48);
    grad.addColorStop(0, '#38d9a9');
    grad.addColorStop(0.6, '#1098ad');
    grad.addColorStop(1, '#0b4f6c');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Orbiting fart theme preview puffs
    const theme = FART_THEMES[cfg.fart_color] || FART_THEMES.toxic;
    const t = Date.now() * 0.0025;
    for (let i = 0; i < 5; i += 1) {
      const ox = w * 0.25 + ((t * 20 + i * 24) % (w * 0.5)) * -0.4 + 28;
      const oy = h * 0.58 + Math.sin(t * 2 + i * 1.4) * 14;
      ctx.fillStyle = theme.colors[i % theme.colors.length];
      ctx.globalAlpha = 0.72;
      ctx.beginPath();
      ctx.arc(ox - 28, oy, 9 + (i % 3) * 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Mini orange tube
    ctx.fillStyle = '#ff6b35';
    ctx.strokeStyle = '#9c3610';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(w / 2, h * 0.68, 48, 22, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.save();
    ctx.translate(w / 2, h * 0.50);
    drawCharacter(ctx, cfg.avatar, cfg.accessory, 2.15, {});
    ctx.restore();
  }

  function drawRaft(ctx, raft) {
    ctx.save();
    ctx.translate(raft.x, raft.y);
    ctx.rotate(raft.angle);

    if (raft.respawnTimer > 0) {
      ctx.globalAlpha = 0.28;
    } else if (raft.invulnTimer > 0 && Math.floor(raft.invulnTimer * 14) % 2 === 0) {
      ctx.globalAlpha = 0.72;
    }

    // Water shadow
    ctx.fillStyle = 'rgba(4, 34, 48, 0.34)';
    ctx.beginPath();
    ctx.roundRect(-52, -39, 108, 86, 30);
    ctx.fill();

    // Outer chunky inflatable ring
    const isBlue = raft.team === 1;
    const outerCol = isBlue ? '#1c7ed6' : '#ff6b2b';
    const rimCol = isBlue ? '#74c0fc' : '#ffaa70';
    const innerCol = isBlue ? '#1864ab' : '#c94312';

    ctx.fillStyle = outerCol;
    ctx.strokeStyle = '#1d2129';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.roundRect(-52, -42, 104, 84, 28);
    ctx.fill();
    ctx.stroke();

    // Gloss highlight
    ctx.strokeStyle = rimCol;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.roundRect(-45, -35, 90, 70, 23);
    ctx.stroke();

    // White racing stripes + front arrow nose
    ctx.fillStyle = '#fff9f2';
    ctx.fillRect(-10, -40, 20, 12);
    ctx.fillRect(-10, 28, 20, 12);
    ctx.beginPath();
    ctx.moveTo(46, 0);
    ctx.lineTo(30, -10);
    ctx.lineTo(30, 10);
    ctx.closePath();
    ctx.fill();

    // Inner deck floor
    ctx.fillStyle = innerCol;
    ctx.beginPath();
    ctx.roundRect(-36, -26, 72, 52, 16);
    ctx.fill();

    // Seat cross bars
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-36, 0);
    ctx.lineTo(36, 0);
    ctx.moveTo(0, -26);
    ctx.lineTo(0, 26);
    ctx.stroke();

    ctx.restore();

    // HP bar above damaged raft
    if (raft.hp < raft.maxHp && raft.respawnTimer <= 0) {
      const bw = 64;
      const pct = Math.max(0, raft.hp / raft.maxHp);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(raft.x - bw / 2, raft.y - 62, bw, 7);
      ctx.fillStyle = pct > 0.45 ? '#51cf66' : '#ff6b6b';
      ctx.fillRect(raft.x - bw / 2 + 1, raft.y - 61, (bw - 2) * pct, 5);
    }
    if (raft.respawnTimer > 0) {
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 16px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(`💦 翻船復活 ${raft.respawnTimer.toFixed(1)}s`, raft.x, raft.y - 10);
    }
  }

  function renderWorld(canvas, world, localPlayerIds) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const cw = Math.max(320, Math.round(rect.width));
    const ch = Math.max(240, Math.round(rect.height));
    if (canvas.width !== cw * dpr || canvas.height !== ch * dpr) {
      canvas.width = cw * dpr;
      canvas.height = ch * dpr;
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);

    // Camera follows focus raft smoothly
    const focusRaft = world.rafts.reduce((best, r) => (r.x > best.x ? r : best), world.rafts[0]);
    const zoom = cw < 700 ? 0.68 : 0.92;
    const targetCamX = focusRaft.x + 150;
    const targetCamY = focusRaft.y;
    camX += (targetCamX - camX) * 0.1;
    camY += (targetCamY - camY) * 0.1;

    const sx = shakeMag ? (Math.random() - 0.5) * shakeMag : 0;
    const sy = shakeMag ? (Math.random() - 0.5) * shakeMag : 0;

    // Grass background
    ctx.fillStyle = '#2d8a4e';
    ctx.fillRect(0, 0, cw, ch);

    ctx.translate(cw * 0.5 + sx, ch * 0.5 + sy);
    ctx.scale(zoom, zoom);
    ctx.translate(-camX, -camY);

    const viewLeft = camX - (cw * 0.55) / zoom - 160;
    const viewRight = camX + (cw * 0.55) / zoom + 220;

    // Build river path polygon
    const step = 40;
    const xs = [];
    for (let x = Math.max(-120, Math.floor(viewLeft / step) * step); x <= Math.min(P.COURSE_END_X + 200, viewRight); x += step) {
      xs.push(x);
    }

    if (xs.length >= 2) {
      // Sandy shoreline border
      ctx.fillStyle = '#e7cf9a';
      ctx.beginPath();
      xs.forEach((x, i) => {
        const b = P.getRiverBounds(x);
        if (i === 0) ctx.moveTo(x, b.top - 22);
        else ctx.lineTo(x, b.top - 22);
      });
      for (let i = xs.length - 1; i >= 0; i -= 1) {
        const b = P.getRiverBounds(xs[i]);
        ctx.lineTo(xs[i], b.bottom + 22);
      }
      ctx.closePath();
      ctx.fill();

      // Main river water
      const waterGrad = ctx.createLinearGradient(0, -320, 0, 320);
      waterGrad.addColorStop(0, '#0a7fa6');
      waterGrad.addColorStop(0.5, '#19a7c7');
      waterGrad.addColorStop(1, '#0b7196');
      ctx.fillStyle = waterGrad;
      ctx.beginPath();
      xs.forEach((x, i) => {
        const b = P.getRiverBounds(x);
        if (i === 0) ctx.moveTo(x, b.top);
        else ctx.lineTo(x, b.top);
      });
      for (let i = xs.length - 1; i >= 0; i -= 1) {
        const b = P.getRiverBounds(xs[i]);
        ctx.lineTo(xs[i], b.bottom);
      }
      ctx.closePath();
      ctx.fill();

      // Stage 4 reverse waterfall tint + whitewater foam streaks
      const s4Left = Math.max(5280, viewLeft);
      const s4Right = Math.min(7000, viewRight);
      if (s4Right > s4Left) {
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
        for (let x = Math.floor(s4Left / 90) * 90; x < s4Right; x += 90) {
          const b = P.getRiverBounds(x);
          const off = ((world.t * 210) % 90);
          ctx.fillRect(x - off, b.top + 22, 48, 4);
          ctx.fillRect(x - off - 24, b.cy, 56, 5);
          ctx.fillRect(x - off, b.bottom - 26, 44, 4);
        }
        ctx.restore();
      }

      // Animated current chevrons
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 3;
      for (let x = Math.floor(Math.max(0, viewLeft) / 160) * 160; x < Math.min(P.COURSE_END_X, viewRight); x += 160) {
        const b = P.getRiverBounds(x);
        const cur = P.getCurrentVector(x, b.cy, world.t);
        const isRev = cur.speed < 0;
        const shift = ((world.t * (isRev ? -130 : 75)) % 160 + 160) % 160;
        const cx = x + shift - 80;
        const cb = P.getRiverBounds(cx);
        ctx.strokeStyle = isRev ? 'rgba(255, 235, 160, 0.55)' : 'rgba(255,255,255,0.25)';
        const dir = isRev ? -1 : 1;
        [-cb.hw * 0.45, cb.hw * 0.45].forEach((oy) => {
          ctx.beginPath();
          ctx.moveTo(cx - 10 * dir, cb.cy + oy - 10);
          ctx.lineTo(cx + 8 * dir, cb.cy + oy);
          ctx.lineTo(cx - 10 * dir, cb.cy + oy + 10);
          ctx.stroke();
        });
      }

      // Lush trees on banks (deterministic by x)
      for (let tx = Math.floor(Math.max(0, viewLeft) / 170) * 170; tx < viewRight; tx += 170) {
        const b = P.getRiverBounds(tx);
        const jitter = ((tx * 37) % 50) - 25;
        [b.top - 72 - Math.abs(jitter * 0.6), b.bottom + 72 + Math.abs(jitter * 0.6)].forEach((ty, idx) => {
          ctx.fillStyle = 'rgba(0,0,0,0.18)';
          ctx.beginPath();
          ctx.arc(tx + jitter + 5, ty + 6, 26, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = idx % 2 === 0 ? '#1f6f3b' : '#268046';
          ctx.beginPath();
          ctx.arc(tx + jitter, ty, 26, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#40c057';
          ctx.beginPath();
          ctx.arc(tx + jitter - 7, ty - 7, 11, 0, Math.PI * 2);
          ctx.fill();
        });
      }
    }

    // Checkpoints
    for (const cp of P.CHECKPOINTS) {
      if (cp.idx === 0 || cp.x < viewLeft - 80 || cp.x > viewRight + 80) continue;
      const b = P.getRiverBounds(cp.x);
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 4;
      ctx.setLineDash([12, 10]);
      ctx.beginPath();
      ctx.moveTo(cp.x, b.top);
      ctx.lineTo(cp.x, b.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      // Flag pill
      ctx.fillStyle = '#1b1d24';
      ctx.beginPath();
      ctx.roundRect(cp.x - 52, b.top - 48, 104, 26, 12);
      ctx.fill();
      ctx.fillStyle = '#ffd43b';
      ctx.font = 'bold 12px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(`🏁 CP ${cp.idx}`, cp.x, b.top - 31);
      ctx.restore();
    }

    // Finish line checkered strip
    if (P.FINISH_X > viewLeft - 100 && P.FINISH_X < viewRight + 100) {
      const fb = P.getRiverBounds(P.FINISH_X);
      const sq = 22;
      for (let y = fb.top; y < fb.bottom; y += sq) {
        for (let col = 0; col < 2; col += 1) {
          const isW = (Math.floor((y - fb.top) / sq) + col) % 2 === 0;
          ctx.fillStyle = isW ? '#ffffff' : '#1b1d24';
          ctx.fillRect(P.FINISH_X + col * sq, y, sq, Math.min(sq, fb.bottom - y));
        }
      }
      ctx.fillStyle = '#ff6b2b';
      ctx.font = '900 26px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('🏆 FINISH 終點！', P.FINISH_X + 22, fb.top - 22);
    }

    // Whirlpools
    for (const wp of world.course.whirlpools) {
      if (wp.x < viewLeft - 120 || wp.x > viewRight + 120) continue;
      ctx.save();
      ctx.translate(wp.x, wp.y);
      ctx.rotate(world.t * (wp.spin >= 0 ? 2.4 : -2.4));
      for (let ring = 0; ring < 3; ring += 1) {
        ctx.strokeStyle = `rgba(210, 245, 255, ${0.55 - ring * 0.14})`;
        ctx.lineWidth = 4 - ring;
        ctx.beginPath();
        ctx.arc(0, 0, wp.r * (0.3 + ring * 0.28), 0, Math.PI * 1.45);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(4, 42, 62, 0.55)';
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Stage 1 guide buoys
    for (const bu of world.course.buoys) {
      if (bu.x < viewLeft - 40 || bu.x > viewRight + 40) continue;
      ctx.fillStyle = '#ff6b6b';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(bu.x, bu.y, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Static rocks
    for (const rk of world.course.rocks) {
      if (rk.x < viewLeft - 60 || rk.x > viewRight + 60) continue;
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.beginPath();
      ctx.arc(rk.x + 5, rk.y + 6, rk.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#6c757d';
      ctx.strokeStyle = '#343a40';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(rk.x, rk.y, rk.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#adb5bd';
      ctx.beginPath();
      ctx.arc(rk.x - rk.r * 0.28, rk.y - rk.r * 0.28, rk.r * 0.35, 0, Math.PI * 2);
      ctx.fill();
    }

    // Moving logs
    for (const lg of world.course.logs) {
      if (lg.x < viewLeft - 100 || lg.x > viewRight + 100) continue;
      const pos = P.getLogPos(lg, world.t);
      ctx.fillStyle = 'rgba(0,0,0,0.24)';
      ctx.beginPath();
      ctx.roundRect(pos.x - lg.w * 0.5 + 4, pos.y - lg.len * 0.5 + 5, lg.w, lg.len, 10);
      ctx.fill();
      ctx.fillStyle = '#8d5524';
      ctx.strokeStyle = '#4a2b0e';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(pos.x - lg.w * 0.5, pos.y - lg.len * 0.5, lg.w, lg.len, 10);
      ctx.fill();
      ctx.stroke();
    }

    // Rotating wooden windmills
    for (const wm of world.course.windmills) {
      if (wm.x < viewLeft - 180 || wm.x > viewRight + 180) continue;
      ctx.save();
      ctx.translate(wm.x, wm.y);
      ctx.rotate(world.t * wm.spd + wm.phase);
      ctx.fillStyle = '#a46b39';
      ctx.strokeStyle = '#4a2b0e';
      ctx.lineWidth = 3;
      for (let i = 0; i < 2; i += 1) {
        ctx.save();
        ctx.rotate(i * Math.PI * 0.5);
        ctx.beginPath();
        ctx.roundRect(-wm.bladeLen, -wm.bladeW * 0.5, wm.bladeLen * 2, wm.bladeW, 8);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = '#ffd43b';
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Swinging iron hammers
    for (const p of world.course.pendulums) {
      if (p.x < viewLeft - 240 || p.x > viewRight + 240) continue;
      const bob = P.getPendulumBob(p, world.t);
      ctx.strokeStyle = '#495057';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(p.x, p.pivotY);
      ctx.lineTo(bob.x, bob.y);
      ctx.stroke();
      ctx.fillStyle = '#2b2d38';
      ctx.strokeStyle = '#adb5bd';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(bob.x, bob.y, p.bobR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Spikes accent
      ctx.fillStyle = '#ff6b6b';
      ctx.beginPath();
      ctx.arc(bob.x, bob.y, 8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Opening/closing spike gates
    for (const g of world.course.spikeGates) {
      if (g.x < viewLeft - 80 || g.x > viewRight + 80) continue;
      const b = P.getRiverBounds(g.x);
      const gap = P.getSpikeGateOpenGap(g, world.t);
      const topEnd = b.cy - gap;
      const botStart = b.cy + gap;

      const drawGateBar = (y1, y2) => {
        if (y2 <= y1) return;
        ctx.fillStyle = '#343a40';
        ctx.fillRect(g.x - 16, y1, 32, y2 - y1);
        ctx.fillStyle = '#ff595e';
        for (let sy = y1; sy < y2; sy += 20) {
          ctx.beginPath();
          ctx.moveTo(g.x - 16, sy);
          ctx.lineTo(g.x - 28, sy + 10);
          ctx.lineTo(g.x - 16, sy + 20);
          ctx.moveTo(g.x + 16, sy);
          ctx.lineTo(g.x + 28, sy + 10);
          ctx.lineTo(g.x + 16, sy + 20);
          ctx.fill();
        }
      };
      drawGateBar(b.top, topEnd);
      drawGateBar(botStart, b.bottom);
    }

    // Pickups (🥫 Baked Beans / 🥤 Soda)
    for (const pk of world.pickups) {
      if (!pk.active || pk.x < viewLeft - 50 || pk.x > viewRight + 50) continue;
      const bob = Math.sin(world.t * 4 + pk.x * 0.01) * 4;
      ctx.save();
      ctx.translate(pk.x, pk.y + bob);
      // Glow halo
      ctx.fillStyle = pk.kind === 'beans' ? 'rgba(255, 212, 59, 0.35)' : 'rgba(116, 192, 252, 0.38)';
      ctx.beginPath();
      ctx.arc(0, 0, 24, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = pk.kind === 'beans' ? '#f08c00' : '#1c7ed6';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 17, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.font = '18px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pk.kind === 'beans' ? '🥫' : '🥤', 0, 1);
      ctx.restore();
    }

    // Fart cloud particles (underneath characters slightly)
    for (const pt of particles) {
      const p01 = pt.life / pt.maxLife;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - p01 * p01);
      ctx.translate(pt.x, pt.y);
      ctx.rotate(pt.rot);
      ctx.fillStyle = pt.color;
      if (pt.shape === 'coin') {
        ctx.strokeStyle = '#9c6b00';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, 0, pt.r * 0.65, pt.r * 0.45, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (pt.shape === 'star' || pt.shape === 'snow') {
        ctx.beginPath();
        for (let k = 0; k < 5; k += 1) {
          const a = (k * Math.PI * 2) / 5;
          ctx.lineTo(Math.cos(a) * pt.r, Math.sin(a) * pt.r);
          ctx.lineTo(Math.cos(a + 0.62) * pt.r * 0.42, Math.sin(a + 0.62) * pt.r * 0.42);
        }
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, pt.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Rafts & Characters
    for (const raft of world.rafts) {
      drawRaft(ctx, raft);
    }

    for (const pl of world.players) {
      const raft = world.rafts.find((r) => r.team === pl.team);
      if (!raft || raft.respawnTimer > 0) continue;
      const seat = P.getSeatWorld(raft, pl.seat);
      const isLocal = localPlayerIds.includes(pl.id);
      const arrowCol = SEAT_COLORS[pl.seat % SEAT_COLORS.length];

      // Aiming arrow (shows fart blast direction; thrust pushes OPPOSITE!)
      ctx.save();
      ctx.translate(seat.x, seat.y);
      ctx.rotate(pl.aim);
      const len = 34 + (pl.charging ? pl.charge * 30 : 0);
      ctx.strokeStyle = isLocal ? '#ffffff' : arrowCol;
      ctx.fillStyle = isLocal ? '#ffe066' : arrowCol;
      ctx.lineWidth = isLocal ? 4 : 3;
      ctx.beginPath();
      ctx.moveTo(16, 0);
      ctx.lineTo(len, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(len + 10, 0);
      ctx.lineTo(len - 3, -7);
      ctx.lineTo(len - 3, 7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Charge arc ring
      if (pl.charging && pl.charge > 0.04) {
        ctx.strokeStyle = pl.charge > 0.8 ? '#ff595e' : '#ffe066';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(seat.x, seat.y, 23, -Math.PI * 0.5, -Math.PI * 0.5 + pl.charge * Math.PI * 2);
        ctx.stroke();
      }

      // Draw animal avatar
      ctx.save();
      ctx.translate(seat.x, seat.y);
      drawCharacter(ctx, pl.avatar, pl.accessory, 0.92, {
        dizzy: pl.dizzyTimer > 0,
        blush: pl.blushTimer > 0,
        golden: pl.goldenTimer > 0,
      });

      // Nickname pill
      ctx.font = 'bold 11px system-ui';
      ctx.textAlign = 'center';
      const tagW = Math.max(40, ctx.measureText(pl.name).width + 12);
      ctx.fillStyle = isLocal ? 'rgba(255, 196, 0, 0.92)' : 'rgba(15, 23, 42, 0.72)';
      ctx.beginPath();
      ctx.roundRect(-tagW / 2, -37, tagW, 16, 6);
      ctx.fill();
      ctx.fillStyle = isLocal ? '#1b1d24' : '#ffffff';
      ctx.fillText(pl.name, 0, -25);

      // Individual Gas Meter mini bar
      const gw = 34;
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(-gw / 2, 19, gw, 5);
      ctx.fillStyle = pl.goldenTimer > 0 ? '#ffd43b' : (pl.gas < 20 ? '#ff6b6b' : '#51cf66');
      ctx.fillRect(-gw / 2 + 1, 20, ((gw - 2) * pl.gas) / 100, 3);

      // Floating quick-chat speech bubble
      if (pl.chatText && pl.chatTimer > 0) {
        ctx.font = 'bold 12px system-ui';
        const bw = ctx.measureText(pl.chatText).width + 18;
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#1b1d24';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(-bw / 2, -66, bw, 24, 10);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#1b1d24';
        ctx.fillText(pl.chatText, 0, -50);
      }

      ctx.restore();
    }

    // Fireworks confetti
    for (const c of confetti) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - c.life / c.maxLife);
      ctx.translate(c.x, c.y);
      ctx.rotate(c.rot);
      ctx.fillStyle = c.color;
      ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
      ctx.restore();
    }

    ctx.restore();
  }

  return {
    AVATARS,
    ACCESSORIES,
    FART_THEMES,
    renderAvatarPreview,
    renderWorld,
    spawnFartBurst,
    spawnSplash,
    spawnSlapBurst,
    spawnFireworks,
    stepParticles,
    resetEffects,
    addShake,
  };
})();
