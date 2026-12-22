import { memo, useEffect, useId, useMemo, useLayoutEffect, useRef } from 'react';
import { tileLabel } from './tileOverlay.jsx';
import { layoutMapTiles } from './mapTileLayout.js';
import warehouseFloorBackground from '../images/Warehouse entry gate and check-in.png';

const ZONE_WIDTH = 600;
const MAP_HEIGHT = 520;
const FLOOR_TOP = 48;
const FLOOR_HEIGHT = 450;
const EMPTY_PATH = [];
const TILES_WITHOUT_RACKS = new Set([
  'TILE_10', 'TILE_12', 'TILE_13', 'TILE_15',
  'TILE_16', 'TILE_18', 'TILE_19', 'TILE_21',
]);
const TILES_WITH_STORAGE_TAGS = new Set([
  'TILE_1', 'TILE_3', 'TILE_4', 'TILE_6', 'TILE_7', 'TILE_9',
]);

const TASK_MARKERS = {
  pick: { label: 'Pick', icon: '📦', style: 'pick' },
  receive: { label: 'Receive', icon: '📥', style: 'receive' },
  putaway: { label: 'Putaway', icon: '📍', style: 'putaway' },
  replenishment: { label: 'Replenish', icon: '🔄', style: 'replenishment' },
  count: { label: 'Count', icon: '📋', style: 'count' },
};

function taskMarker(taskType) {
  if (!taskType) return null;
  const type = taskType.toLowerCase().replace(/[^a-z0-9]/g, '');
  switch (type) {
    case 'pick':
    case 'picking': return TASK_MARKERS.pick;
    case 'receive':
    case 'receiving':
    case 'receipt': return TASK_MARKERS.receive;
    case 'put':
    case 'putaway': return TASK_MARKERS.putaway;
    case 'replenish':
    case 'replenishment': return TASK_MARKERS.replenishment;
    case 'count':
    case 'cyclecount': return TASK_MARKERS.count;
    default: return { label: taskType.replace(/_/g, ' '), icon: '📋', style: 'other' };
  }
}

function WorkerMarker({ name, lastSeen, task, color, compact }) {
  const activity = taskMarker(task?.taskType);
  const quantity = task?.quantity;
  return <div className={`aisle-worker${compact ? ' compact' : ''}${lastSeen ? ' marker-last-seen' : ''}`}>
    {activity && <span className={`aisle-activity ${activity.style}`}>
      <span aria-hidden="true">{activity.icon}</span>{activity.label}
      {quantity != null && quantity !== '' && <span aria-label={`Quantity ${quantity}`}>{quantity}</span>}
    </span>}
    <span className="aisle-avatar" style={{ borderColor: color }} aria-hidden="true">👷</span>
    <span className="aisle-worker-name" style={{ backgroundColor: color }} title={name}>{name}</span>
    {lastSeen && <span className="aisle-last-seen">Last seen</span>}
  </div>;
}

function samePoints(left, right) {
  return left === right || (left?.length === right?.length &&
    left.every((point, index) => point[0] === right[index][0] && point[1] === right[index][1]));
}

function sameBins(left = [], right = []) {
  return left === right || (left.length === right.length && left.every((bin, index) =>
    bin.id === right[index].id && bin.name === right[index].name));
}

function sameOperators(left = [], right = []) {
  return left === right || (left.length === right.length && left.every((operator, index) => {
    const other = right[index];
    return operator.name === other.name && operator.color === other.color &&
      operator.lastSeen === other.lastSeen && operator.task === other.task;
  }));
}

