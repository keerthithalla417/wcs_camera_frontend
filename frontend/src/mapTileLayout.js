function bounds(points) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

function rectangle(left, top, width, height) {
  return [[left, top], [left + width, top], [left + width, top + height], [left, top + height]];
}

// Schematic geometry only; never modify the camera calibration polygons.
export function layoutMapTiles(tiles, aisle = [], anchorTile) {
  if (!tiles.length) return [];
  const groups = new Map();
  for (const tile of tiles) {
    if (!groups.has(tile.cameraId)) groups.set(tile.cameraId, []);
    groups.get(tile.cameraId).push({ ...tile, bounds: bounds(tile.points) });
  }
  const layouts = [...groups.values()].map(cameraTiles => {
    const anchors = cameraTiles.filter(tile => tile.id === anchorTile || tile.id === 'CHECKIN');
    const floor = cameraTiles.filter(tile => !anchors.includes(tile));
    const byId = new Map(floor.map(tile => [tile.id, tile]));
    let rows = aisle.map(column => column.tiles.map(id => byId.get(id)).filter(Boolean))
      .filter(row => row.length);
    if (new Set(rows.flat().map(tile => tile.id)).size !== floor.length) {
      rows = [];
      const heights = floor.map(tile => tile.bounds.bottom - tile.bounds.top).sort((a, b) => a - b);
      const tolerance = (heights[Math.floor(heights.length / 2)] ?? 0) * .5;
      for (const tile of [...floor].sort((a, b) => a.bounds.top + a.bounds.bottom - b.bounds.top - b.bounds.bottom)) {
        const row = rows.at(-1);
        const center = tile.bounds.top + tile.bounds.bottom;
        if (row && Math.abs(center - row[0].bounds.top - row[0].bounds.bottom) < tolerance * 2) row.push(tile);
        else rows.push([tile]);
      }
    }
    rows.sort((a, b) => a.reduce((sum, tile) => sum + tile.bounds.top, 0) / a.length -
      b.reduce((sum, tile) => sum + tile.bounds.top, 0) / b.length);
    rows.forEach(row => row.sort((a, b) => a.bounds.left + a.bounds.right - b.bounds.left - b.bounds.right));
    const extent = bounds((floor.length ? floor : anchors).flatMap(tile => tile.points));
    return { rows, anchors, extent, columns: Math.max(1, ...rows.map(row => row.length)) };
  });
  const gap = .012;
  const floorLayouts = layouts.filter(layout => layout.rows.length);
  const width = Math.min(...(floorLayouts.length ? floorLayouts : layouts)
    .map(({ extent, columns }) => (extent.right - extent.left - gap * (columns - 1)) / columns));
  const height = Math.min(...(floorLayouts.length ? floorLayouts : layouts)
    .map(({ extent, rows }) => (extent.bottom - extent.top - gap * Math.max(0, rows.length - 1)) / Math.max(1, rows.length)));
  const positions = new Map();
  for (const { rows, anchors, extent, columns } of layouts) {
    const left = (extent.left + extent.right - columns * width - (columns - 1) * gap) / 2;
    const top = extent.top;
    rows.forEach((row, rowIndex) => row.forEach((tile, columnIndex) => {
      positions.set(tile.id, rectangle(left + columnIndex * (width + gap), top + rowIndex * (height + gap), width, height));
    }));
    anchors.forEach((tile, index) => {
      const centerX = (tile.bounds.left + tile.bounds.right) / 2;
      const column = Math.max(0, Math.min(columns - 1, Math.round((centerX - left - width / 2) / (width + gap))));
      positions.set(tile.id, rectangle(left + column * (width + gap),
        rows.length ? top - (index + 1) * (height + gap) : tile.bounds.top + index * (height + gap), width, height));
    });
  }
  return tiles.map(tile => ({ ...tile, points: positions.get(tile.id) }));
}
