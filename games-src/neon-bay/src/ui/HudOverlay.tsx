import { useEffect, useState } from 'react';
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
  const [settingsOpen, setSettingsOpen] = useState(false);

  const mode = useGameStore((s) => s.mode);
  const vehicleLabel = useGameStore((s) => s.vehicleLabel);
  const speedKmh = useGameStore((s) => s.speedKmh);
  const gear = useGameStore((s) => s.gear);
  const rpm = useGameStore((s) => s.rpm);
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
  const cash = useGameStore((s) => s.cash);
  const trafficCount = useGameStore((s) => s.trafficCount);
  const pedCount = useGameStore((s) => s.pedCount);
  const glbLoaded = useGameStore((s) => s.rollsRoyceGlbLoaded);

  const setLightingPreset = useGameStore((s) => s.setLightingPreset);
  const setRainEnabled = useGameStore((s) => s.setRainEnabled);
  const setQuality = useGameStore((s) => s.setQuality);
  const clearToast = useGameStore((s) => s.clearToast);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(clearToast, 3400);
    return () => clearTimeout(t);
  }, [toast, clearToast]);

  return (
    <div className="nb-hud">
      {/* Ultra-Minimal Top Bar: 95% screen belongs to Victoria Harbour & Rolls-Royce! */}
      <header className="nb-topbar-min">
        <div className="nb-min-left">
          <a href="/" className="nb-min-pill">← 返回</a>
          <div className="nb-street-tag">
            <span>{streetName}</span>
            <small>{streetEn}</small>
          </div>
        </div>

        <div className="nb-min-right">
          {wantedStars > 0 && (
            <div className={`nb-wanted-inline${wantedSpotted ? ' spotted' : ' evading'}`}>
              <div className="nb-wanted-stars">
                {[1, 2, 3, 4, 5].map((i) => (
                  <span key={i} className={i <= wantedStars ? 'lit' : ''}>★</span>
                ))}
              </div>
              {!wantedSpotted && (
                <div className="nb-evade-track"><div style={{ width: `${evadeProgress}%` }} /></div>
              )}
              {bustProgress > 4 && (
                <div className="nb-bust-warn">正在拘捕…</div>
              )}
            </div>
          )}

          <button
            type="button"
            className={`nb-min-pill nb-gear-btn${settingsOpen ? ' open' : ''}`}
            onClick={() => setSettingsOpen((v) => !v)}
            aria-expanded={settingsOpen}
          >
            ⚙ 场景设置
          </button>
        </div>
      </header>

      {/* Collapsible Floating Glass Settings & Actions Drawer */}
      {settingsOpen && (
        <aside className="nb-settings-drawer">
          <div className="nb-drawer-head">
            <span>维港豪车 · 控制台</span>
            <small className="nb-num">{fps} FPS · {glbLoaded ? 'GLB 精模' : 'PBR 参模'}</small>
          </div>

          <div className="nb-sec-label">光影预设</div>
          <div className="nb-seg">
            <button type="button" className={lightingPreset === 'bluehour' ? 'active' : ''} onClick={() => setLightingPreset('bluehour')}>蓝调夜景</button>
            <button type="button" className={lightingPreset === 'sunset' ? 'active' : ''} onClick={() => setLightingPreset('sunset')}>金紫黄昏</button>
            <button type="button" className={lightingPreset === 'day' ? 'active' : ''} onClick={() => setLightingPreset('day')}>晴朗午后</button>
          </div>

          <div className="nb-row-2">
            <button type="button" className={rainEnabled ? 'active' : ''} onClick={() => setRainEnabled(!rainEnabled)}>
              {rainEnabled ? '停雨' : '开启夜雨'}
            </button>
            <button type="button" className={quality === 'ultra' ? 'active' : ''} onClick={() => setQuality(quality === 'balanced' ? 'ultra' : 'balanced')}>
              {quality === 'ultra' ? '极致画质' : '均衡流畅'}
            </button>
          </div>

          <div className="nb-sec-label">载具与玩法（车流 {trafficCount} · 行人 {pedCount}）</div>
          <div className="nb-active-info">{mode === 'on_foot' ? '步行漫游中' : vehicleLabel} · ${cash.toLocaleString('en-US')}</div>

          <div className="nb-drawer-actions">
            <button type="button" className="primary" onClick={() => { onToggleMode(); setSettingsOpen(false); }}>
              {mode === 'driving' ? '下车步行 (F)' : '返回驾驶 (F)'}
            </button>
            <button type="button" onClick={() => { onSummonRR(); setSettingsOpen(false); }}>召唤劳斯莱斯幻影</button>
            <button type="button" className="danger" onClick={() => { onTriggerCrime(); setSettingsOpen(false); }}>触发通缉 (+1★)</button>
            <div className="nb-row-2">
              <button type="button" onClick={onResetCar}>扶正 (R)</button>
              <button type="button" onClick={onHorn}>喇叭 (H)</button>
            </div>
            <button type="button" onClick={onToggleMute}>{muted ? '开启音效 (M)' : '静音 (M)'}</button>
          </div>

          <p className="nb-drawer-tip">
            按键：<code>WASD</code> 移动/驾驶 · <code>Shift</code> 加速/冲刺 · <code>Space</code> 漂移/跳跃 · <code>F</code> 上下车/抢车 · <code>拖拽</code> 环绕视角
          </p>
        </aside>
      )}

      {/* Subtle Transient Toast */}
      {toast && (
        <div key={toast.id} className={`nb-toast nb-toast-${toast.accent ?? 'gold'}`}>
          <div className="nb-toast-title">{toast.title}</div>
          {toast.subtitle && <div className="nb-toast-sub">{toast.subtitle}</div>}
        </div>
      )}

      {/* Witness Bar */}
      {witnessAlert.active && (
        <div className="nb-witness-bar">
          <span>目击者正在报警！</span>
          <div className="nb-witness-track"><div style={{ width: `${witnessAlert.progress}%` }} /></div>
        </div>
      )}

      {/* Fullscreen BUSTED / WASTED Overlay */}
      {gameOverState && (
        <div className="nb-gameover">
          <div className="nb-gameover-box">
            <div className="nb-gameover-title">{gameOverState === 'busted' ? 'BUSTED' : 'WASTED'}</div>
            <div className="nb-gameover-sub">{gameOverState === 'busted' ? '已遭香港警队拦截拘捕' : '座驾重度受损无法继续行驶'}</div>
            <div className="nb-gameover-fine">罚款 / 拖车维修费：-${lastFine.toLocaleString('en-US')}</div>
            <button type="button" className="nb-gameover-btn" onClick={onRespawn}>立即重返中环干诺道中</button>
          </div>
        </div>
      )}

      {/* Bottom Center [F] Interact Prompt */}
      {interactPrompt && (
        <button type="button" className="nb-interact-pill" onClick={onToggleMode}>{interactPrompt}</button>
      )}

      {/* Bottom Left Compact Circular GPS Minimap */}
      <Minimap targetRef={minimapRef} />

      {/* Bottom Right Ultra-Minimal Floating Digital Speedometer */}
      <section className="nb-speedo-min">
        <div className="nb-badges-min">
          {mode === 'on_foot' && <span className="nb-badge nb-badge-cyan">ON FOOT</span>}
          {isDrifting && <span className="nb-badge nb-badge-gold">DRIFT</span>}
          {rainEnabled && <span className="nb-badge nb-badge-cyan">WET</span>}
          {durability < 90 && <span className="nb-badge nb-badge-gold">{durability}%</span>}
        </div>
        <div className="nb-speed-row">
          <span className="nb-gear nb-num">{gear}</span>
          <div className="nb-speed-val nb-num">{speedKmh}</div>
          <span className="nb-speed-unit">KM/H</span>
        </div>
        <div className="nb-bar-track"><div className="nb-bar-rpm" style={{ width: `${Math.round(rpm * 100)}%` }} /></div>
      </section>

      {/* Mobile Touch Controls: STRICTLY coarse touch devices ONLY (NEVER on desktop!) */}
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