function polygonBounds(points) {
  return points.reduce((bounds, [x, y]) => ({
    left: Math.min(bounds.left, x),
    top: Math.min(bounds.top, y),
    right: Math.max(bounds.right, x),
    bottom: Math.max(bounds.bottom, y),
  }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
}

function StorageRack({ bin, x, y, width, height, destination, outside = false, tag = false }) {
  const description = tag ? `Storage tag ${bin.name}` : `${outside ? 'Adjacent storage' : 'Storage'} rack ${bin.name}`;
  return <g className={`warehouse-map-bin${outside ? ' warehouse-map-bin-outside' : ''}${tag ? ' is-tag' : ''}${destination ? ' is-destination' : ''}`}
    role="img" aria-label={description}>
    <title>{description}</title>
    <rect x={x} y={y} width={width} height={height} rx={tag ? 2 : 0} />
    {!tag && <path className="warehouse-map-bin-frame"
      d={`M${x + 4} ${y + 3}V${y + height - 3}M${x + width - 4} ${y + 3}V${y + height - 3}M${x + 2} ${y + height - 3}H${x + width - 2}`} />}
    <text x={x + width / 2} y={y + height / 2 + 4} textAnchor="middle"
      textLength={Math.min(width - 16, bin.name.length * 8)} lengthAdjust="spacingAndGlyphs">{bin.name}</text>
  </g>;
}

const MapTile = memo(function MapTile({
  id, points, offsetX, label, bins, gate, current, lastSeen, occupied, route, destination,
  routeStep, operators, conveyor, sensorActive, destinationBinId, tileRef, rackSide,
}) {
  const polygonPoints = points.map(([x, y]) =>
    `${(offsetX + x * ZONE_WIDTH).toFixed(2)},${(FLOOR_TOP + y * FLOOR_HEIGHT).toFixed(2)}`).join(' ');
  const xs = points.map(([x]) => offsetX + x * ZONE_WIDTH);
  const ys = points.map(([, y]) => FLOOR_TOP + y * FLOOR_HEIGHT);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const centerX = xs.reduce((sum, value) => sum + value, 0) / points.length;
  const centerY = ys.reduce((sum, value) => sum + value, 0) / points.length;
  const width = right - left;
  const binGap = 4;
  const binWidth = Math.max(1, width - 20);
  const binHeight = Math.min(20, (bottom - top - 42 - Math.max(0, bins.length - 1) * binGap) / Math.max(1, bins.length));
  const binY = top + 34;
  const operatorY = bins.length ? top + 15 : bottom - Math.max(17, (bottom - top) * .18);
  const labelY = bins.length ? top + 22 : centerY + 5;
  const labelX = bins.length && operators.length ? centerX - 10 : centerX;
  const labelWidth = Math.max(24, Math.min(width * (bins.length && operators.length ? .5 : .78), label.length * 9));
  const kind = [
    gate && 'check-in',
    current && 'active',
    lastSeen && 'last-seen',
    occupied && 'occupied',
    route && 'planned-route',
    destination && 'destination',
    conveyor && `conveyor-${conveyor}${sensorActive ? ' sensor-active' : ''}`,
  ].filter(Boolean).join(' ');
  const description = [
    label,
    bins.length && `Storage ${bins.map(bin => bin.name).join(', ')}`,
    current && 'Active tile',
    lastSeen && 'Last confirmed position',
    occupied && 'Operator detected',
    route && 'Planned route',
    destination && 'Destination',
    conveyor && `Conveyor ${conveyor}`,
  ].filter(Boolean).join('. ');

  return <g ref={tileRef} className={`warehouse-svg-tile ${kind}`} data-tile-id={id} role="img" aria-label={description}>
    <title>{description}</title>
    <polygon points={polygonPoints} vectorEffect="non-scaling-stroke" />
    {routeStep != null && <g className="warehouse-map-step" transform={`translate(${left + 14} ${top + 14})`}>
      <circle r="12" />
      <text y="4">{routeStep}</text>
    </g>}
    <text className="warehouse-map-tile-label" x={labelX} y={labelY} textAnchor="middle"
      textLength={labelWidth} lengthAdjust="spacingAndGlyphs">{label}</text>
    {bins.length > 0 && bins.map((bin, index) => {
      const x = centerX - binWidth / 2;
      const y = binY + index * (binHeight + binGap);
      const tag = TILES_WITH_STORAGE_TAGS.has(id);
      const tagWidth = Math.min(50, binWidth);
      if (TILES_WITHOUT_RACKS.has(id)) return <g className="warehouse-map-bin" key={bin.id}
        aria-label={`Storage location ${bin.name}`}>
        <text x={centerX} y={y + binHeight / 2 + 4} textAnchor="middle"
          textLength={Math.min(binWidth - 16, bin.name.length * 8)}
          lengthAdjust="spacingAndGlyphs">{bin.name}</text>
      </g>;
      return <g key={bin.id}>
        <StorageRack bin={bin} x={tag ? centerX - tagWidth / 2 : x} y={y}
          width={tag ? tagWidth : binWidth} height={binHeight}
          destination={bin.id === destinationBinId} tag={tag} />
        {rackSide && <StorageRack bin={bin}
          x={rackSide === 'left' ? left - binWidth - 16 : rackSide === 'right' ? right + 16 : x}
          y={rackSide === 'top' ? top - 16 - bins.length * (binHeight + binGap) + index * (binHeight + binGap) :
            rackSide === 'bottom' ? bottom + 16 + index * (binHeight + binGap) : y}
          width={binWidth} height={binHeight} destination={bin.id === destinationBinId} outside />}
      </g>;
    })}
    {conveyor && <g className="warehouse-map-conveyor-label" transform={`translate(${centerX} ${bottom - 8})`}>
      <circle cx={-34} cy="-4" r="4" />
      <text textAnchor="middle">{conveyor === 'entry' ? 'Conveyor entry' : 'Conveyor exit'}</text>
    </g>}
    {operators.map((operator, index) => {
      const x = bins.length ? right - 13 - index * 26 :
        operators.length === 1 ? centerX : centerX + (index - (operators.length - 1) / 2) * 28;
      const y = conveyor ? top + 18 : operatorY;
      return <g className={`warehouse-map-operator${operator.lastSeen ? ' is-last-seen' : ''}`}
        key={`${operator.name ?? 'operator'}-${index}`} transform={`translate(${x} ${y})`}>
        <title>{operator.name ? `${operator.name}${operator.lastSeen ? ' (last seen)' : ''}` : 'Operator detected'}</title>
        <circle className="operator-marker" r="11" fill={operator.color ?? undefined} />
        <circle className="operator-head" cy="-3.5" r="2.7" />
        <path className="operator-body" d="M-5 6a5 5 0 0 1 10 0" />
        {operator.name && <text className="warehouse-map-operator-name" y={bins.length ? -16 : 24} textAnchor="middle">{operator.name}</text>}
        {operator.task && <text className="warehouse-map-operator-task" y={bins.length ? -28 : operator.name ? 36 : 24}
          textAnchor="middle">{operator.task}</text>}
      </g>;
    })}
  </g>;
}, (previous, next) => previous.id === next.id &&
  samePoints(previous.points, next.points) && previous.offsetX === next.offsetX &&
  previous.label === next.label && sameBins(previous.bins, next.bins) &&
  previous.gate === next.gate && previous.current === next.current &&
  previous.lastSeen === next.lastSeen && previous.occupied === next.occupied &&
  previous.route === next.route && previous.destination === next.destination &&
  previous.routeStep === next.routeStep && sameOperators(previous.operators, next.operators) &&
  previous.conveyor === next.conveyor && previous.sensorActive === next.sensorActive &&
  previous.rackSide === next.rackSide &&
  previous.tileRef === next.tileRef && previous.destinationBinId === next.destinationBinId);

function CameraZone({ camera, index, report, offsetX, width, onSelectCamera, hasTiles }) {
  const name = camera.name ?? camera.id;
  const status = report ? report.online ? `Online (${report.people ?? 0})` : 'Offline' : 'Status unavailable';
  const statusClass = report ? report.online ? 'online' : 'offline' : 'unknown';
  return <g className={`warehouse-map-zone zone-${index % 3 + 1}`}>
    {index > 0 && <line className="warehouse-map-zone-separator" x1={offsetX} x2={offsetX}
      y1="10" y2={MAP_HEIGHT - 10} vectorEffect="non-scaling-stroke" aria-hidden="true" />}
    <g className="warehouse-map-camera" role="button" tabIndex="0"
      aria-label={`View live camera ${name}. ${status}`}
      onClick={() => onSelectCamera(camera.id)}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelectCamera(camera.id);
        }
      }}>
      <rect x={offsetX + 12} y="8" width={width - 24} height="35" rx="2" />
      <circle className={statusClass} cx={offsetX + 26} cy="25" r="5" />
      <text x={offsetX + 40} y="23"
        textLength={Math.min(width - 64, `Zone ${index + 1} · ${name}`.length * 8)}
        lengthAdjust="spacingAndGlyphs">{`Zone ${index + 1} · ${name}`}</text>
      <text className="warehouse-map-camera-status" x={offsetX + 40} y="37">{status}</text>
      <title>{`Open live camera ${name}. ${status}`}</title>
    </g>
    {!hasTiles && <text className="warehouse-map-empty" x={offsetX + width / 2}
      y={MAP_HEIGHT / 2} textAnchor="middle">No calibrated tiles</text>}
  </g>;
}

