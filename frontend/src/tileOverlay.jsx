import { useEffect, useRef } from 'react';
import { canvasColors } from './palette.js';

const COLORS = {
  grid: ['white', 'navy', '25'],
  zone: ['cyan', 'cyan', '40'],
  route: ['cyan', 'cyan', '70'],
  destination: ['white', 'navy', 'B0'],
  next: ['cyan', 'active', 'A0'],
  occupied: ['error', 'error', '55'],
  anchor: ['success', 'success', '50'],
  current: ['success', 'success', '80'],
};

export function tileLabel(id, labels) {
  if (labels?.[id]?.trim()) return labels[id].trim();
  if (id === 'CHECKIN') return 'Check-in tile';
  if (id === 'CONVEYOR_ENTRY') return 'Conveyor entry';
  if (id === 'CONVEYOR_EXIT') return 'Conveyor exit';
  if (id.startsWith('AREA_')) return id.replace(/^AREA_/, 'Area ');
  return id.replace(/^TILE_/, 'Tile ');
}

export function gridTileName(id, labels) {
  const name = labels?.[id]?.trim();
  return /^shipping\s+floor\b/i.test(name ?? '') ? undefined : name || undefined;
}

export function TileOverlay({ tiles, current, path = [], destination, showZone, anchorTile, occupiedTiles, labels }) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    const colors = canvasColors();
    function paint() {
      const ratio = window.devicePixelRatio || 1;
      const width = Math.round(canvas.clientWidth * ratio);
      const height = Math.round(canvas.clientHeight * ratio);
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx || !width || !height) return;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const labelSize = Math.min(20, Math.max(10, canvas.clientWidth / 32));
      ctx.font = `600 ${labelSize * ratio}px system-ui, sans-serif`;

      for (const [id, points] of Object.entries(tiles)) {
        const kind = id === current ? 'current' : occupiedTiles?.includes(id) ? 'occupied' : id === path[1] ? 'next'
          : id === destination ? 'destination' : path.includes(id) ? 'route'
          : id === anchorTile ? 'anchor' : showZone ? 'zone' : 'grid';
        const [border, fill, opacity] = COLORS[kind];
        ctx.beginPath();
        let x = 0;
        let y = 0;
        points.forEach(([px, py], index) => {
          const vx = px * width;
          const vy = py * height;
          if (index === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
          x += vx / points.length;
          y += vy / points.length;
        });
        ctx.closePath();
        ctx.fillStyle = colors[fill] + opacity;
        ctx.fill();
        ctx.lineWidth = (kind === 'grid' ? 1 : 2) * ratio;
        ctx.strokeStyle = colors[border];
        ctx.stroke();

        const label = gridTileName(id, labels) ?? (id === anchorTile ? 'Check-in' : id.replace(/^TILE_/, ''));
        ctx.lineWidth = 3 * ratio;
        ctx.strokeStyle = colors.navy;
        ctx.strokeText(label, x, y, width * .55);
        ctx.fillStyle = colors.white;
        ctx.fillText(label, x, y, width * .55);
      }
    }

    const resize = new ResizeObserver(paint);
    resize.observe(canvas);
    paint();
    return () => resize.disconnect();
  }, [tiles, current, path, destination, showZone, anchorTile, occupiedTiles, labels]);
  return <canvas ref={ref} className="tile-overlay" aria-hidden="true" />;
}
