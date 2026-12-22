import { useEffect, useRef, useState } from 'react';
import { tileLabel } from './tileOverlay.jsx';

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const samePoints = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const CONVEYOR_ENTRY_TILE = 'CONVEYOR_ENTRY';
const CONVEYOR_EXIT_TILE = 'CONVEYOR_EXIT';

function rectangle([x1, y1], [x2, y2]) {
  const [left, right] = [Math.min(x1, x2), Math.max(x1, x2)];
  const [top, bottom] = [Math.min(y1, y2), Math.max(y1, y2)];
  return [[left, top], [right, top], [right, bottom], [left, bottom]];
}

function polygonCenter(points) {
  const [x, y] = points.reduce(([xSum, ySum], [px, py]) => [xSum + px, ySum + py], [0, 0]);
  return [x / points.length, y / points.length];
}

function movePolygon(points, dx, dy) {
  const minX = Math.min(...points.map(([x]) => x));
  const maxX = Math.max(...points.map(([x]) => x));
  const minY = Math.min(...points.map(([, y]) => y));
  const maxY = Math.max(...points.map(([, y]) => y));
  const offsetX = clamp(dx, -minX, 1 - maxX);
  const offsetY = clamp(dy, -minY, 1 - maxY);
  return points.map(([x, y]) => [clamp(x + offsetX), clamp(y + offsetY)]);
}

function editVertex(points, index, [x, y]) {
  if (points.length === 4) {
    const [oldX, oldY] = points[index];
    const [otherX, otherY] = points[(index + 2) % 4];
    if (points.every(([px, py]) => (px === oldX || px === otherX) && (py === oldY || py === otherY))) {
      const newX = oldX < otherX ? clamp(x, 0, otherX - .001) : clamp(x, otherX + .001, 1);
      const newY = oldY < otherY ? clamp(y, 0, otherY - .001) : clamp(y, otherY + .001, 1);
      return points.map(([px, py]) => [px === oldX ? newX : px, py === oldY ? newY : py]);
    }
  }
  return points.map((point, position) => position === index ? [clamp(x), clamp(y)] : point);
}

function AreaEditor({ tiles, labels, visibleTiles, routeVia, selected, drawingTile, disabled, onSelect, onEdit, onFinishDrawing }) {
  const layer = useRef(null);
  const gesture = useRef(null);
  const [preview, setPreview] = useState(null);

  function position(event) {
    const box = layer.current.getBoundingClientRect();
    return [clamp((event.clientX - box.left) / box.width), clamp((event.clientY - box.top) / box.height)];
  }

  function start(event, tile, vertex = null) {
    if (disabled || !tile || !event.isPrimary || event.button !== 0) return;
    event.stopPropagation();
    layer.current.setPointerCapture(event.pointerId);
    if (!drawingTile) onSelect(tile);
    gesture.current = { pointer: event.pointerId, origin: position(event), tile, vertex,
      points: tiles[tile], drawing: Boolean(drawingTile) };
  }

  function pointsFor(event, action) {
    const point = position(event);
    if (action.drawing) return rectangle(action.origin, point);
    const dx = point[0] - action.origin[0];
    const dy = point[1] - action.origin[1];
    if (action.vertex === null) return movePolygon(action.points, dx, dy);
    const [x, y] = action.points[action.vertex];
    return editVertex(action.points, action.vertex, [x + dx, y + dy]);
  }

  function move(event) {
    const action = gesture.current;
    if (action?.pointer === event.pointerId) setPreview({ tile: action.tile, points: pointsFor(event, action) });
  }

  function finish(event, commit) {
    const action = gesture.current;
    if (action?.pointer !== event.pointerId) return;
    gesture.current = null;
    setPreview(null);
    if (!commit || disabled) return;
    const points = pointsFor(event, action);
    if (action.drawing) {
      if (points[2][0] - points[0][0] < .005 || points[2][1] - points[0][1] < .005) return;
      onFinishDrawing(action.tile, points);
      return;
    }
    if (!samePoints(points, action.points)) onEdit(action.tile, points);
  }

  function nudge(event, index) {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!direction) return;
    event.preventDefault();
    const [x, y] = tiles[selected][index];
    const step = event.shiftKey ? .01 : .002;
    onEdit(selected, editVertex(tiles[selected], index, [x + direction[0] * step, y + direction[1] * step]));
  }

  const tileIds = Object.keys(tiles).filter(tile => tile !== selected);
  if (selected) tileIds.push(selected);
  if (preview && !tiles[preview.tile]) tileIds.push(preview.tile);
  const displayedPoints = tile => preview?.tile === tile ? preview.points : tiles[tile];

  return <div ref={layer} className={`area-editor${drawingTile ? ' area-editor-drawing' : ''}`}
    onPointerDown={drawingTile ? event => start(event, drawingTile) : undefined}
    onPointerMove={move} onPointerUp={event => finish(event, true)}
    onPointerCancel={event => finish(event, false)} onLostPointerCapture={event => finish(event, false)}>
    <svg className="area-outlines" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
      {tileIds.map(tile => <polygon key={tile} vectorEffect="non-scaling-stroke"
        className={`${tile === (drawingTile || selected) ? 'area-selected' : ''} ${visibleTiles.includes(tile) || tile === drawingTile ? '' : 'area-hidden'}`}
        points={displayedPoints(tile).map(([x, y]) => `${x * 1000},${y * 1000}`).join(' ')}
        onPointerDown={drawingTile ? undefined : event => start(event, tile)} />)}
      {Object.entries(routeVia).filter(([from, to]) => tiles[from] && tiles[to]).map(([from, to]) => {
        const [x1, y1] = polygonCenter(displayedPoints(from));
        const [x2, y2] = polygonCenter(displayedPoints(to));
        return <line key={from} className="area-route-connection" vectorEffect="non-scaling-stroke"
          x1={x1 * 1000} y1={y1 * 1000} x2={x2 * 1000} y2={y2 * 1000} />;
      })}
    </svg>
    {tileIds.map(tile => {
      const points = displayedPoints(tile);
      const [x, y] = polygonCenter(points);
      return <span aria-hidden="true" key={tile} className={`area-label${tile === selected ? ' area-label-selected' : ''}`}
        style={{ left: `${100 * x}%`, top: `${100 * y}%` }}>{tileLabel(tile, labels)}</span>;
    })}
    {selected && !drawingTile && displayedPoints(selected).map(([x, y], index) =>
      <button type="button" className="area-handle" key={index} disabled={disabled}
        style={{ left: `${x * 100}%`, top: `${y * 100}%` }} aria-label={`Move corner ${index + 1}`}
        onPointerDown={event => start(event, selected, index)} onKeyDown={event => nudge(event, index)} />)}
  </div>;
}

