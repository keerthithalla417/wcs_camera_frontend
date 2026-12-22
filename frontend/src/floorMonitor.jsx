import { useEffect, useState } from 'react';
import { ClusterMap, ClusterViewNav } from './clusterMap.jsx';
import { tileLabel } from './tileOverlay.jsx';

const ROUTE_COLORS = ['#2459da', '#a92876', '#087257', '#a04b05', '#6343ae', '#196680', '#854d0e', '#3f6212'];

function assignRouteColors(colors, visits) {
  const missing = new Set(visits.map(visit => visit.workerId).filter(id => !colors.has(id)));
  if (!missing.size) return colors;
  const next = new Map(colors);
  for (const id of missing) {
    const index = next.size;
    next.set(id, ROUTE_COLORS[index] ?? `hsl(${Math.round(index * 137.508) % 360} 68% 34%)`);
  }
  return next;
}

export function FloorMonitor({ data, error, FloorViewer }) {
  const [selected, setSelected] = useState(null);
  const [clusterId, setClusterId] = useState(null);
  const [routeColors, setRouteColors] = useState(() => new Map());
  const activeVisits = data?.activeVisits;
  useEffect(() => {
    if (activeVisits) setRouteColors(colors => assignRouteColors(colors, activeVisits));
  }, [activeVisits]);
  if (!data) return <><h1>Live floor</h1><p role={error ? 'alert' : 'status'}>{error || 'Loading floor…'}</p></>;

  const { layout, cameraReports, tasks } = data;
  const clusters = layout.clusters ?? [];
  const cameraClusters = new Map(clusters.flatMap(cluster => cluster.cameraIds.map(camera => [camera, cluster.id])));
  const openedCluster = clusters.find(cluster => cluster.id === clusterId);
  const allCameras = clusterId === 'all-cameras';
  const bins = new Map(layout.bins.map(bin => [bin.id, bin.name]));
  const cameras = new Map(layout.cameras.map(camera => [camera.id, camera.name]));
  const tasksById = new Map(tasks.map(task => [task.id, task]));
  const colors = assignRouteColors(routeColors, activeVisits);
  const workers = activeVisits.map(visit => {
    const name = visit.workerName ?? visit.workerId;
    const guide = visit.stops[0];
    const task = tasksById.get(guide?.taskId);
    const leg = task?.legs?.[task.guidanceStage];
    const rack = task?.guidanceStage === 0 ? task.receivingLocation : task?.destinationLocation;
    const binId = leg?.binId ?? task?.binId;
    const destination = leg?.label ?? rack?.name ?? bins.get(binId) ?? leg?.qrCode ?? binId;
    const color = colors.get(visit.workerId);
    const lastSeen = !visit.currentTile && Boolean(visit.lastConfirmedTile);
    const path = (lastSeen ? guide?.lastConfirmedTilePath : guide?.tilePath ?? visit.exitTilePath) ?? [];
    const workerClusterId = cameraClusters.get(visit.lastCameraId) ?? visit.checkInClusterId;
    return { visit, name, guide, task, binId, destination, color, lastSeen, path, workerClusterId };
  });
  const counts = new Map();
  for (const { workerClusterId, task } of workers) {
    if (!workerClusterId) continue;
    const count = counts.get(workerClusterId) ?? { checkedIn: 0, onTask: 0 };
    count.checkedIn++;
    if (task) count.onTask++;
    counts.set(workerClusterId, count);
  }
  const shownWorkers = openedCluster ? workers.filter(worker => worker.workerClusterId === openedCluster.id) : workers;
  const focus = shownWorkers.find(worker => worker.visit.id === selected);
  const overview = clusters.length > 0 && !openedCluster && !allCameras;

  function renderFloor(cluster, floorWorkers, focusedWorker) {
    const floorData = cluster ? { ...data, layout: { ...layout,
      cameras: layout.cameras.filter(camera => cluster.cameraIds.includes(camera.id)),
      aisle: layout.aisle.filter(column => cluster.cameraIds.includes(column.cameraId)),
      anchorTile: cluster.anchor?.tileId,
      anchorEntryTile: cluster.anchorEntryTile,
    }, anchor: cluster.id === clusters[0].id ? data.anchor : undefined } : data;
    const workersByTile = new Map();
    const monitorRoutes = floorWorkers.map(({ visit, name, color, lastSeen, path, guide }) => {
      const tile = visit.currentTile ?? visit.lastConfirmedTile;
      if (tile && visit.id !== focusedWorker?.visit.id) {
        if (!workersByTile.has(tile)) workersByTile.set(tile, []);
        workersByTile.get(tile).push({ id: visit.id, name, color, lastSeen });
      }
      return { id: visit.id, name, color, lastSeen, path, destination: guide?.destinationTile,
        blocked: guide?.routeBlocked };
    });
    const task = focusedWorker?.task;
    const clusterName = cluster && (cluster.name ?? `Cluster ${cluster.id.split('-').at(-1)}`);
    return <FloorViewer key={`${cluster?.id ?? 'floor'}:${focusedWorker?.visit.id ?? 'all'}`}
      title={clusterName && `${clusterName} routes`}
      data={floorData} visit={focusedWorker?.visit} task={task && { ...task, binId: focusedWorker.binId }}
      guide={focusedWorker?.guide} workerName={focusedWorker?.name}
      workersByTile={workersByTile} monitorRoutes={monitorRoutes} />;
  }

  function openCluster(id) {
    setClusterId(id);
    setSelected(null);
  }

  const detections = Object.values(cameraReports).reduce((total, report) => total + (report.online ? report.people : 0), 0);
  return <div className="wms-workspace">
    <h1>Live floor</h1>
    {error && <p className="error" role="alert">{error}</p>}
    <section className="panel floor-monitor-summary" aria-label="People on the floor">
      <div><strong>{activeVisits.length}</strong> Checked in</div>
      <div><strong>{detections}</strong> Camera detections</div>
      <p className="muted">People in overlapping views may appear in more than one camera count.</p>
      <ul>{layout.cameras.map(camera => {
        const report = cameraReports[camera.id];
        return <li key={camera.id}>{camera.name} <strong>{report?.online ? report.people : 'No fresh detections'}</strong></li>;
      })}</ul>
    </section>
    {overview && <ClusterMap clusters={clusters} cameras={layout.cameras}
      workerCounts={counts} onSelect={openCluster} onAllCameras={() => openCluster('all-cameras')} />}
    {(openedCluster || allCameras) && <ClusterViewNav onBack={() => openCluster(null)}
      title={openedCluster?.name ?? (openedCluster ? `Cluster ${openedCluster.id.split('-').at(-1)}` : undefined)} />}
    {allCameras && <FloorViewer key="all-cameras" data={data} cameraOnly />}
    {overview && clusters.filter(cluster => counts.has(cluster.id)).map(cluster =>
      renderFloor(cluster, workers.filter(worker => worker.workerClusterId === cluster.id)))}
    {!allCameras && (openedCluster || !clusters.length) && renderFloor(openedCluster, shownWorkers, focus)}
    <section className="panel">
      <div className="panel-title"><h2>Checked-in workers</h2>
        {focus && <button type="button" className="secondary" onClick={() => setSelected(null)}>Show all</button>}
      </div>
      {shownWorkers.length ? <div className="wms-table-scroll" role="region" aria-label="Worker locations and tasks" tabIndex={0}>
        <table className="data-table wms-task-table">
          <thead><tr><th scope="col">Worker</th><th scope="col">Current location</th><th scope="col">Active task</th>
            <th scope="col">Heading to</th><th scope="col">Route</th></tr></thead>
          <tbody>{shownWorkers.map(({ visit, name, task, guide, destination, color, workerClusterId }) => {
            const position = visit.currentTile || visit.lastConfirmedTile;
            const camera = cameras.get(visit.lastCameraId);
            const tile = guide?.destinationTile;
            return <tr key={visit.id}>
              <th scope="row"><span className="floor-worker-color" style={{ backgroundColor: color }} aria-hidden="true" />{name}</th>
              <td>{position ? tileLabel(position) : 'Awaiting a tile'}
                <small>{[!visit.currentTile && visit.lastConfirmedTile && 'Last seen', camera].filter(Boolean).join(' · ')}</small>
              </td>
              <td>{task ? <>{task.taskType?.replaceAll('_', ' ')} · {task.manual ? `Manual #${-task.id}` : `#${task.id}`}
                {task.guidanceStage != null && <small>{task.guidanceStage === 0 ? 'Source leg' : 'Destination leg'}</small>}</> : 'No active task'}</td>
              <td>{destination || (tile ? tileLabel(tile) : '—')}
                {destination && tile && <small>{tileLabel(tile)}</small>}</td>
              <td><button type="button" className="secondary" aria-pressed={selected === visit.id}
                aria-label={task ? `Show route for ${name}` : `Locate ${name}`} onClick={() => {
                  if (workerClusterId) setClusterId(workerClusterId);
                  setSelected(selected === visit.id ? null : visit.id);
                }}>
                {selected === visit.id ? 'Selected' : task ? 'Show route' : 'Locate'}
              </button></td>
            </tr>;
          })}</tbody>
        </table>
      </div> : <p>No workers are checked in.</p>}
    </section>
  </div>;
}
