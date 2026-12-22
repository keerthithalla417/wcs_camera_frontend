import { useLayoutEffect, useRef } from 'react';

function drawArrow(ctx, from, to, offset) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (!distance) return;
  const x = dx / distance;
  const y = dy / distance;
  const startInset = Math.min(from.width / 2 / Math.abs(x), from.height / 2 / Math.abs(y));
  const endInset = Math.min(to.width / 2 / Math.abs(x), to.height / 2 / Math.abs(y));
  const gap = distance - startInset - endInset;
  if (gap < 4) return;
  const tipX = to.x - x * endInset - y * offset;
  const tipY = to.y - y * endInset + x * offset;
  const head = Math.min(10, gap / 2);
  const baseX = tipX - x * head;
  const baseY = tipY - y * head;

  ctx.beginPath();
  ctx.moveTo(from.x + x * startInset - y * offset, from.y + y * startInset + x * offset);
  ctx.lineTo(baseX, baseY);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(baseX - y * head * .55, baseY + x * head * .55);
  ctx.lineTo(baseX + y * head * .55, baseY - x * head * .55);
  ctx.fill();
}

function drawOrthogonalRoute(ctx, points) {
  if (points.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1];
    const to = points[index];
    const middle = (from.x + to.x) / 2;
    ctx.lineTo(middle, from.y);
    ctx.lineTo(middle, to.y);
    ctx.lineTo(to.x, to.y);
  }
  ctx.stroke();
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1];
    const to = points[index];
    const horizontal = from.x !== to.x;
    const dx = horizontal ? Math.sign(to.x - from.x) : 0;
    const dy = horizontal ? 0 : Math.sign(to.y - from.y);
    if (!dx && !dy) continue;
    const x = horizontal ? from.x + (to.x - from.x) * .75 : to.x;
    const y = horizontal ? to.y : (from.y + to.y) / 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - 8 * dx - 4 * dy, y - 8 * dy + 4 * dx);
    ctx.lineTo(x - 8 * dx + 4 * dy, y - 8 * dy - 4 * dx);
    ctx.fill();
  }
}

export function MapRouteArrows({ routes, orthogonal = false }) {
  const canvasRef = useRef(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const map = canvas.parentElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const tiles = map.querySelectorAll('[data-tile-id]');

    function draw() {
      const bounds = map.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(bounds.width * ratio);
      canvas.height = Math.round(bounds.height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const style = getComputedStyle(map);
      ctx.lineWidth = 3;

      const positions = new Map();
      for (const tile of tiles) {
        const rect = tile.getBoundingClientRect();
        positions.set(tile.dataset.tileId, {
          x: rect.left - bounds.left + rect.width * (orthogonal ? .72 : .5),
          y: rect.top - bounds.top + rect.height * (orthogonal ? .76 : .5),
          width: rect.width,
          height: rect.height,
        });
      }
      if (orthogonal) {
        ctx.lineJoin = ctx.lineCap = 'round';
        for (const route of routes) {
          ctx.strokeStyle = ctx.fillStyle = route.color ??
            style.getPropertyValue(route.lastSeen ? '--sais-error' : '--aisle-route').trim();
          ctx.setLineDash(route.lastSeen ? [5, 4] : []);
          let points = [];
          for (const tile of route.path) {
            const point = positions.get(tile);
            if (point) points.push(point);
            else {
              drawOrthogonalRoute(ctx, points);
              points = [];
            }
          }
          drawOrthogonalRoute(ctx, points);
        }
        return;
      }
      const edges = new Map();
      for (const route of routes) {
        for (let index = 1; index < route.path.length; index++) {
          const from = route.path[index - 1];
          const to = route.path[index];
          if (!positions.has(from) || !positions.has(to)) continue;
          const forward = from < to;
          const key = JSON.stringify(forward ? [from, to] : [to, from]);
          if (!edges.has(key)) edges.set(key, []);
          edges.get(key).push({ from, to, forward, route });
        }
      }
      for (const segments of edges.values()) {
        const spacing = Math.min(6, 24 / segments.length);
        segments.forEach(({ from, to, forward, route }, index) => {
          const offset = (index - (segments.length - 1) / 2) * spacing;
          const color = route.color ?? style.getPropertyValue(route.lastSeen ? '--sais-error' : '--aisle-route').trim();
          ctx.strokeStyle = ctx.fillStyle = color;
          ctx.setLineDash(route.lastSeen ? [5, 4] : []);
          drawArrow(ctx, positions.get(from), positions.get(to), forward ? offset : -offset);
        });
      }
    }

    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(map);
    for (const tile of tiles) resize.observe(tile);
    return () => resize.disconnect();
  }, [routes, orthogonal]);

  return <canvas className="aisle-route-line" ref={canvasRef} aria-hidden="true" />;
}
