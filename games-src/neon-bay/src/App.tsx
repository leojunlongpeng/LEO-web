import { useEffect, useRef, useState } from 'react';
import type { HongKongGame } from './engine/HongKongGame';
import { MinimapSnapshot, useGameStore } from './store/gameStore';
import { HudOverlay } from './ui/HudOverlay';

export function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const gameRef = useRef<HongKongGame | null>(null);
  const minimapRef = useRef<MinimapSnapshot | null>(null);
  const ready = useGameStore((s) => s.ready);
  const loadingText = useGameStore((s) => s.loadingText);
  const [initError, setInitError] = useState<string | null>(null);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;
    let cancelled = false;

    // Code-split dynamic import of Three.js + Rapier3D + HongKongGame engine!
    void import('./engine/HongKongGame')
      .then(async ({ HongKongGame }) => {
        if (cancelled) return;
        const game = new HongKongGame(el);
        gameRef.current = game;
        minimapRef.current = game.minimapRef;
        await game.init();
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Hong Kong Harbour init failed:', err);
        setInitError(String(err?.message || err));
      });

    return () => {
      cancelled = true;
      gameRef.current?.dispose();
      gameRef.current = null;
    };
  }, []);

  return (
    <div className="nb-root">
      <div ref={mountRef} className="nb-canvas-host" />

      {!ready && (
        <div className="nb-loader">
          <div className="nb-loader-box">
            <div className="nb-loader-title">HONG KONG</div>
            <div className="nb-loader-sub">维多利亚港 · 劳斯莱斯幻影 VIII</div>
            {initError ? (
              <div className="nb-loader-err">初始化失败：{initError}</div>
            ) : (
              <>
                <div className="nb-loader-bar"><span /></div>
                <p>{loadingText || '正在载入维港实景…'}</p>
              </>
            )}
          </div>
        </div>
      )}

      {ready && (
        <HudOverlay
          minimapRef={minimapRef}
          onToggleMode={() => gameRef.current?.toggleEnterExit()}
          onSummonRR={() => void gameRef.current?.summonRollsRoyce()}
          onTriggerCrime={() => gameRef.current?.triggerTestCrime()}
          onRespawn={() => void gameRef.current?.respawnAfterEnd()}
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
