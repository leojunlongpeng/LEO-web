import { useEffect, useRef } from 'react';
import {
  BEACH_START_X,
  OCEAN_START_X,
  PAY_N_SPRAYS,
  ROAD_WIDTH,
  ROAD_X,
  ROAD_Z,
  STUNT_RAMPS,
  WORLD_HALF,
} from '../world/cityConfig';
import { MinimapSnapshot } from '../store/gameStore';

interface MinimapProps {
  targetRef: React.MutableRefObject<MinimapSnapshot | null>;
}

export function Minimap({ targetRef }: MinimapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      const snap = targetRef.current;
      if (!canvas || !snap) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const size = canvas.width;
      const half = size * 0.5;
      // GTA-style dynamic speed zoom out
      const zoom = 0.52 - Math.min(0.2, (snap.speedKmh / 240) * 0.2);

      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.beginPath();
      ctx.arc(half, half, half - 3, 0, Math.PI * 2);
      ctx.clip();

      // Radar ocean base
      ctx.fillStyle = '#072238';
      ctx.fillRect(0, 0, size, size);

      // Translate + rotate world around player facing UP
      ctx.translate(half, half);
      ctx.rotate(snap.heading);
      ctx.scale(zoom, zoom);
      ctx.translate(-snap.x, -snap.z);

      // City island land mass
      ctx.fillStyle = '#192231';
      ctx.fillRect(-WORLD_HALF, -WORLD_HALF, OCEAN_START_X + WORLD_HALF, WORLD_HALF * 2);

      // Beachfront strip
      ctx.fillStyle = '#75624a';
      ctx.fillRect(BEACH_START_X, -WORLD_HALF, OCEAN_START_X - BEACH_START_X, WORLD_HALF * 2);

      // Harbor yard highlight
      ctx.fillStyle = '#252d3c';
      ctx.fillRect(-160, 160, 160, 160);

      // Central Plaza green park
      ctx.fillStyle = '#173e30';
      ctx.fillRect(-140, -140, 120, 120);

      // Arterial roads
      ctx.fillStyle = '#475569';
      for (const rx of ROAD_X) {
        ctx.fillRect(rx - ROAD_WIDTH * 0.5, -WORLD_HALF + 20, ROAD_WIDTH, WORLD_HALF * 2 - 40);
      }
      for (const rz of ROAD_Z) {
        ctx.fillRect(-WORLD_HALF + 20, rz - ROAD_WIDTH * 0.5, OCEAN_START_X + WORLD_HALF - 40, ROAD_WIDTH);
      }

      // 6 Yellow Stunt Ramps
      ctx.fillStyle = '#facc15';
      for (const sr of STUNT_RAMPS) {
        ctx.beginPath();
        ctx.arc(sr.x, sr.z, 7, 0, Math.PI * 2);
        ctx.fill();
      }

      // 2 Green Pay 'n' Spray Garages
      for (const pns of PAY_N_SPRAYS) {
        ctx.fillStyle = '#10b981';
        ctx.fillRect(pns.x - 10, pns.z - 10, 20, 20);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.strokeRect(pns.x - 10, pns.z - 10, 20, 20);
      }

      ctx.restore();

      // Player heading arrow pinned at center
      ctx.save();
      ctx.translate(half, half);
      ctx.fillStyle = '#ff2e93';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(7, 8);
      ctx.lineTo(0, 4);
      ctx.lineTo(-7, 8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Crisp neon outer ring
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.72)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(half, half, half - 3, 0, Math.PI * 2);
      ctx.stroke();

      // Rotating 'N' north compass marker
      const nx = half + Math.sin(snap.heading) * (half - 12);
      const ny = half - Math.cos(snap.heading) * (half - 12);
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(nx, ny, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#00e5ff';
      ctx.font = 'bold 10px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('N', nx, ny + 0.5);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [targetRef]);

  return (
    <div className="nb-minimap-wrap">
      <canvas ref={canvasRef} width={164} height={164} className="nb-minimap" />
      <div className="nb-minimap-legend">
        <span><i style={{ background: '#facc15' }} />跳台</span>
        <span><i style={{ background: '#10b981' }} />喷漆站</span>
      </div>
    </div>
  );
}
