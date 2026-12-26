import { useEffect } from 'react';
import { MinimapSnapshot, useGameStore } from '../store/gameStore';
import { Minimap } from './Minimap';

interface HudOverlayProps {
  minimapRef: React.MutableRefObject<MinimapSnapshot | null>;
  onToggleMode: () => void;
  onSummonRR: () => void;
  onTriggerCrime: () => void;
  onRespawn: () => void;
  onResetCar: () => void;
  onHorn: () => void;
  onToggleMute: () => void;
  onTouchInput: (patch: { throttle?: number; steer?: number; handbrake?: boolean; nitro?: boolean }) => void;
}

export function HudOverlay({
  minimapRef,
  onToggleMode,
  onSummonRR,
  onTriggerCrime,
  onRespawn,
  onResetCar,
  onHorn,
  onToggleMute,
  onTouchInput,
}: HudOverlayProps) {
  const mode = useGameStore((s) => s.mode);
  const vehicleLabel = useGameStore((s) => s.vehicleLabel);
  const speedKmh = useGameStore((s) => s.speedKmh);
  const gear = useGameStore((s) => s.gear);
  const rpm = useGameStore((s) => s.rpm);
  const nitro = useGameStore((s) => s.nitro);
  const durability = useGameStore((s) => s.durability);
  const isDrifting = useGameStore((s) => s.isDrifting);
  const streetName = useGameStore((s) => s.streetName);
  const streetEn = useGameStore((s) => s.streetEn);
  const lightingPreset = useGameStore((s) => s.lightingPreset);
  const rainEnabled = useGameStore((s) => s.rainEnabled);
  const quality = useGameStore((s) => s.quality);
  const muted = useGameStore((s) => s.muted);
  const fps = useGameStore((s) => s.fps);
  const toast = useGameStore((s) => s.toast);
  const interactPrompt = useGameStore((s) => s.interactPrompt);
  const witnessAlert = useGameStore((s) => s.witnessAlert);
  const wantedStars = useGameStore((s) => s.wantedStars);
  const wantedSpotted = useGameStore((s) => s.wantedSpotted);
  const evadeProgress = useGameStore((s) => s.evadeProgress);
  const bustProgress = useGameStore((s) => s.bustProgress);
  const gameOverState = useGameStore((s) => s.gameOverState);
  const lastFine = useGameStore((s) => s.lastFine);
  const paintName = useGameStore((s) => s.paintName);
  const cash = useGameStore((s) => s.cash);
  const trafficCount = useGameStore((s) => s.trafficCount);
  const pedCount = useGameStore((s) => s.pedCount);
  const helpOpen = useGameStore((s) => s.helpOpen);
  const glbLoaded = useGameStore((s) => s.rollsRoyceGlbLoaded);

  const setLightingPreset = useGameStore((s) => s.setLightingPreset);
  const setRainEnabled = useGameStore((s) => s.setRainEnabled);
  const setQuality = useGameStore((s) => s.setQuality);
  const setHelpOpen = useGameStore((s) => s.setHelpOpen);
  const clearToast = useGameStore((s) => s.clearToast);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(clearToast, 3600);
    return () => clearTimeout(t);
  }, [toast, clearToast]);

  return (
    <div className="nb-hud">
      {/* Top Bar */}
      <header className="nb-topbar">
        <div className="nb-top-left">
          <a href="/" className="nb-back-btn">← 返回主站</a>
          <div className="nb-brand">
            <span className="nb-brand-main">VICTORIA HARBOUR</span>
            <span className="nb-brand-sub">维港豪车 · 阶段 4</span>
          </div>
          <div className="nb-district-pill">
            <span className="nb-district-cn">{streetName}</span>
            <span className="nb-district-en">{streetEn}</span>
          </div>
        </div>

        <div className="nb-top-right">
          <div className="nb-mood-group" role="group" aria-label="维港光影预设">
            <button type="button" className={lightingPreset === 'bluehour' ? 'active' : ''} onClick={() => setLightingPreset('bluehour')}>蓝调夜景</button>
            <button type="button" className={lightingPreset === 'sunset' ? 'active' : ''} onClick={() => setLightingPreset('sunset')}>金紫黄昏</button>
            <button type="button" className={lightingPreset === 'day' ? 'active' : ''} onClick={() => setLightingPreset('day')}>晴朗午后</button>
          </div>
          <button type="button" className={`nb-icon-btn${rainEnabled ? ' nb-btn-active' : ''}`} onClick={() => setRainEnabled(!rainEnabled)}>
            {rainEnabled ? '停雨' : '夜雨'}
          </button>
          <button type="button" className={`nb-icon-btn${quality === 'ultra' ? ' nb-btn-gold' : ''}`} onClick={() => setQuality(quality === 'balanced' ? 'ultra' : 'balanced')}>
            {quality === 'ultra' ? '极致写实' : '均衡流畅'}
          </button>
          <div className="nb-stat-chip nb-num">{fps} FPS</div>
          <button type="button" className="nb-icon-btn" onClick={onToggleMute}>{muted ? '静音' : '音效'}</button>
          <button type="button" className="nb-icon-btn" onClick={() => setHelpOpen(!helpOpen)}>键位</button>
        </div>
      </header>

      {/* Center Toast Banner */}
      {toast && (
        <div key={toast.id} className={`nb-toast nb-toast-${toast.accent ?? 'gold'}`}>
          <div className="nb-toast-title">{toast.title}</div>
          {toast.subtitle && <div className="nb-toast-sub">{toast.subtitle}</div>}
        </div>
      )}

      {/* 5-Star HKPF Wanted Bar */}
      {wantedStars > 0 && (
        <div className={`nb-wanted-bar${wantedSpotted ? ' spotted' : ' evading'}`}>
          <div className="nb-wanted-stars">
            {[1, 2, 3, 4, 5].map((idx) => (
              <span key={idx} className={idx <= wantedStars ? 'lit' : ''}>★</span>
            ))}
          </div>
          <div className="nb-wanted-label">
            {wantedSpotted ? '香港警队追缉中' : `脱离视野中… ${evadeProgress}%`}
          </div>
          {!wantedSpotted && (
            <div className="nb-evade-track"><div style={{ width: `${evadeProgress}%` }} /></div>
          )}
          {bustProgress > 4 && (
            <div className="nb-bust-warn">
              <span>正在拘捕！立即加速脱离</span>
              <div className="nb-evade-track"><div className="nb-bust-fill" style={{ width: `${bustProgress}%` }} /></div>
            </div>
          )}
        </div>
      )}

      {/* Witness Red Alert Ring Bar */}
      {witnessAlert.active && (
        <div className="nb-witness-bar">
          <span>目击者正在报警！</span>
          <div className="nb-witness-track"><div style={{ width: `${witnessAlert.progress}%` }} /></div>
        </div>
      )}

      {/* Right Concierge Panel */}
      <aside className="nb-car-panel">
        <div className="nb-panel-label">座驾状态 · {glbLoaded ? 'GLB 精模' : 'PBR 参模'}</div>
        <div className="nb-active-car">{mode === 'on_foot' ? '步行漫游中' : vehicleLabel}</div>
        <div className="nb-paint-sub">{paintName} · ${cash.toLocaleString('en-US')}</div>
        <div className="nb-meta-row">
          <span>车流 {trafficCount}</span>
          <span>行人 {pedCount}</span>
          <span>靠左行驶</span>
        </div>
        <div className="nb-quick-stack">
          <button type="button" className="nb-btn-primary" onClick={onToggleMode}>
            {mode === 'driving' ? '下车步行 (F)' : '返回上车 (F)'}
          </button>
          <button type="button" onClick={onSummonRR}>召唤劳斯莱斯幻影</button>
          <button type="button" className="nb-btn-danger" onClick={onTriggerCrime}>
            触发通缉 (+1★)
          </button>
          <div className="nb-quick-actions">
            <button type="button" onClick={onResetCar}>扶正 (R)</button>
            <button type="button" onClick={onHorn}>喇叭/叮叮 (H)</button>
          </div>
        </div>
      </aside>

      {/* Fullscreen BUSTED / WASTED Overlay */}
      {gameOverState && (
        <div className="nb-gameover">
          <div className="nb-gameover-box">
            <div className="nb-gameover-title">
              {gameOverState === 'busted' ? 'BUSTED' : 'WASTED'}
            </div>
            <div className="nb-gameover-sub">
              {gameOverState === 'busted' ? '已遭香港警队拦截拘捕' : '座驾重度受损无法继续行驶'}
            </div>
            <div className="nb-gameover-fine">
              罚款 / 拖车维修费：-${lastFine.toLocaleString('en-US')}
            </div>
            <button type="button" className="nb-gameover-btn" onClick={onRespawn}>
              立即重返中环干诺道中
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Help Card */}
      {helpOpen && (
        <div className="nb-help-card">
          <h4>维多利亚港 · 驾驶与步行指南</h4>
          <div className="nb-key-grid">
            <kbd>W / S</kbd><span>前进 / 倒车刹车</span>
            <kbd>A / D</kbd><span>随速转向 / 左右走动</span>
            <kbd>F</kbd><span>推门下车步行 / 接管红的巴士</span>
            <kbd>Shift</kbd><span>氮气加速 / 冲刺奔跑</span>
            <kbd>Space</kbd><span>手刹漂移 / 跳跃</span>
            <kbd>C</kbd><span>切换镜头（追尾/远景/引擎盖）</span>
            <kbd>鼠标拖拽</kbd><span>360° 环绕欣赏维港与幻影</span>
            <kbd>H</kbd><span>鸣笛 / 叮叮电车铜铃</span>
            <kbd>R</kbd><span>扶正复位车辆</span>
          </div>
          <p className="nb-help-tip">
            本页面自动热加载 Colab 资产：将 <b>rolls_royce_phantom.glb</b> 放入 <code>frontend/games/neon-bay/models/</code> 刷新即生效！
          </p>
        </div>
      )}

      {/* Bottom Center [F] Interact Prompt */}
      {interactPrompt && (
        <button type="button" className="nb-interact-pill" onClick={onToggleMode}>
          {interactPrompt}
        </button>
      )}

      {/* Bottom Left Hong Kong Central GPS Minimap */}
      <Minimap targetRef={minimapRef} />

      {/* Bottom Right Luxury Speedometer */}
      <section className="nb-speedo">
        <div className="nb-badges">
          {mode === 'on_foot' && <span className="nb-badge nb-badge-cyan">ON FOOT</span>}
          {isDrifting && <span className="nb-badge nb-badge-gold">DRIFT</span>}
          {rainEnabled && <span className="nb-badge nb-badge-cyan">WET 0.68x</span>}
        </div>
        <div className="nb-speed-row">
          <span className="nb-gear nb-num">{gear}</span>
          <div className="nb-speed-val nb-num">{speedKmh}</div>
          <span className="nb-speed-unit">KM/H</span>
        </div>
        <div className="nb-bar-track">
          <div className="nb-bar-rpm" style={{ width: `${Math.round(rpm * 100)}%` }} />
        </div>
        <div className="nb-sub-bars">
          <div className="nb-mini-bar">
            <span>TORQUE</span>
            <div className="nb-mini-track"><div className="nb-mini-fill nb-fill-gold" style={{ width: `${nitro}%` }} /></div>
          </div>
          <div className="nb-mini-bar">
            <span>BODY</span>
            <div className="nb-mini-track"><div className="nb-mini-fill nb-fill-green" style={{ width: `${durability}%` }} /></div>
          </div>
        </div>
      </section>

      {/* Mobile Touch Controls */}
      <div className="nb-touch">
        <div className="nb-touch-left">
          <button type="button" onPointerDown={() => onTouchInput({ steer: -1 })} onPointerUp={() => onTouchInput({ steer: 0 })} onPointerCancel={() => onTouchInput({ steer: 0 })}>◀</button>
          <button type="button" onPointerDown={() => onTouchInput({ steer: 1 })} onPointerUp={() => onTouchInput({ steer: 0 })} onPointerCancel={() => onTouchInput({ steer: 0 })}>▶</button>
        </div>
        <div className="nb-touch-right">
          <button type="button" className="nb-touch-f" onClick={onToggleMode}>F</button>
          <button type="button" className="nb-touch-drift" onPointerDown={() => onTouchInput({ handbrake: true })} onPointerUp={() => onTouchInput({ handbrake: false })} onPointerCancel={() => onTouchInput({ handbrake: false })}>刹</button>
          <button type="button" className="nb-touch-gas" onPointerDown={() => onTouchInput({ throttle: 1 })} onPointerUp={() => onTouchInput({ throttle: 0 })} onPointerCancel={() => onTouchInput({ throttle: 0 })}>油</button>
        </div>
      </div>
    </div>
  );
}
