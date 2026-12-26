import { useEffect, useRef } from 'react';
import { MinimapSnapshot } from '../store/gameStore';
import {
  HK_HARBOUR_EDGE_Z,
  HK_PAY_N_SPRAYS,
  HK_PEAK_START_Z,
  HK_ROAD_WIDTH,
  HK_ROAD_X,
  HK_ROAD_Z,
  HK_WHEEL_POS,
  HK_WORLD_HALF_X,
} from '../world/hongkong/hkMapData';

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
      // Smooth GTA-style speed zoom out
      const zoom = 0.55 - Math.min(0.22, (snap.speedKmh / 220) * 0.22);

      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.beginPath();
      ctx.arc(half, half, half - 3, 0, Math.PI * 2);
      ctx.clip();

      // Victoria Harbour deep cobalt water backdrop
      ctx.fillStyle = '#072a45';
      ctx.fillRect(0, 0, size, size);

      ctx.translate(half, half);
      ctx.rotate(snap.heading);
      ctx.scale(zoom, zoom);
      ctx.translate(-snap.x, -snap.z);

      // Central Island land & green Victoria Peak foothills
      ctx.fillStyle = '#1b2432';
      ctx.fillRect(-HK_WORLD_HALF_X - 60, HK_HARBOUR_EDGE_Z, HK_WORLD_HALF_X * 2 + 120, HK_PEAK_START_Z - HK_HARBOUR_EDGE_Z);
      ctx.fillStyle = '#183829';
      ctx.fillRect(-HK_WORLD_HALF_X - 60, HK_PEAK_START_Z, HK_WORLD_HALF_X * 2 + 120, 260);

      // Waterfront promenade strip
      ctx.fillStyle = '#364152';
      ctx.fillRect(-HK_WORLD_HALF_X, HK_HARBOUR_EDGE_Z, HK_WORLD_HALF_X * 2, 50);

      // Central road network
      ctx.fillStyle = '#526074';
      for (const rz of HK_ROAD_Z) {
        ctx.fillRect(-HK_WORLD_HALF_X, rz - HK_ROAD_WIDTH * 0.5, HK_WORLD_HALF_X * 2, HK_ROAD_WIDTH);
      }
      for (const rx of HK_ROAD_X) {
        ctx.fillRect(rx - HK_ROAD_WIDTH * 0.5, -118, HK_ROAD_WIDTH, 360);
      }

      // Landmark markers
      ctx.fillStyle = '#d4af68';
      ctx.font = 'bold 14px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('IFC', -75, -52);
      ctx.fillText('BOC', 225, 165);
      ctx.fillText('HSBC', 75, 165);
      ctx.fillText('摩天輪', HK_WHEEL_POS.x, HK_WHEEL_POS.z);

      // Live HK traffic dots (red = taxi, gold = bus, green = tram, silver = MPV)
      for (const dot of snap.traffic) {
        ctx.fillStyle =
          dot.kind === 'hk_taxi'
            ? '#ef4444'
            : dot.kind === 'hk_bus'
              ? '#f59e0b'
              : dot.kind === 'hk_tram'
                ? '#10b981'
                : '#cbd5e1';
        ctx.beginPath();
        ctx.arc(dot.x, dot.z, 5.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Parked Rolls-Royce marker
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(snap.rrX - 6, snap.rrZ - 6, 12, 12);

      // 2 Pay 'n' Spray Star-Clearing Garages (emerald icons!)
      for (const pns of HK_PAY_N_SPRAYS) {
        ctx.fillStyle = '#10b981';
        ctx.fillRect(pns.x - 10, pns.z - 9, 20, 18);
        ctx.strokeStyle = '#d4af68';
        ctx.lineWidth = 2;
        ctx.strokeRect(pns.x - 10, pns.z - 9, 20, 18);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 11px -apple-system, sans-serif';
        ctx.fillText('喷漆', pns.x, pns.z + 20);
      }

      // Tactical Roadblocks (red X markers at 3★+)
      for (const rb of snap.roadblocks) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(rb.x - 10, rb.z - 10);
        ctx.lineTo(rb.x + 10, rb.z + 10);
        ctx.moveTo(rb.x + 10, rb.z - 10);
        ctx.lineTo(rb.x - 10, rb.z + 10);
        ctx.stroke();
      }

      // HKPF Police Cruisers + semi-transparent Vision Cones when pursuing!
      const flashBlue = Math.floor(performance.now() / 160) % 2 === 0;
      for (const cop of snap.cops) {
        if (cop.pursuing) {
          const coneAng = -cop.heading - Math.PI * 0.5;
          ctx.fillStyle = flashBlue ? 'rgba(59, 130, 246, 0.24)' : 'rgba(239, 68, 68, 0.24)';
          ctx.beginPath();
          ctx.moveTo(cop.x, cop.z);
          ctx.arc(cop.x, cop.z, 76, coneAng - 0.68, coneAng + 0.68);
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillStyle = cop.pursuing ? (flashBlue ? '#3b82f6' : '#ef4444') : '#60a5fa';
        ctx.beginPath();
        ctx.arc(cop.x, cop.z, cop.pursuing ? 7.5 : 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // Witness alert red pulse dot
      if (snap.witnessPos) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(snap.witnessPos.x, snap.witnessPos.z, 18, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.restore();

      // Player heading arrow
      ctx.save();
      ctx.translate(half, half);
      ctx.fillStyle = snap.mode === 'driving' ? '#d4af68' : '#38bdf8';
      ctx.strokeStyle = '#0f172a';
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

      // Outer champagne gold ring
      ctx.strokeStyle = 'rgba(212, 175, 104, 0.78)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(half, half, half - 3, 0, Math.PI * 2);
      ctx.stroke();

      // Rotating 'N' (Victoria Harbour) marker
      const nx = half + Math.sin(snap.heading) * (half - 12);
      const ny = half - Math.cos(snap.heading) * (half - 12);
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(nx, ny, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#d4af68';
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
      <canvas ref={canvasRef} width={168} height={168} className="nb-minimap" />
      <div className="nb-minimap-legend">
        <span><i style={{ background: '#ef4444' }} />红的</span>
        <span><i style={{ background: '#f59e0b' }} />巴士</span>
        <span><i style={{ background: '#10b981' }} />喷漆消星</span>
        <span><i style={{ background: '#3b82f6' }} />警车</span>
      </div>
    </div>
  );
}