export function CameraConfiguration({ Camera, api, onUnauthorized }) {
  const [entries, setEntries] = useState(null);
  const [cameraId, setCameraId] = useState('');
  const [tileId, setTileId] = useState('');
  const [drawingTile, setDrawingTile] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [replacement, setReplacement] = useState('');
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    api('/api/camera-areas', { signal: controller.signal }).then(cameras => {
      setEntries(previous => Object.fromEntries(cameras.map(({ camera, ...areas }) => {
        const existing = previous?.[camera.id];
        return [camera.id, { camera, saved: areas, draft: existing?.saved.revision === areas.revision ? existing.draft : areas }];
      })));
      setError(null);
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure.status === 401) onUnauthorized(null);
      else setError(failure);
    });
    return () => controller.abort();
  }, [api, onUnauthorized, reload]);

  const activeId = entries?.[cameraId] ? cameraId : Object.keys(entries ?? {})[0];
  const entry = entries?.[activeId];
  const tiles = entry?.draft.tiles ?? {};
  const visible = entry?.draft.visibleTiles ?? [];
  const labels = entry?.draft.labels ?? {};
  const tileIds = Object.keys(tiles);
  const selected = tileIds.includes(tileId) ? tileId : tileIds[0];
  const removed = entry?.draft.removeTiles ?? {};
  const routing = entry?.saved.routingTiles ?? [];
  const required = entry?.saved.replacementRequiredTiles ?? routing;
  const routeTargets = (entry?.saved.clusterId ? tileIds : routing.filter(tile => tiles[tile]))
    .filter(tile => tile !== selected).map(tile => [tile, tileLabel(tile, labels)]);
  if (entry?.saved.clusterId) {
    for (const other of Object.values(entries)) {
      if (other.camera.id === activeId || other.saved.clusterId !== entry.saved.clusterId) continue;
      for (const tile of Object.keys(other.saved.tiles)) {
        routeTargets.push([tile, `${other.camera.name} · ${tileLabel(tile, other.saved.labels)}`]);
      }
    }
  }
  const replacementTargets = Object.values(removed);
  const deletingRoutingArea = deleting && required.includes(deleting);
  const replacements = tileIds.filter(tile => !required.includes(tile) && tile !== entry?.saved.checkInTile &&
    !replacementTargets.includes(tile));
  const edits = Object.fromEntries(tileIds.filter(tile => !samePoints(tiles[tile], entry.saved.tiles[tile]))
    .map(tile => [tile, tiles[tile]]));
  const labelEdits = Object.fromEntries(tileIds.filter(tile =>
    (labels[tile]?.trim() || '') !== (entry.saved.labels?.[tile] ?? ''))
    .map(tile => [tile, labels[tile]?.trim() || null]));
  const checkInChanged = (entry?.draft.checkInTile ?? null) !== (entry?.saved.checkInTile ?? null);
  const transferTile = entry?.draft.floorTransferTile ?? null;
  const transferChanged = transferTile !== (entry?.saved.floorTransferTile ?? null);
  const routeEdits = Object.fromEntries(tileIds.filter(tile =>
    (entry.draft.routeVia?.[tile] ?? null) !== (entry.saved.routeVia?.[tile] ?? null))
    .map(tile => [tile, entry.draft.routeVia?.[tile] ?? null]));
  const visibilityChanged = Boolean(entry && (visible.length !== entry.saved.visibleTiles.length ||
    visible.some(tile => !entry.saved.visibleTiles.includes(tile))));
  const dirty = Boolean(Object.keys(edits).length || Object.keys(labelEdits).length || checkInChanged ||
    transferChanged || Object.keys(routeEdits).length || visibilityChanged || Object.keys(removed).length);
  const isCam121 = Boolean(entry?.camera && [entry.camera.id, entry.camera.stream, entry.camera.name, entry.camera.host]
    .filter(Boolean).join(' ').includes('121'));

  function updateDraft(update) {
    setMessage('');
    setError(null);
    setEntries(previous => {
      const current = previous[activeId];
      return { ...previous, [activeId]: { ...current, draft: { ...current.draft, ...update(current.draft) } } };
    });
  }

  function addArea() {
    const ids = Object.values(entries).flatMap(({ saved, draft }) => [
      ...Object.keys(saved.tiles), ...Object.keys(draft.tiles), ...(saved.retiredTiles ?? []),
    ]);
    const prefix = entry.saved.clusterId ? 'AREA' : 'TILE';
    const numbers = ids.filter(id => id.startsWith(`${prefix}_`)).map(id => Number(id.slice(prefix.length + 1)))
      .filter(Number.isSafeInteger);
    setDeleting(null);
    setDrawingTile(`${prefix}_${Math.max(0, ...numbers) + 1}`);
  }

  function finishDrawing(tile, points) {
    updateDraft(draft => ({ tiles: { ...draft.tiles, [tile]: points },
      visibleTiles: Object.hasOwn(draft.tiles, tile) ? draft.visibleTiles : [...draft.visibleTiles, tile] }));
    setTileId(tile);
    setDrawingTile(null);
  }

  function drawConveyorArea(tile, defaultLabel) {
    updateDraft(draft => ({ labels: draft.labels?.[tile]?.trim() ? draft.labels : { ...draft.labels, [tile]: defaultLabel } }));
    setDeleting(null);
    setTileId(tile);
    setDrawingTile(tile);
  }

  function deleteArea() {
    updateDraft(draft => {
      const { [deleting]: points, ...remaining } = draft.tiles;
      const routeVia = Object.fromEntries(Object.entries(draft.routeVia ?? {})
        .filter(([from, to]) => from !== deleting && to !== deleting));
      return { tiles: remaining, visibleTiles: draft.visibleTiles.filter(tile => tile !== deleting),
        routeVia,
        removeTiles: Object.hasOwn(entry.saved.tiles, deleting)
          ? { ...draft.removeTiles, [deleting]: deletingRoutingArea ? replacement : null }
          : draft.removeTiles };
    });
    setDeleting(null);
  }

  async function save() {
    setSaving(true);
    setError(null);
    setMessage('');
    try {
      const saved = await api(`/api/camera-areas/${encodeURIComponent(activeId)}`, {
        method: 'PUT', body: { revision: entry.saved.revision, tiles: edits,
          ...(Object.keys(labelEdits).length ? { labels: labelEdits } : {}),
          ...(checkInChanged ? { clusterCheckInTile: entry.draft.checkInTile } : {}),
          ...(transferChanged ? { floorTransferTile: transferTile } : {}),
          ...(Object.keys(routeEdits).length ? { routeVia: routeEdits } : {}),
          ...(Object.keys(removed).length ? { removeTiles: removed } : {}),
          ...(visibilityChanged ? { visibleTiles: visible } : {}) },
      });
      setEntries(previous => ({ ...previous, [activeId]: { ...previous[activeId], saved, draft: saved } }));
      if (checkInChanged) setReload(value => value + 1);
      setMessage('Camera areas saved.');
    } catch (failure) {
      if (failure.status === 401) onUnauthorized(null);
      else setError(failure);
    } finally {
      setSaving(false);
    }
  }

  return <section>
    <h1>Camera Configuration</h1>
    {!entries && !error && <p role="status">Loading camera areas…</p>}
    {error && <p className="error" role="alert">{error.message}</p>}
    {error && (!entries || error.status === 409) && <button type="button" className="secondary" disabled={saving}
      onClick={() => setReload(value => value + 1)}>Reload saved areas</button>}
    {entries && !entry && <p>No cameras are configured.</p>}
    {entry && <div className="camera-config">
      <div className="panel form">
        <div className="form-field">
          <label htmlFor="camera-config-camera">Camera</label>
          <select id="camera-config-camera" value={activeId} disabled={saving} onChange={event => {
            setCameraId(event.target.value);
            setTileId('');
            setDrawingTile(null);
            setDeleting(null);
            setMessage('');
            setError(null);
          }}>
            {Object.values(entries).map(({ camera }) => <option key={camera.id} value={camera.id}>{camera.name} · {camera.host}</option>)}
          </select>
        </div>
        <div className="camera-config-actions">
          <button type="button" className="secondary" disabled={saving || Boolean(drawingTile)} onClick={addArea}>Add area</button>
          {isCam121 && <>
            <button type="button" className="secondary" disabled={saving || Boolean(drawingTile)}
              onClick={() => drawConveyorArea(CONVEYOR_ENTRY_TILE, 'Conveyor entry')}>Conveyor entry rectangle</button>
            <button type="button" className="secondary" disabled={saving || Boolean(drawingTile)}
              onClick={() => drawConveyorArea(CONVEYOR_EXIT_TILE, 'Conveyor exit')}>Conveyor exit rectangle</button>
          </>}
          {drawingTile && <button type="button" className="secondary" onClick={() => setDrawingTile(null)}>Cancel drawing</button>}
        </div>
        {drawingTile && <p className="muted">Drag across the video to draw {tileLabel(drawingTile, labels)}.</p>}
        {selected ? <>
          <div className="form-field">
            <label htmlFor="camera-config-area">Area</label>
            <select id="camera-config-area" value={selected} disabled={saving || Boolean(drawingTile)}
              onChange={event => { setTileId(event.target.value); setDeleting(null); }}>
              {tileIds.map(tile => <option key={tile} value={tile}>{tileLabel(tile, labels)}</option>)}
            </select>
          </div>
          <label>Tile name
            <input value={labels[selected] ?? ''} placeholder={tileLabel(selected)} maxLength={80}
              disabled={saving || Boolean(drawingTile)}
              onChange={event => {
                const name = event.target.value;
                updateDraft(draft => ({ labels: { ...draft.labels, [selected]: name } }));
              }} />
          </label>
          <p className="muted">Tile ID <code>{selected}</code></p>
          {entry.saved.canSetClusterCheckIn && <div className="camera-config-actions">
            <button type="button" className="secondary"
              disabled={saving || Boolean(drawingTile) || Boolean(deleting) || entry.draft.checkInTile === selected}
              onClick={() => updateDraft(() => ({ checkInTile: selected }))}>
              {entry.draft.checkInTile === selected ? 'Cluster check-in tile' : 'Use as cluster check-in'}
            </button>
            {entry.saved.clusterId && entry.draft.checkInTile === selected && <button type="button" className="secondary"
              disabled={saving || Boolean(drawingTile)}
              onClick={() => updateDraft(() => ({ checkInTile: null }))}>Clear check-in assignment</button>}
          </div>}
          {!drawingTile && <p className="muted">Drag the area to move it, or drag a corner to reshape it. Use the arrow keys on a focused corner for fine adjustments.</p>}
          <div className="camera-config-actions">
            <button type="button" className="secondary" disabled={saving || Boolean(drawingTile)}
              onClick={() => { setDeleting(null); setDrawingTile(selected); }}>Draw rectangle</button>
            {selected !== entry.saved.checkInTile && selected !== entry.draft.checkInTile && <button type="button" className="secondary" disabled={saving || Boolean(drawingTile) || replacementTargets.includes(selected)}
              onClick={() => { setDeleting(selected); setReplacement(''); }}>Delete area</button>}
          </div>
          {deleting && <div className="form-field">
            {deletingRoutingArea && <>
              <p className="muted">{tileLabel(deleting, labels)} is used for routing. Choose an unassigned area on this camera to take its place.</p>
              {replacements.length ? <label>Replacement area
                <select value={replacement} onChange={event => setReplacement(event.target.value)}>
                  <option value="">Choose an area</option>
                  {replacements.map(tile => <option key={tile} value={tile}>{tileLabel(tile, labels)}</option>)}
                </select>
              </label> : <p className="muted">Use Add area to draw a replacement first.</p>}
            </>}
            <div className="camera-config-actions">
              <button type="button" className="secondary" disabled={deletingRoutingArea && !replacement}
                onClick={deleteArea}>Remove {tileLabel(deleting, labels)}</button>
              <button type="button" className="secondary" onClick={() => setDeleting(null)}>Cancel</button>
            </div>
          </div>}
          {entry.saved.canSetFloorTransfer && <>
            <label>WMS floor location
              <select value={entry.saved.floorLocations?.includes(labels[selected]) ? labels[selected] : ''} disabled={saving}
                onChange={event => {
                  const label = event.target.value;
                  updateDraft(draft => ({ labels: { ...draft.labels, [selected]: label } }));
                }}>
                <option value="">No WMS floor location</option>
                {entry.saved.floorLocations?.map(name => <option key={name}>{name}</option>)}
              </select>
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={transferTile === selected} disabled={saving}
                onChange={event => {
                  const tile = event.target.checked ? selected : null;
                  updateDraft(() => ({ floorTransferTile: tile }));
                }} />
              Use this area for inter-floor handoffs
            </label>
          </>}
          {(entry.saved.clusterId || entry.saved.canSetFloorTransfer) && <label>Connect area to route
            <select value={entry.draft.routeVia?.[selected] ?? ''} disabled={saving || Boolean(drawingTile)}
              onChange={event => {
                const tile = event.target.value || null;
                updateDraft(draft => ({ routeVia: { ...draft.routeVia, [selected]: tile } }));
              }}>
              <option value="">No added connection</option>
              {routeTargets.map(([tile, title]) => <option key={tile} value={tile}>{title}</option>)}
            </select>
          </label>}
          <label className="checkbox">
            <input type="checkbox" checked={visible.includes(selected)} disabled={saving}
              onChange={event => {
                const checked = event.target.checked;
                updateDraft(draft => ({ visibleTiles: checked ? [...draft.visibleTiles, selected] :
                  draft.visibleTiles.filter(tile => tile !== selected) }));
              }} />
            Show this area on live views
          </label>
          <div className="camera-config-actions">
            <button type="button" className="secondary" disabled={saving}
              onClick={() => updateDraft(() => ({ visibleTiles: [selected] }))}>Show only this area</button>
            <button type="button" className="secondary" disabled={saving}
              onClick={() => updateDraft(() => ({ visibleTiles: tileIds }))}>Show all areas</button>
          </div>
          {visible.length < tileIds.length && <p className="muted">Dashed outlines are hidden in live views.</p>}
        </> : <p className="muted">This camera has no configured areas.</p>}
        <div className="camera-config-actions">
          <button type="button" disabled={!dirty || saving || Boolean(drawingTile) || Boolean(deleting)} onClick={save}>{saving ? 'Saving…' : 'Save areas'}</button>
          <button type="button" className="secondary" disabled={!dirty || saving} onClick={() => {
            setDrawingTile(null);
            setDeleting(null);
            updateDraft(() => ({ ...entry.saved, removeTiles: {} }));
          }}>Discard changes</button>
        </div>
        {message && <p className="signal" role="status">{message}</p>}
      </div>
      <Camera key={activeId} camera={entry.camera} renderAreaEditor={() => (selected || drawingTile) && <AreaEditor
        tiles={tiles} labels={labels} visibleTiles={visible} routeVia={entry.draft.routeVia ?? {}}
        selected={selected} drawingTile={drawingTile} disabled={saving}
        onSelect={tile => { setTileId(tile); setDeleting(null); }} onFinishDrawing={finishDrawing}
        onEdit={(tile, points) => updateDraft(draft => ({ tiles: { ...draft.tiles, [tile]: points } }))} />} />
    </div>}
  </section>;
}
