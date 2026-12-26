import { useEffect } from 'react';
import {
  MinimapSnapshot,
  useGameStore,
  VehiclePresetId,
  WeatherMode,
} from '../store/gameStore';
import { CAR_PRESETS, PAINT_SWATCHES } from '../world/cityConfig';
import { Minimap } from './Minimap';

interface HudOverlayProps {
  minimapRef: React.MutableRefObject<MinimapSnapshot | null>;
  onSwitchCar: (preset: VehiclePresetId) => void;
  onSetColor: (color: string) => void;
  onResetCar: () => void;
  onHorn: () => void;
  onToggleMute: () => void;
  onTouchInput: (patch: { throttle?: number; steer?: number; handbrake?: boolean; nitro?: boolean }) => void;
}

const CAR_LIST: VehiclePresetId[] = ['supercar', 'muscle', 'police', 'suv', 'taxi'];

function fmtClock(h: number): string {
  const hr = Math.floor(h) % 24;
  const mn = Math.floor((h - Math.floor(h)) * 60);
  return `${String(hr).padStart(2, '0')}:${String(mn).padStart(2, '0')}`;
}

export function HudOverlay({
  minimapRef,
  onSwitchCar,
  onSetColor,
  onResetCar,
  onHorn,
  onToggleMute,
  onTouchInput,
}: HudOverlayProps) {
  const speedKmh = useGameStore((s) => s.speedKmh);
  const gear = useGameStore((s) => s.gear);
  const rpm = useGameStore((s) => s.rpm);
  const nitro = useGameStore((s) => s.nitro);
  const durability = useGameStore((s) => s.durability);
  const isDrifting = useGameStore((s) => s.isDrifting);
  const isAirborne = useGameStore((s) => s.isAirborne);
  const cash = useGameStore((s) => s.cash);
  const district = useGameStore((s) => s.district);
  const districtEn = useGameStore((s) => s.districtEn);
  const timeOfDay = useGameStore((s) => s.timeOfDay);
  const weather = useGameStore((s) => s.weather);
  const vehiclePreset = useGameStore((s) => s.vehiclePreset);
  const vehicleColor = useGameStore((s) => s.vehicleColor);
  const muted = useGameStore((s) => s.muted);
  const fps = useGameStore((s) => s.fps);
  const toast = useGameStore((s) => s.toast);
  const helpOpen = useGameStore((s) => s.helpOpen);
  const setWeather = useGameStore((s) => s.setWeather);
  const setTimeOfDay = useGameStore((s) => s.setTimeOfDay);
  const setAutoCycle = useGameStore((s) => s.setAutoCycle);
  const setHelpOpen = useGameStore((s) => s.setHelpOpen);
  const clearToast = useGameStore((s) => s.clearToast);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(clearToast, 3400);
    return () => clearTimeout(t);
  }, [toast, clearToast]);

  const setMood = (label: 'day' | 'sunset' | 'night' | 'rain') => {
    if (label === 'day') {
      setWeather('clear');
      setTimeOfDay(12.2);
      setAutoCycle(false);
    } else if (label === 'sunset') {
      setWeather('sunset');
      setTimeOfDay(18.6);
      setAutoCycle(false);
    } else if (label === 'night') {
      setWeather('clear');
      setTimeOfDay(23.5);
      setAutoCycle(false);
    } else {
      setWeather('rain' as WeatherMode);
      setTimeOfDay(22.2);
      setAutoCycle(false);
    }
  };

  return (
    <div className="nb-hud">
      {/* Top Bar */}
      <header className="nb-topbar">
        <div className="nb-top-left">
          <a href="/" className="nb-back-btn">← 返回主站</a>
          <div className="nb-brand">
            <span className="nb-brand-main">NEON BAY</span>
            <span className="nb-brand-sub">霓虹湾 · STAGE 2</span>
          </div>
          <div className="nb-district-pill">
            <span className="nb-district-cn">{district}</span>
            <span className="nb-district-en">{districtEn}</span>
          </div>
        </div>

        <div className="nb-top-right">
          <div className="nb-mood-group" role="group" aria-label="昼夜与天气">
            <button type="button" className={weather === 'clear' && timeOfDay > 7 && timeOfDay < 17 ? 'active' : ''} onClick={() => setMood('day')}>晴午</button>
            <button type="button" className={weather === 'sunset' ? 'active' : ''} onClick={() => setMood('sunset')}>晚霞</button>
            <button type="button" className={weather === 'clear' && (timeOfDay >= 20 || timeOfDay <= 5) ? 'active' : ''} onClick={() => setMood('night')}>霓虹夜</button>
            <button type="button" className={weather === 'rain' ? 'active' : ''} onClick={() => setMood('rain')}>夜雨</button>
          </div>
          <div className="nb-stat-chip nb-num">{fmtClock(timeOfDay)}</div>
          <div className="nb-stat-chip nb-cash nb-num">${cash.toLocaleString('en-US')}</div>
          <div className="nb-stat-chip nb-num">{fps} FPS</div>
          <button type="button" className="nb-icon-btn" onClick={onToggleMute} title="静音开关 (M)">
            {muted ? '静音' : '音效'}
          </button>
          <button type="button" className="nb-icon-btn" onClick={() => setHelpOpen(!helpOpen)} title="键位说明">
            键位
          </button>
        </div>
      </header>

      {/* Center Toast Banner */}
      {toast && (
        <div key={toast.id} className={`nb-toast nb-toast-${toast.accent ?? 'cyan'}`}>
          <div className="nb-toast-title">{toast.title}</div>
          {toast.subtitle && <div className="nb-toast-sub">{toast.subtitle}</div>}
        </div>
      )}

      {/* Right Car Switcher + Paint Swatches */}
      <aside className="nb-car-panel">
        <div className="nb-panel-label">载具切换 · RAPIER3D</div>
        <div className="nb-car-list">
          {CAR_LIST.map((id) => (
            <button
              key={id}
              type="button"
              className={`nb-car-btn${vehiclePreset === id ? ' active' : ''}`}
              onClick={() => onSwitchCar(id)}
            >
              <span>{CAR_PRESETS[id].name}</span>
              <small>{CAR_PRESETS[id].maxSpeedKmh}</small>
            </button>
          ))}
        </div>
        <div className="nb-swatches">
          {PAINT_SWATCHES.map((col) => (
            <button
              key={col}
              type="button"
              className={`nb-swatch${vehicleColor === col ? ' active' : ''}`}
              style={{ background: col }}
              onClick={() => onSetColor(col)}
              aria-label={`车漆 ${col}`}
            />
          ))}
        </div>
        <div className="nb-quick-actions">
          <button type="button" onClick={onResetCar}>扶正 (R)</button>
          <button type="button" onClick={onHorn}>喇叭 (H)</button>
        </div>
      </aside>

      {/* Collapsible Keybind Drawer */}
      {helpOpen && (
        <div className="nb-help-card">
          <h4>驾驶与物理控制指南</h4>
          <div className="nb-key-grid">
            <kbd>W / S</kbd><span>油门加速 / 刹车倒车</span>
            <kbd>A / D</kbd><span>随速转向（高速自动阻尼）</span>
            <kbd>Space</kbd><span>手刹甩尾漂移</span>
            <kbd>Shift</kbd><span>氮气涡轮加速</span>
            <kbd>C</kbd><span>切换镜头（追尾/远景/引擎盖）</span>
            <kbd>鼠标拖拽</kbd><span>360° 自由环绕观察</span>
            <kbd>R</kbd><span>扶正复位车辆</span>
            <kbd>H</kbd><span>鸣笛喇叭</span>
            <kbd>M</kbd><span>静音切换</span>
          </div>
          <p className="nb-help-tip">驶入绿色 <b>Pay &apos;n&apos; Spray</b> 可瞬间修车并换霓虹车漆；冲上黄色跳台可获得飞跃奖金！夜雨地面摩擦系数自动降至 0.68x。</p>
        </div>
      )}

      {/* Bottom Left Radar Minimap */}
      <Minimap targetRef={minimapRef} />

      {/* Bottom Right Digital Speedometer & Telemetry */}
      <section className="nb-speedo">
        <div className="nb-badges">
          {isDrifting && <span className="nb-badge nb-badge-pink">DRIFT</span>}
          {isAirborne && <span className="nb-badge nb-badge-amber">AIRTIME</span>}
          {weather === 'rain' && <span className="nb-badge nb-badge-cyan">WET 0.68x</span>}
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
            <span>NITRO</span>
            <div className="nb-mini-track">
              <div className="nb-mini-fill nb-fill-cyan" style={{ width: `${nitro}%` }} />
            </div>
          </div>
          <div className="nb-mini-bar">
            <span>BODY</span>
            <div className="nb-mini-track">
              <div className="nb-mini-fill nb-fill-green" style={{ width: `${durability}%` }} />
            </div>
          </div>
        </div>
      </section>

      {/* Mobile Touch Controls (auto-shown on coarse pointer screens) */}
      <div className="nb-touch">
        <div className="nb-touch-left">
          <button
            type="button"
            onPointerDown={() => onTouchInput({ steer: -1 })}
            onPointerUp={() => onTouchInput({ steer: 0 })}
            onPointerCancel={() => onTouchInput({ steer: 0 })}
          >◀</button>
          <button
            type="button"
            onPointerDown={() => onTouchInput({ steer: 1 })}
            onPointerUp={() => onTouchInput({ steer: 0 })}
            onPointerCancel={() => onTouchInput({ steer: 0 })}
          >▶</button>
        </div>
        <div className="nb-touch-right">
          <button
            type="button"
            className="nb-touch-drift"
            onPointerDown={() => onTouchInput({ handbrake: true })}
            onPointerUp={() => onTouchInput({ handbrake: false })}
            onPointerCancel={() => onTouchInput({ handbrake: false })}
          >漂移</button>
          <button
            type="button"
            className="nb-touch-nos"
            onPointerDown={() => onTouchInput({ nitro: true, throttle: 1 })}
            onPointerUp={() => onTouchInput({ nitro: false, throttle: 0 })}
            onPointerCancel={() => onTouchInput({ nitro: false, throttle: 0 })}
          >氮气</button>
          <button
            type="button"
            onPointerDown={() => onTouchInput({ throttle: -1 })}
            onPointerUp={() => onTouchInput({ throttle: 0 })}
            onPointerCancel={() => onTouchInput({ throttle: 0 })}
          >刹车</button>
          <button
            type="button"
            className="nb-touch-gas"
            onPointerDown={() => onTouchInput({ throttle: 1 })}
            onPointerUp={() => onTouchInput({ throttle: 0 })}
            onPointerCancel={() => onTouchInput({ throttle: 0 })}
          >油门</button>
        </div>
      </div>
    </div>
  );
}
