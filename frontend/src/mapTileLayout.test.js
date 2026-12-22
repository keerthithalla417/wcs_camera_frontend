import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { layoutMapTiles } from './mapTileLayout.js';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const site = read('../../backend/site.json');
const tiles = [1, 2, 3].flatMap(number => {
  const data = read(`../../backend/tile_polygons/camera_${number}_tile_polygons.json`);
  return Object.entries(data.tile_polygons).map(([id, points]) => ({
    id, cameraId: data.camera_id,
    points: points.map(([x, y]) => [x / data.frame_width, y / data.frame_height]),
  }));
});

test('calibrated tiles become uniform rectangles without overlaps or input mutation', () => {
  const original = JSON.stringify(tiles);
  const result = layoutMapTiles(tiles, site.tileGrid.columns, 'CHECKIN');
  assert.deepEqual(result.map(tile => tile.id), tiles.map(tile => tile.id));
  assert.equal(JSON.stringify(tiles), original);
  const [[left, top], [right], [, bottom]] = result[0].points;
  for (const tile of result) {
    const [[x, y], [r, y2], [r2, b], [x2, b2]] = tile.points;
    assert.ok(Math.abs((r - x) - (right - left)) < 1e-10);
    assert.ok(Math.abs((b - y) - (bottom - top)) < 1e-10);
    assert.equal(x, x2);
    assert.equal(r, r2);
    assert.equal(y, y2);
    assert.equal(b, b2);
    for (const other of result.filter(other => other.cameraId === tile.cameraId && other.id !== tile.id)) {
      const [[ox, oy], [or], [, ob]] = other.points;
      assert.ok(r <= ox || or <= x || b <= oy || ob <= y, `${tile.id} overlaps ${other.id}`);
    }
  }
});

test('geometry-only clusters retain spatial row order, including empty input', () => {
  assert.deepEqual(layoutMapTiles([]), []);
  const result = layoutMapTiles(tiles);
  const get = id => result.find(tile => tile.id === id).points[0];
  assert.ok(get('TILE_7')[0] < get('TILE_8')[0]);
  assert.ok(get('TILE_8')[0] < get('TILE_9')[0]);
  assert.equal(get('TILE_7')[1], get('TILE_9')[1]);
  assert.ok(get('TILE_10')[1] > get('TILE_7')[1]);
});
