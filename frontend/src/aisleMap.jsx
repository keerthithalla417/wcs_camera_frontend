import { useEffect, useRef } from 'react';
import { gridTileName, tileLabel } from './tileOverlay.jsx';
import { MonitorRouteBadges, monitorRouteTiles } from './monitorRouteTiles.jsx';
import { MapRouteArrows } from './mapRouteArrows.jsx';

const EMPTY_PATH = [];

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

function StoragePositions({ codes, bins, destination }) {
  return <div className="storage-positions">
    {codes.map(code => {
      const bin = bins.get(code);
      if (!bin) return null;
      return <span key={bin.id}
        className={bin.id === destination ? 'destination' : bin.assignable ? '' : 'unavailable'}
        title={[bin.name, bin.warehouseZoneName].filter(Boolean).join(' · ')}>{bin.name}</span>;
    })}
  </div>;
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

export function AisleMap({ layout, visit, stop, task, anchorTile, personAtCheckIn, follow, workerName, occupiedTiles, workersByTile, monitorRoutes, conveyorSignals, onSelectCamera }) {
  const scroller = useRef(null);
  const current = useRef(null);
  const bins = new Map(layout.bins.map(bin => [bin.id, bin]));
  const lastSeen = !visit?.currentTile && Boolean(visit?.lastConfirmedTile);
  const path = lastSeen ? (stop?.lastConfirmedTilePath ?? EMPTY_PATH) : (stop?.tilePath ?? visit?.exitTilePath ?? EMPTY_PATH);
  const arrows = (monitorRoutes ?? [{ path, lastSeen }]).filter(route => route.path.length > 1);
  const markerColor = monitorRoutes?.find(route => route.id === visit?.id)?.color;
  const blocked = new Set(occupiedTiles);
  const routesByTile = monitorRouteTiles(monitorRoutes);
  const steps = new Map();
  path.forEach((id, index) => {
    if (!steps.has(id)) steps.set(id, index + 1);
  });
  const currentTile = visit?.currentTile ?? visit?.lastConfirmedTile ?? (personAtCheckIn && !monitorRoutes ? anchorTile : null);
  const displayName = visit ? (workerName ?? visit.workerId) : 'Person at check-in';
  const groups = [];
  for (const column of layout.aisle) {
    const previous = groups.at(-1);
    if (previous?.cameraId === column.cameraId) previous.columns.push(column);
    else groups.push({ cameraId: column.cameraId, columns: [column] });
  }

  useEffect(() => {
    if (!follow || !current.current) return;
    const scroll = scroller.current;
    const { left, right, width } = current.current.getBoundingClientRect();
    const bounds = scroll.getBoundingClientRect();
    if (left < bounds.left || right > bounds.right) {
      scroll.scrollLeft += left - bounds.left - (scroll.clientWidth - width) / 2;
    }
  }, [follow, currentTile]);

  function tile(id, codes) {
    const live = id === currentTile;
    const step = steps.get(id);
    const start = step === 1 && path.length > 1;
    const destination = id === stop?.destinationTile || (path.length > 1 && id === path.at(-1));
    const gate = id === anchorTile;
    const isBlocked = blocked.has(id);
    const workers = workersByTile?.get(id) ?? [];
    const routes = routesByTile.get(id);
    const workerColor = (live ? markerColor : undefined) ?? workers[0]?.color;
    const tileColor = workerColor ?? routes?.[0]?.color;
    const state = destination ? 'Destination' : start ? 'Start' : null;
    const label = gate ? 'Check-in / out' : gridTileName(id, layout.tileLabels) ?? tileLabel(id);
    const kind = [gate && 'aisle-gate', step && 'route', start && 'start', destination && 'destination',
      isBlocked && 'blocked', live && (lastSeen ? 'last-seen' : 'current'),
      tileColor && 'monitor-route-tile', workerColor && 'monitor-worker-tile'].filter(Boolean).join(' ');
    return <div key={id} data-tile-id={id} ref={live ? current : undefined} role="group"
      aria-label={[label, step && `Step ${step}`, start && 'Start', destination && 'Destination',
        isBlocked && 'Blocked',
        live && (lastSeen ? 'Last confirmed position' : 'Current position'), live && displayName].filter(Boolean).join(', ')}
      className={`aisle-tile ${kind}`} style={tileColor ? { '--monitor-color': tileColor } : undefined}>
      {!monitorRoutes && step && <span className="aisle-step" aria-hidden="true">{step}</span>}
      <span className="aisle-label">{label}</span>
      {codes?.length > 0 && <StoragePositions codes={codes} bins={bins} destination={task?.binId} />}
      {live ? <WorkerMarker name={displayName} lastSeen={lastSeen}
        task={monitorRoutes ? undefined : task} color={markerColor} compact={Boolean(monitorRoutes)} /> :
        state && <span className="aisle-state">{state}</span>}
      {isBlocked && <span className="aisle-blocked">Blocked</span>}
      <MonitorRouteBadges routes={routes} />
      {workers.length > 0 && <div className="monitor-tile-people">
        {workers.map(worker => <WorkerMarker key={worker.id} name={worker.name} lastSeen={worker.lastSeen}
          color={worker.color} compact />)}
      </div>}
    </div>;
  }

  const entryRow = layout.aisle[0]?.tiles.indexOf(layout.anchorEntryTile) ?? -1;
  return <div className="map-scroll" ref={scroller} role="region" aria-label="Warehouse aisle and pick route" tabIndex={0}>
    <div className="aisle-floor">
      {anchorTile && <div className="aisle-entrance"
        style={{ '--aisle-entry-row': entryRow < 0 ? 1 : entryRow }}>{tile(anchorTile)}</div>}
      {groups.map(({ cameraId, columns }, index) => <section className="aisle-camera" key={columns[0].tiles[1]}
        style={{ '--aisle-columns': columns.length }}>
        <h3><span>Zone {index + 1}</span><button type="button" onClick={() => onSelectCamera(cameraId)}
          title="Open live camera">{layout.cameras.find(camera => camera.id === cameraId)?.name ?? cameraId}</button></h3>
        <div className="aisle-columns">
          {columns.map(({ tiles, north, south }) => <div className="aisle-column" key={tiles[1]}>
            {tiles.map((id, index) => tile(id, index === 0 ? north : index === tiles.length - 1 ? south : null))}
          </div>)}
        </div>
      </section>)}
      <ConveyorLights cameras={layout.cameras} signals={conveyorSignals} />
      {arrows.length > 0 && <MapRouteArrows routes={arrows} />}
    </div>
  </div>;
}
