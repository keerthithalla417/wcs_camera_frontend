import { gridTileName, tileLabel } from './tileOverlay.jsx';

import { useLayoutEffect, useRef } from 'react';
import { MonitorRouteBadges, monitorRouteTiles } from './monitorRouteTiles.jsx';
import { MapRouteArrows } from './mapRouteArrows.jsx';

function floorRows(polygons) {
  const tiles = Object.entries(polygons).map(([id, points]) => {
    const [x, y] = points.reduce(([sx, sy], [px, py]) => [sx + px, sy + py], [0, 0]);
    return { id, x: x / points.length, y: y / points.length };
  }).sort((left, right) => left.y - right.y);
  const rows = [];
  for (const tile of tiles) {
    const row = rows.at(-1);
    if (row && tile.y - row[0].y < .12) row.push(tile);
    else rows.push([tile]);
  }
  return rows.map(row => row.sort((left, right) => left.x - right.x));
}

export function ClusterTileGrid({
  cameras, polygons, labels, locationsByTile, anchorTile, visit, guide, occupiedTiles, workerName, workersByTile,
  monitorRoutes, onSelectCamera, routeMapColumns,
}) {
  const scroller = useRef(null);
  const focusedTile = useRef(null);
  const lastSeen = !visit?.currentTile && Boolean(visit?.lastConfirmedTile);
  const focusTile = visit?.currentTile ?? visit?.lastConfirmedTile ?? anchorTile;
  const path = (lastSeen ? guide?.lastConfirmedTilePath : guide?.tilePath ?? visit?.exitTilePath) ?? [];
  const steps = new Map(path.map((id, index) => [id, index + 1]));
  const currentStep = steps.get(focusTile) ?? 0;
  const arrows = (monitorRoutes ?? [{ path, lastSeen }]).filter(route => route.path.length > 1);
  const blocked = new Set(occupiedTiles);
  const routesByTile = monitorRouteTiles(monitorRoutes);
  const markerColor = monitorRoutes?.find(route => route.id === visit?.id)?.color;
  const cameraGrids = cameras.map(camera => {
    const rows = floorRows(polygons[camera.id] ?? {});
    return { camera, rows: camera.id === 'rtsp-121' ? rows.reverse() : rows };
  }).filter(({ rows }) => rows.length);
  const cameraByTile = new Map(cameras.flatMap(camera =>
    Object.keys(polygons[camera.id] ?? {}).map(tile => [tile, camera])));
  const routeColumns = (routeMapColumns ?? []).map(column =>
    column.map(tile => cameraByTile.has(tile) ? tile : null)).filter(column => column.some(Boolean));
  const positioned = new Set(routeColumns.flat());
  const extraColumns = cameraGrids.flatMap(({ rows }) =>
    rows.map(row => row.map(({ id }) => id).filter(id => !positioned.has(id))).filter(row => row.length));
  const maxColumns = Math.max(1, ...cameraGrids.flatMap(({ rows }) => rows.map(row => row.length)));

  useLayoutEffect(() => {
    const scroll = scroller.current;
    const tile = focusedTile.current;
    if (!tile) return;
    function followTile() {
      const bounds = scroll.getBoundingClientRect();
      const { left, right, width } = tile.getBoundingClientRect();
      if (left < bounds.left || right > bounds.right) {
        scroll.scrollLeft += left - bounds.left - (scroll.clientWidth - width) / 2;
      }
    }
    followTile();
    const resize = new ResizeObserver(followTile);
    resize.observe(scroll);
    return () => resize.disconnect();
  }, [focusTile, routeColumns.length]);

  function renderTile(id) {
    const checkIn = id === anchorTile;
    const current = id === visit?.currentTile;
    const lastPosition = lastSeen && id === visit.lastConfirmedTile;
    const workers = workersByTile?.get(id) ?? [];
    const isBlocked = blocked.has(id);
    const step = steps.get(id);
    const next = !monitorRoutes && !lastSeen && step === 2;
    const destination = id === guide?.destinationTile;
    const routes = routesByTile.get(id);
    const visited = !monitorRoutes && !current && Boolean(step) && step <= currentStep;
    const unvisited = !monitorRoutes && Boolean(step) && step > currentStep;
    const workerColor = ((current || lastPosition) ? markerColor : undefined) ?? workers[0]?.color;
    const color = workerColor ?? routes?.[0]?.color;
    const gridName = gridTileName(id, labels);
    const name = checkIn ? 'Check-in' : gridName ?? tileLabel(id);
    const kind = [checkIn && 'aisle-gate', step && 'route', isBlocked && 'blocked', current && 'current',
      lastPosition && 'last-seen', destination && 'destination', color && 'monitor-route-tile',
      workerColor && 'monitor-worker-tile', visited && 'visited', unvisited && 'unvisited'];
    return <div key={id} data-tile-id={id} ref={id === focusTile ? focusedTile : undefined}
      title={cameraByTile.get(id)?.name}
      className={`aisle-tile ${kind.filter(Boolean).join(' ')}`}
      style={color ? { '--monitor-color': color } : undefined}>
      {!monitorRoutes && step && <span className="aisle-step" title={`Route step ${step}`}>{step}</span>}
      <span className="aisle-label">{name}</span>
      {locationsByTile?.[id]?.length > 0 && <small className="aisle-location-label">
        {locationsByTile[id].join(' · ')}
      </small>}
      {!checkIn && gridName && <small className="muted">{tileLabel(id)}</small>}
      {(current || lastPosition) && <span className={markerColor ? 'aisle-worker-name' : 'cluster-person-marker'}
        style={markerColor ? { backgroundColor: markerColor } : undefined}>
        <span aria-hidden="true">&#128119;</span> {workerName ?? visit.workerId}{lastPosition && ' (Last seen)'}
      </span>}
      {workers.map(worker => <span key={worker.id} className="aisle-worker-name" title={worker.name}
        style={{ backgroundColor: worker.color }}>
        <span aria-hidden="true">&#128119; </span>{worker.name}{worker.lastSeen && ' (Last seen)'}
      </span>)}
      {isBlocked && <span className="aisle-blocked">Blocked</span>}
      {!monitorRoutes && destination && <span className="aisle-state">{guide.arrived ? 'Reached' : 'Destination'}</span>}
      {next && !destination && <span className="aisle-state cluster-next-step">Next tile</span>}
      <MonitorRouteBadges routes={routes} />
    </div>;
  }

  if (routeColumns.length) {
    const columns = [...routeColumns, ...extraColumns];
    const lanes = Math.max(2, ...columns.map(column => column.length));
    return <>
      <div className="panel-title live-floor-map-header">
        <h2>Live floor map</h2>
        <p className="muted">{positioned.size} positioned grids</p>
      </div>
      <ul className="live-floor-map-legend">
        <li className="legend-current">Current</li>
        <li className="legend-visited">Visited</li>
        <li className="legend-unvisited">Unvisited</li>
        <li className="legend-not-mapped">Not mapped</li>
      </ul>
      <div className="camera-selector" role="group" aria-label="Open live camera">
        {cameraGrids.map(({ camera }) => <button type="button" className="secondary" key={camera.id}
          onClick={() => onSelectCamera(camera.id)}>{camera.name}</button>)}
      </div>
      <div className="map-scroll cluster-tile-scroll" ref={scroller} role="region" aria-label="Horizontal floor routes" tabIndex={0}>
        <div className="horizontal-route-map" style={{ '--route-columns': columns.length, '--route-lanes': lanes }}>
          {columns.flatMap((column, index) => Array.from({ length: lanes }, (_, lane) => {
            const id = column[lane];
            const isGap = lane >= column.length;
            return <div key={id ?? `gap-${index}-${lane}`} className="horizontal-route-cell"
              style={{ gridColumn: index + 1, gridRow: lane + 1 }} aria-hidden={id ? undefined : true}>
              {id ? renderTile(id) : !isGap && <div className="aisle-tile not-mapped" />}
            </div>;
          }))}
          {arrows.length > 0 && <MapRouteArrows routes={arrows} orthogonal />}
        </div>
      </div>
    </>;
  }

  return <div className="map-scroll cluster-tile-scroll" ref={scroller} role="region" aria-label="Cluster tile routes" tabIndex={0}>
    <div className="cluster-tile-grids" style={{ '--cluster-max-columns': maxColumns }}>
      {cameraGrids.map(({ camera, rows }) => <section className="aisle-camera cluster-tile-grid" key={camera.id}>
        <h3><span>{camera.name}</span><button type="button" onClick={() => onSelectCamera(camera.id)}>Live camera</button></h3>
        {rows.map(row => <div key={row[0].id} className="cluster-tile-row" style={{ '--row-tiles': row.length }}>
          {row.map(({ id }) => renderTile(id))}
        </div>)}
      </section>)}
      {arrows.length > 0 && <MapRouteArrows routes={arrows} />}
    </div>
  </div>;
}