export function ConveyorLights({ cameras, signals }) {
  return cameras.filter(camera => signals?.[camera.id]).map(camera =>
    <aside key={camera.id} className="aisle-conveyor-signals">
      <h3>Conveyor lights</h3>
      <p>{camera.name ?? camera.id}</p>
      {['entry', 'exit'].filter(key => signals[camera.id][key]).map(key => {
        const { active } = signals[camera.id][key];
        return <div key={key} className={`conveyor-signal ${key}${active ? ' active' : ''}`}>
          <span className="conveyor-signal-glow" aria-hidden="true" />
          <strong>{key === 'entry' ? 'Entry' : 'Exit'}</strong>
          <small>{active ? 'Object detected' : 'No object detected'}</small>
        </div>;
      })}
    </aside>);
}

export function AisleMap({ layout, polygons, cameraReports, visit, stop, task, anchorTile, personAtCheckIn, follow, workerName, occupiedTiles, workersByTile, monitorRoutes, otherPersonTiles, conveyorSignals, onSelectCamera }) {
  const scroller = useRef(null);
  const current = useRef(null);
  const mapId = useId().replaceAll(':', '');
  const cameras = layout.cameras ?? [];
  const binsByTile = useMemo(() => {
    const result = new Map();
    for (const bin of layout.bins ?? []) {
      if (!bin.tileId) continue;
      if (!result.has(bin.tileId)) result.set(bin.tileId, []);
      result.get(bin.tileId).push({ id: bin.id, name: bin.name ?? bin.id });
    }
    return result;
  }, [layout.bins]);
  const tiles = useMemo(() => layoutMapTiles(cameras.flatMap(camera => Object.entries(polygons?.[camera.id] ?? {})
    .filter(([, points]) => Array.isArray(points) && points.length >= 3 &&
      points.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)))
    .map(([id, points]) => ({
      id, points, cameraId: camera.id,
    }))), layout.aisle, anchorTile), [cameras, polygons, layout.aisle, anchorTile]);
  const boundsByCamera = useMemo(() => {
    const result = new Map();
    for (const tile of tiles) {
      const tileBounds = polygonBounds(tile.points);
      const bounds = result.get(tile.cameraId) ?? {
        left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity,
      };
      bounds.left = Math.min(bounds.left, tileBounds.left);
      bounds.top = Math.min(bounds.top, tileBounds.top);
      bounds.right = Math.max(bounds.right, tileBounds.right);
      bounds.bottom = Math.max(bounds.bottom, tileBounds.bottom);
      result.set(tile.cameraId, bounds);
    }
    return result;
  }, [tiles]);
  const hasConveyorTiles = tiles.some(({ id }) => {
    const label = (layout.tileLabels?.[id] ?? id).toLowerCase().replace(/[_-]+/g, ' ');
    return label.includes('conveyor') && (label.includes('entry') || label.includes('exit'));
  });
  const conveyorCamera = cameras.length === 3 && !hasConveyorTiles &&
    boundsByCamera.has(cameras[2].id) ? cameras[2] : null;
  const conveyorBounds = conveyorCamera && boundsByCamera.get(conveyorCamera.id);
  const conveyorStartX = conveyorBounds ? Math.max(.08, conveyorBounds.left - .07) : 0;
  const conveyorEndX = conveyorBounds ? Math.min(.92, conveyorBounds.right + .07) : 0;
  const conveyorStartY = conveyorBounds ? Math.min(.82, conveyorBounds.bottom + .025) : 0;
  const conveyorEndY = conveyorBounds ? Math.min(.96, conveyorStartY + .14) : 0;
  const conveyorY = FLOOR_TOP + conveyorStartY * FLOOR_HEIGHT;
  const conveyorWidth = (conveyorEndX - conveyorStartX) * ZONE_WIDTH;
  const conveyorHeight = (conveyorEndY - conveyorStartY) * FLOOR_HEIGHT;
  const conveyorCenterY = conveyorY + conveyorHeight / 2;
  const exitSignal = conveyorCamera && conveyorSignals?.[conveyorCamera.id]?.exit;
  const entrySignal = conveyorCamera && conveyorSignals?.[conveyorCamera.id]?.entry;
  const checkInTile = tiles.find(tile => tile.cameraId === cameras[0]?.id &&
    (tile.id === anchorTile || tile.id.toUpperCase() === 'CHECKIN'));
  const hasTile42 = tiles.some(({ id }) => {
    const label = (layout.tileLabels?.[id] ?? id).toLowerCase().replace(/[_-]+/g, ' ');
    return /\b42\b/.test(label);
  });
  const checkInBounds = checkInTile && polygonBounds(checkInTile.points);
  const tile42 = !hasTile42 && checkInBounds ? (() => {
    const checkInWidth = checkInBounds.right - checkInBounds.left;
    const checkInHeight = checkInBounds.bottom - checkInBounds.top;
    const width = checkInWidth;
    const height = checkInHeight * .65;
    const left = checkInBounds.left;
    const top = checkInBounds.top - height - .012;
    return {
      cameraId: checkInTile.cameraId,
      points: [
        [left, top],
        [left + width, top],
        [left + width, top + height],
        [left, top + height],
      ],
    };
  })() : null;
  const rotationBoundsByCamera = new Map(cameras.slice(0, 3).flatMap(camera => {
    const bounds = boundsByCamera.get(camera.id);
    if (!bounds) return [];
    return [[camera.id, polygonBounds([
      [bounds.left, bounds.top], [bounds.right, bounds.bottom],
      ...(tile42?.cameraId === camera.id ? tile42.points : []),
    ])]];
  }));
  function displayPoints(cameraId, points) {
    const bounds = rotationBoundsByCamera.get(cameraId);
    if (!bounds) return points;
    const rotationCenterX = (bounds.left + bounds.right) * ZONE_WIDTH / 2;
    const rotationCenterY = FLOOR_TOP + (bounds.top + bounds.bottom) * FLOOR_HEIGHT / 2;
    return points.map(([x, y]) => [
      (ZONE_WIDTH / 2 + FLOOR_TOP + y * FLOOR_HEIGHT - rotationCenterY) / ZONE_WIDTH,
      (FLOOR_HEIGHT / 2 - x * ZONE_WIDTH + rotationCenterX) / FLOOR_HEIGHT,
    ]);
  }
  const tile42Points = tile42 && displayPoints(tile42.cameraId, tile42.points);
  const cameraFrames = new Map();
  const cameraOffsets = new Map();
  let viewWidth = 0;
  for (const camera of cameras) {
    if (!rotationBoundsByCamera.has(camera.id)) {
      cameraFrames.set(camera.id, { offsetX: viewWidth, width: ZONE_WIDTH });
      cameraOffsets.set(camera.id, viewWidth);
      viewWidth += ZONE_WIDTH;
      continue;
    }
    const points = tiles.filter(tile => tile.cameraId === camera.id)
      .flatMap(tile => displayPoints(camera.id, tile.points));
    if (tile42?.cameraId === camera.id) points.push(...tile42Points);
    if (conveyorCamera?.id === camera.id) {
      points.push(...displayPoints(camera.id, [
        [conveyorStartX, conveyorStartY],
        [conveyorEndX, conveyorEndY],
      ]));
      // Leave room for the upright sensor labels beside the rotated conveyor.
      const labelPoints = displayPoints(camera.id, [
        [conveyorStartX, conveyorEndY + 15 / FLOOR_HEIGHT],
        [conveyorEndX, conveyorEndY + 15 / FLOOR_HEIGHT],
      ]);
      points.push(...labelPoints.map(([x, y]) => [x + 100 / ZONE_WIDTH, y]));
    }
    const bounds = points.length ? polygonBounds(points) : { left: 0, right: 0 };
    const contentWidth = (bounds.right - bounds.left) * ZONE_WIDTH;
    const width = Math.max(240, contentWidth + 32);
    cameraFrames.set(camera.id, { offsetX: viewWidth, width });
    cameraOffsets.set(camera.id, viewWidth + (width - contentWidth) / 2 - bounds.left * ZONE_WIDTH);
    viewWidth += width;
  }
  if (!cameras.length) viewWidth = ZONE_WIDTH;
  const conveyorOffsetX = cameraOffsets.get(conveyorCamera?.id) ?? 0;
  const conveyorX = conveyorOffsetX + conveyorStartX * ZONE_WIDTH;
  const conveyorRotationBounds = rotationBoundsByCamera.get(conveyorCamera?.id);
  const conveyorTransform = conveyorRotationBounds
    ? `translate(${conveyorOffsetX + ZONE_WIDTH / 2} ${FLOOR_TOP + FLOOR_HEIGHT / 2}) rotate(-90) translate(${
      -conveyorOffsetX - (conveyorRotationBounds.left + conveyorRotationBounds.right) * ZONE_WIDTH / 2} ${
      -FLOOR_TOP - (conveyorRotationBounds.top + conveyorRotationBounds.bottom) * FLOOR_HEIGHT / 2})`
    : undefined;
  const cameraByTile = useMemo(() => new Map(tiles.map(tile => [tile.id, tile.cameraId])), [tiles]);
  const lastSeen = !visit?.currentTile && Boolean(visit?.lastConfirmedTile);
  const path = lastSeen ? (stop?.lastConfirmedTilePath ?? EMPTY_PATH) : (stop?.tilePath ?? visit?.exitTilePath ?? EMPTY_PATH);
  const activeRoutes = monitorRoutes ?? [{ path, lastSeen }];
  const markerColor = activeRoutes.find(route => route.id === visit?.id)?.color;
  const occupied = useMemo(() => new Set(occupiedTiles ?? []), [occupiedTiles]);
  const currentTile = visit?.currentTile ?? visit?.lastConfirmedTile ?? (personAtCheckIn && !monitorRoutes ? anchorTile : null);
  const operatorsByTile = new Map();
  function addOperator(tileId, operator) {
    if (!tileId) return;
    if (!operatorsByTile.has(tileId)) operatorsByTile.set(tileId, []);
    operatorsByTile.get(tileId).push(operator);
  }
  if (visit && currentTile) addOperator(currentTile, {
    name: workerName ?? visit.workerId, color: markerColor, lastSeen,
    task: task?.taskType ? `${task.taskType.replaceAll('_', ' ')}${task.quantity ? ` · Qty ${task.quantity}` : ''}` : '',
  });
  if (personAtCheckIn && !visit && anchorTile) addOperator(anchorTile, { name: '', color: '', lastSeen: false, task: '' });
  for (const [tileId, workers] of workersByTile ?? []) {
    for (const worker of workers) addOperator(tileId, {
      name: worker.name, color: worker.color, lastSeen: worker.lastSeen, task: '',
    });
  }
  for (const tileId of occupied) {
    if (!operatorsByTile.has(tileId)) addOperator(tileId, { name: '', color: '', lastSeen: false, task: '' });
  }

  const routeSteps = new Map();
  if (!monitorRoutes) path.forEach((id, index) => {
    if (!routeSteps.has(id)) routeSteps.set(id, index + 1);
  });
  const routeTiles = new Set(activeRoutes.flatMap(route => route.path ?? []));
  const destinations = new Set(activeRoutes.map(route => route.destination).filter(Boolean));
  if (stop?.destinationTile) destinations.add(stop.destinationTile);
  if (path.length > 1) destinations.add(path.at(-1));
  const centers = new Map(tiles.map(tile => {
    const offsetX = cameraOffsets.get(tile.cameraId) ?? 0;
    const points = displayPoints(tile.cameraId, tile.points);
    return [tile.id, {
      x: points.reduce((sum, [x]) => sum + offsetX + x * ZONE_WIDTH, 0) / points.length,
      y: points.reduce((sum, [, y]) => sum + FLOOR_TOP + y * FLOOR_HEIGHT, 0) / points.length,
    }];
  }));
  useEffect(() => {
    if (!follow || !current.current) return;
    const scroll = scroller.current;
    const { left, right, width } = current.current.getBoundingClientRect();
    const bounds = scroll.getBoundingClientRect();
    if (left < bounds.left || right > bounds.right) {
      scroll.scrollLeft += left - bounds.left - (scroll.clientWidth - width) / 2;
    }
  }, [follow, currentTile]);

  return <div className="warehouse-map-layout">
    <div className="map-scroll warehouse-map-scroll" ref={scroller} role="region"
      aria-label="Warehouse floor map. Scroll horizontally to view all camera zones." tabIndex={0}>
      <svg className="warehouse-floor-svg" style={{ '--warehouse-map-min-width': `${Math.min(viewWidth, 900)}px` }}
        viewBox={`0 0 ${viewWidth} ${MAP_HEIGHT}`}
        role="group" aria-label="Warehouse floor plan" preserveAspectRatio="xMidYMid meet">
        <defs>
          {conveyorCamera && <marker id={`${mapId}-conveyor-arrow`} viewBox="0 0 10 10"
            refX="8" refY="5" markerWidth="10" markerHeight="10"
            markerUnits="userSpaceOnUse" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#f3cd6a" />
          </marker>}
          {activeRoutes.map((route, index) => <marker key={`${route.id ?? 'route'}-${index}`}
            id={`${mapId}-route-arrow-${index}`} viewBox="0 0 10 10" refX="8" refY="5"
            markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill={route.color ?? (route.lastSeen ? '#c83e49' : '#078f7d')} />
          </marker>)}
        </defs>
        <rect className="warehouse-map-background" width={viewWidth} height={MAP_HEIGHT} />
        <image className="warehouse-map-background-image" href={warehouseFloorBackground}
          x="0" y="0" width={viewWidth} height={MAP_HEIGHT}
          preserveAspectRatio="none" aria-hidden="true" />
        {cameras.map((camera, index) => <CameraZone key={camera.id} camera={camera} index={index}
          report={cameraReports?.[camera.id]} offsetX={cameraFrames.get(camera.id).offsetX}
          width={cameraFrames.get(camera.id).width}
          onSelectCamera={onSelectCamera}
          hasTiles={Object.keys(polygons?.[camera.id] ?? {}).length > 0} />)}
        {tile42 && <g className="warehouse-map-reference-tile" role="img" aria-label="Tile 42">
          <title>Tile 42, placed from the camera reference</title>
          <polygon points={tile42Points.map(([x, y]) =>
            `${(cameraOffsets.get(tile42.cameraId) ?? 0) + x * ZONE_WIDTH},${FLOOR_TOP + y * FLOOR_HEIGHT}`).join(' ')} />
          <text x={(cameraOffsets.get(tile42.cameraId) ?? 0) +
            tile42Points.reduce((sum, [x]) => sum + x * ZONE_WIDTH, 0) / tile42Points.length}
            y={FLOOR_TOP + tile42Points.reduce((sum, [, y]) => sum + y * FLOOR_HEIGHT, 0) / tile42Points.length + 5}
            textAnchor="middle">42</text>
        </g>}
        {tiles.map(({ id, points, cameraId }) => {
          const label = id === anchorTile && id === 'CHECKIN' ? 'Check-in' : tileLabel(id, layout.tileLabels);
          const lowerLabel = (layout.tileLabels?.[id] ?? id).toLowerCase();
          const conveyor = lowerLabel.includes('conveyor') && lowerLabel.includes('entry') ? 'entry' :
            lowerLabel.includes('conveyor') && lowerLabel.includes('exit') ? 'exit' : null;
          const signal = conveyor && conveyorSignals?.[cameraId]?.[conveyor];
          const live = id === currentTile;
          const bounds = polygonBounds(points);
          const cameraBounds = boundsByCamera.get(cameraId);
          const rackSide = bounds.left === cameraBounds.left ? 'left' :
            bounds.right === cameraBounds.right ? 'right' : null;
          const displayRackSide = rotationBoundsByCamera.has(cameraId)
            ? rackSide === 'left' ? 'bottom' : rackSide === 'right' ? 'top' : null
            : rackSide;
          return <MapTile key={id} id={id} points={displayPoints(cameraId, points)} offsetX={cameraOffsets.get(cameraId) ?? 0}
            label={label} bins={binsByTile.get(id) ?? []} gate={id === anchorTile} current={live && !lastSeen}
            lastSeen={live && lastSeen} occupied={occupied.has(id)} route={routeTiles.has(id)}
            destination={destinations.has(id)} routeStep={routeSteps.get(id)}
            operators={operatorsByTile.get(id) ?? []} conveyor={conveyor} sensorActive={Boolean(signal?.active)}
            destinationBinId={task?.binId} rackSide={displayRackSide}
            tileRef={live ? current : undefined} />;
        })}
        {activeRoutes.map((route, index) => {
          const routePoints = (route.path ?? []).map(id => centers.get(id)).filter(Boolean);
          return routePoints.length > 1 && <polyline key={`${route.id ?? 'route'}-${index}`}
            className={`warehouse-map-route${route.lastSeen ? ' is-last-seen' : ''}`}
            points={routePoints.map(point => `${point.x},${point.y}`).join(' ')}
            stroke={route.color ?? (route.lastSeen ? '#c83e49' : undefined)}
            markerEnd={`url(#${mapId}-route-arrow-${index})`} />;
        })}
        {conveyorCamera && <g className="warehouse-map-conveyor" role="group"
          transform={conveyorTransform}
          aria-label={conveyorTransform ? 'Conveyor from entry at the top to exit at the bottom' :
            'Conveyor from entry on the right to exit on the left'}>
          <rect className="warehouse-map-conveyor-body" x={conveyorX} y={conveyorY}
            width={conveyorWidth} height={conveyorHeight} rx="3" />
          <line className="warehouse-map-conveyor-track" x1={conveyorX + 8} y1={conveyorY + 9}
            x2={conveyorX + conveyorWidth - 8} y2={conveyorY + 9} />
          <line className="warehouse-map-conveyor-track" x1={conveyorX + 8} y1={conveyorY + conveyorHeight - 9}
            x2={conveyorX + conveyorWidth - 8} y2={conveyorY + conveyorHeight - 9} />
          {Array.from({ length: 9 }, (_, index) => {
            const rollerX = conveyorX + 16 + (conveyorWidth - 32) * index / 8;
            return <line key={index} className="warehouse-map-conveyor-roller"
              x1={rollerX} y1={conveyorY + 13} x2={rollerX} y2={conveyorY + conveyorHeight - 13} />;
          })}
          <line className="warehouse-map-conveyor-flow" x1={conveyorX + conveyorWidth - 74}
            y1={conveyorCenterY} x2={conveyorX + 74} y2={conveyorCenterY}
            markerEnd={`url(#${mapId}-conveyor-arrow)`} />
          <g className={`warehouse-map-sensor conveyor-exit${exitSignal?.active ? ' sensor-active' : ''}`}>
            <circle cx={conveyorX + 43} cy={conveyorCenterY} r="7" />
            <title>{`Conveyor exit: ${exitSignal ? exitSignal.active ? 'active' : 'clear' : 'status unavailable'}`}</title>
          </g>
          <g className={`warehouse-map-sensor conveyor-entry${entrySignal?.active ? ' sensor-active' : ''}`}>
            <circle cx={conveyorX + conveyorWidth - 43} cy={conveyorCenterY} r="7" />
            <title>{`Conveyor entry: ${entrySignal ? entrySignal.active ? 'active' : 'clear' : 'status unavailable'}`}</title>
          </g>
          <text className="warehouse-map-sensor-label" x={conveyorX + 43} y={conveyorY + conveyorHeight + 15}
            transform={conveyorTransform ? `rotate(90 ${conveyorX + 43} ${conveyorY + conveyorHeight + 15})` : undefined}
            textAnchor={conveyorTransform ? 'start' : 'middle'}>Conveyor exit</text>
          <text className="warehouse-map-sensor-label"
            x={conveyorX + conveyorWidth - 43} y={conveyorY + conveyorHeight + 15}
            transform={conveyorTransform ? `rotate(90 ${conveyorX + conveyorWidth - 43} ${conveyorY + conveyorHeight + 15})` : undefined}
            textAnchor={conveyorTransform ? 'start' : 'middle'}>Conveyor entry</text>
        </g>}
      </svg>
    </div>
    <div className="warehouse-map-legend" aria-label="Floor map legend">
      <strong>Legend</strong>
      <span><i className="legend-operator" aria-hidden="true" />Operator location</span>
      <span><i className="legend-active" aria-hidden="true" />Active tile</span>
      <span><i className="legend-route" aria-hidden="true" />Planned route</span>
      <span><i className="legend-destination" aria-hidden="true" />Destination</span>
      <span><i className="legend-rack" aria-hidden="true" />Storage rack</span>
    </div>
  </div>;
}
