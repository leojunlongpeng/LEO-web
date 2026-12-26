import { useEffect, useRef, useState } from 'react';
import { NeonBayGame } from './engine/NeonBayGame';
import { MinimapSnapshot, useGameStore } from './store/gameStore';
import { HudOverlay } from './ui/HudOverlay';

export function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const gameRef = useRef<NeonBayGame | null>(null);
  const minimapRef = useRef<MinimapSnapshot | null>(null);
  const ready = useGameStore((s) => s.ready);
  const loadingText = useGameStore((s) => s.loadingText);
  const [initError, setInitError] = useState<string | null>(null);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;
    const game = new NeonBayGame(el);
    gameRef.current = game;
    minimapRef.current = game.minimapRef;

    game.init().catch((err) => {
      console.error('Neon Bay init failed:', err);
      setInitError(String(err?.message || err));
    });

    return () => {
      game.dispose();
      gameRef.current = null;
    };
  }, []);

  return (
    <div className="nb-root">
      <div ref={mountRef} className="nb-canvas-host" />

      {!ready && (
        <div className="nb-loader">
          <div className="nb-loader-box">
            <div className="nb-loader-title">NEON BAY</div>
            <div className="nb-loader-sub">霓虹湾 · 3D 开放世界都市沙盒</div>
            {initError ? (
              <div className="nb-loader-err">初始化失败：{initError}</div>
            ) : (
              <>
                <div className="nb-loader-bar"><span /></div>
                <p>{loadingText || '加载中…'}</p>
              </>
            )}
          </div>
        </div>
      )}

      {ready && (
        <HudOverlay
          minimapRef={minimapRef}
          onSwitchCar={(p) => gameRef.current?.switchVehicle(p)}
          onSetColor={(c) => gameRef.current?.setPaintColor(c)}
          onResetCar={() => gameRef.current?.resetVehicle()}
          onHorn={() => gameRef.current?.triggerHorn()}
          onToggleMute={() => gameRef.current?.toggleMute()}
          onTouchInput={(patch) => gameRef.current?.setTouchInput(patch)}
        />
      )}
    </div>
  );
}

export default App;
