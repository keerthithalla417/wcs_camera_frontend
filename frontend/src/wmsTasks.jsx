import { useEffect, useRef, useState } from 'react';
import { RackScan } from './RackScan.jsx';
import { rackCode } from './LiveRackScan.jsx';
import { ClusterMap, ClusterViewNav } from './clusterMap.jsx';

const MANUAL_TASK_LABELS = { PICK: 'Pick', PUTAWAY: 'Put', TRANSFER: 'Transfer' };

function locationLabel(location, leg) {
  return leg?.label || location?.name || (location?.id ? `Location #${location.id}` : '—');
}

function WmsTaskTable({ tasks, activeTask, showGuidance = false, assignees, onEdit, onDelete, disabled }) {
  const showActions = Boolean(onEdit);
  const assigneeNames = new Map(assignees?.map(assignee => [assignee.id, assignee.name]));
  return <div className="wms-table-scroll" role="region" tabIndex={0}
    aria-label={showActions ? 'Manual WMS tasks' : showGuidance ? 'Assigned WMS tasks' : 'Current WMS task details'}>
    <table className="data-table wms-task-table">
      <thead><tr>
        <th scope="col">Task</th>
        <th scope="col">Status</th>
        <th scope="col">Receiving / source</th>
        <th scope="col">Destination</th>
        <th scope="col">Qty</th>
        <th scope="col">References</th>
        {showActions && <th scope="col">Assigned to</th>}
        {showGuidance && <th scope="col">Guidance</th>}
        {showActions && <th scope="col">Actions</th>}
      </tr></thead>
      <tbody>{tasks.map(item => {
        const active = item.id === activeTask?.id;
        const completedInCameraApp = item.status === 'ASSIGNED' && item.guidanceCompleted;
        const completed = item.status === 'COMPLETED' || completedInCameraApp;
        const references = [
          item.manual && item.itemBarcode,
          item.expectedReceipt && `Receipt ${item.expectedReceipt}`,
          item.receiptLine && `Line ${item.receiptLine}`,
          item.handlingUnit && `HU ${item.handlingUnit}`,
          item.customerOrderId && `Order #${item.customerOrderId}`,
          item.orderLine && `Order line ${item.orderLine}`,
          item.batchId && `Batch #${item.batchId}`,
        ].filter(Boolean);
        return <tr key={item.id} className={active ? 'wms-current-task' : undefined}>
          <th scope="row">{item.manual ? `Manual #${-item.id}` : `#${item.id}`}
            {item.taskType && <small>{item.manual ? MANUAL_TASK_LABELS[item.taskType] : item.taskType}</small>}</th>
          <td><span className={`badge ${completed ? 'badge-success' : 'badge-info'}`}>
            {completedInCameraApp ? 'Completed in camera app' : completed ? 'Completed' : item.status}
          </span></td>
          <td>{locationLabel(item.receivingLocation, item.legs?.[0])}</td>
          <td>{locationLabel(item.destinationLocation, item.legs?.[1])}</td>
          <td>{item.quantity ?? '—'}</td>
          <td>{references.length ? references.join(' · ') : '—'}</td>
          {showGuidance && <td className="muted">{item.status === 'ASSIGNED'
            ? (completedInCameraApp ? 'WMS status: Assigned' : active ? 'Current task' : item.guidanceAvailable
              ? 'In the guidance queue' : 'Check the location maps and required QR codes')
            : '—'}</td>}
          {showActions && <td>{assigneeNames.get(item.assigneeId) ?? item.assigneeId}</td>}
          {showActions && <td>{item.manual && (active || item.manualLocked
            ? <small>Stop guidance to make changes</small>
            : <div className="camera-config-actions">
              {!completed && <button type="button" className="secondary" disabled={disabled}
                aria-label={`Edit manual task ${-item.id}`} onClick={() => onEdit(item)}>Edit</button>}
              <button type="button" className="secondary" disabled={disabled}
                aria-label={`Delete manual task ${-item.id}`} onClick={() => onDelete(item)}>Delete</button>
            </div>)}</td>}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function TaskLegScan({ leg, disabled, onScan, onMissing }) {
  const [locationCode, setLocationCode] = useState(null);
  const [scanError, setScanError] = useState('');
  const [reportingMissing, setReportingMissing] = useState(false);
  const missingAction = onMissing && (
    <button type="button" className="secondary" disabled={disabled} onClick={() => {
      if (leg.requiresLocationQr && !locationCode) setReportingMissing(value => !value);
      else return onMissing(locationCode);
    }}>{reportingMissing ? 'Cancel missing-item report' : 'Report item missing'}</button>
  );
  if (leg.requiresLocationQr && !locationCode) return <>
    <h3>{reportingMissing && onMissing ? 'Scan the source QR to report the missing item' : 'Scan the location QR'}</h3>
    {scanError && <p className="error" role="alert">{scanError}</p>}
    <RackScan key="location" location expectedRack={leg.qrCode} disabled={disabled} onScan={code => {
      if (rackCode(code) !== rackCode(leg.qrCode)) {
        setScanError('This QR does not match the current location.');
        return;
      }
      setScanError('');
      if (reportingMissing && onMissing) return onMissing(code);
      if (leg.requiresItemBarcode) setLocationCode(code);
      else return onScan(code, null);
    }} />
    {missingAction}
  </>;
  if (leg.requiresItemBarcode) return <>
    <h3>Scan the item barcode</h3>
    {locationCode && <div className="camera-config-actions">
      <span>Location confirmed</span>
      <button type="button" className="secondary" disabled={disabled} onClick={() => setLocationCode(null)}>
        Scan location again</button>
    </div>}
    <RackScan key="item" itemBarcode disabled={disabled} onScan={barcode => onScan(locationCode, barcode)} />
    {missingAction}
  </>;
  return <><button type="button" disabled={disabled} onClick={() => onScan(null, null)}>Confirm arrival</button>
    {missingAction}</>;
}

function ManualTaskForm({ locations, assignees, disabled, newRequestId, task, onSave, onCancel }) {
  const [type, setType] = useState(task?.taskType ?? 'PICK');
  const previous = useRef(null);
  const initialAssignee = task?.assigneeId ?? assignees.find(assignee => assignee.self)?.id;
  return <form className="form" onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const fields = { taskType: type, source: values.get('source'), destination: values.get('destination'),
      itemBarcode: String(values.get('itemBarcode') ?? '').trim() || null, quantity: Number(values.get('quantity')),
      assigneeId: values.get('assigneeId') };
    const signature = JSON.stringify(fields);
    if (!task) {
      if (previous.current?.signature !== signature) previous.current = { signature, id: newRequestId() };
      fields.requestId = previous.current.id;
    }
    onSave(fields, () => {
      previous.current = null;
      form.reset();
    });
  }}>
    <label>Task type
      <select value={type} disabled={disabled} onChange={event => setType(event.target.value)}>
        <option value="PICK">Pick</option>
        <option value="PUTAWAY">Put</option>
        <option value="TRANSFER">Transfer</option>
      </select>
    </label>
    <div className="camera-config-actions" key={type}>
      {[['source', 'Source', task ? locationLabel(task.receivingLocation, task.legs?.[0]) :
        type === 'PUTAWAY' ? 'Receiving Floor 1' : ''],
        ['destination', 'Destination', task ? locationLabel(task.destinationLocation, task.legs?.[1]) :
          type === 'PICK' ? 'Shipping Floor 1' : '']].map(([field, label, initial]) =>
        <label key={field}>{label}
          <select name={field} required disabled={disabled}
            defaultValue={locations.find(location => rackCode(location) === rackCode(initial)) ?? ''}>
            <option value="">Choose a location</option>
            {locations.map(location => <option key={location}>{location}</option>)}
          </select>
        </label>)}
    </div>
    <label>Item barcode (optional)
      <input name="itemBarcode" defaultValue={task?.itemBarcode} maxLength={80} disabled={disabled} />
    </label>
    <label>Quantity<input name="quantity" type="number" min="1" max="1000000" defaultValue={task?.quantity ?? 1} required disabled={disabled} /></label>
    <label>Assign to
      <select name="assigneeId" defaultValue={initialAssignee} required disabled={disabled}>
        {task && !assignees.some(assignee => assignee.id === initialAssignee) &&
          <option value={initialAssignee}>Current assignee ({initialAssignee})</option>}
        {assignees.map(assignee => <option key={assignee.id} value={assignee.id}>
          {assignee.self ? `Me (${assignee.name})` : assignee.name}
        </option>)}
      </select>
    </label>
    <div className="camera-config-actions">
      <button type="submit" disabled={disabled}>{task ? 'Save changes' : 'Create task'}</button>
      {task && <button type="button" className="secondary" disabled={disabled} onClick={onCancel}>Cancel</button>}
    </div>
  </form>;
}

export function WmsTasks({
  api, data, workerName, trackingError, onUnauthorized, FloorViewer, checkIn, refreshTracking, newRequestId, canManageManualTasks,
}) {
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [list, setList] = useState(null);
  const [listError, setListError] = useState('');
  const [manual, setManual] = useState(null);
  const [manualError, setManualError] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editingTask, setEditingTask] = useState(null);
  const [selectedClusterId, setSelectedClusterId] = useState(null);
  const [checkInTile, setCheckInTile] = useState('');
  const visit = data?.activeVisits[0];
  const task = data?.tasks[0];
  const guide = visit?.stops[0];
  const goingToSource = task?.guidanceStage === 0;
  const leg = task?.legs[task.guidanceStage];
  const hasReadyTasks = Boolean(list?.tasks.some(item => item.guidanceAvailable && !item.guidanceCompleted));
  const mapTask = task && { ...task, binId: leg.binId };
  const clusters = data?.layout.clusters ?? [];
  const currentCluster = clusters.find(cluster => cluster.cameraIds.includes(visit?.lastCameraId)) ??
    clusters.find(cluster => cluster.id === visit?.checkInClusterId) ?? clusters[0];
  const previewCluster = clusters.find(cluster => cluster.id === selectedClusterId);
  const allCameras = selectedClusterId === 'all-cameras';
  const overviewSelected = selectedClusterId === 'overview';
  const destinationCluster = clusters.find(cluster => cluster.id === leg?.clusterId);
  const transfer = Boolean(visit && destinationCluster && destinationCluster.id !== visit.checkInClusterId);
  const guidedTransfer = Boolean(transfer && guide?.floorTransfer);
  const trackingView = Boolean(visit && (!transfer || guidedTransfer) && !allCameras && !overviewSelected &&
    (!previewCluster || previewCluster.id === currentCluster?.id));
  const viewedCluster = trackingView ? currentCluster : previewCluster;
  const checkInCluster = transfer ? destinationCluster : visit ? currentCluster : viewedCluster ?? currentCluster;
  const checkInCameras = (data?.layout.cameras ?? []).filter(camera => data.layout.checkInTilesByCamera?.[camera.id]?.length);
  const gridCamera = checkInCameras.find(camera => data.layout.checkInTilesByCamera[camera.id].includes(checkInTile));
  const gridCluster = clusters.find(cluster => cluster.cameraIds.includes(gridCamera?.id));
  const clusterName = cluster => cluster?.name ?? (cluster ? `Cluster ${cluster.id.split('-').at(-1)}` : 'the warehouse');
  const showOverview = !allCameras && !trackingView && !previewCluster;
  const floorData = viewedCluster ? { ...data, layout: { ...data.layout,
    cameras: data.layout.cameras.filter(camera => viewedCluster.cameraIds.includes(camera.id)),
    aisle: data.layout.aisle.filter(column => viewedCluster.cameraIds.includes(column.cameraId)),
    anchorTile: viewedCluster.anchor?.tileId,
    anchorEntryTile: viewedCluster.anchorEntryTile,
  }, anchor: trackingView && viewedCluster.id === clusters[0].id ? data.anchor : undefined,
  occupiedTiles: trackingView ? data.occupiedTiles : [] } : data;

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function refreshTasks() {
      try {
        if (!document.hidden) {
          const result = await api(`/api/wms/tasks?page=${page}`, { signal: controller.signal });
          if (controller.signal.aborted) return;
          setList(result);
          setListError('');
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure.status === 401) {
          onUnauthorized(null);
          return;
        }
        setListError(failure.message);
      }
      timer = setTimeout(refreshTasks, 10000);
    }
    void refreshTasks();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, page, reload, onUnauthorized]);

  useEffect(() => {
    if (!canManageManualTasks) return;
    const controller = new AbortController();
    let timer;
    async function refreshManualTasks() {
      try {
        if (!document.hidden) {
          const result = await api('/api/wms/tasks/manual', { signal: controller.signal });
          if (controller.signal.aborted) return;
          setManual(result);
          setManualError('');
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure.status === 401) {
          onUnauthorized(null);
          return;
        }
        setManualError(failure.message);
      }
      timer = setTimeout(refreshManualTasks, 10000);
    }
    void refreshManualTasks();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, canManageManualTasks, reload, onUnauthorized]);

  async function run(operation, message) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await operation();
      refreshTracking();
      setNotice(typeof message === 'function' ? message(result) : message);
    } catch (failure) {
      if (failure.status === 401) onUnauthorized(null);
      else setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="wms-workspace">
    <div className="panel-title">
      <h1>My WMS tasks</h1>
      {canManageManualTasks && <a className="floor-action" href="#manual-task-form">Create manual task</a>}
    </div>
    {trackingError && <p className="error" role="alert">{trackingError}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p className="signal" role="status">{notice}</p>}
    {showOverview && clusters.length > 0 && <ClusterMap clusters={clusters} cameras={data.layout.cameras}
      currentId={currentCluster?.id} destinationId={destinationCluster?.id} onSelect={setSelectedClusterId}
      onAllCameras={() => setSelectedClusterId('all-cameras')} />}
    {(viewedCluster || allCameras) && <ClusterViewNav title={viewedCluster && clusterName(viewedCluster)}
      onBack={() => setSelectedClusterId('overview')} />}
    {guidedTransfer && <div className="cluster-transfer" role="status" aria-label="Floor-to-floor route">
      <strong>{currentCluster?.floorLabel ?? clusterName(currentCluster)}</strong>
      <span aria-hidden="true">→</span>
      <strong>{destinationCluster?.floorLabel ?? clusterName(destinationCluster)}</strong>
    </div>}
    {(transfer || (!visit?.cameraFresh && !visit?.trackingRecovering) || (!task && hasReadyTasks)) && <section className="panel wms-check-in">
      <p>{checkInCluster && !checkInCluster.anchor ? 'Assign a check-in area in Camera Configuration.'
        : guidedTransfer ? `If guidance does not resume at ${clusterName(checkInCluster)}, use its check-in tile.`
        : transfer ? <>Go to <strong>{clusterName(checkInCluster)}</strong> using the common pathway.
        Stand alone on its check-in tile, then check in to get the route to <strong>
          {locationLabel(
            goingToSource ? task.receivingLocation : task.destinationLocation, leg)}</strong>.</>
        : `Stand alone on the check-in tile in ${clusterName(checkInCluster)} to ${leg ? 'resume your route' : 'start tracking'}.`}</p>
      <button type="button" disabled={busy || !data || (checkInCluster && !checkInCluster.anchor)} onClick={() => run(async () => {
        await checkIn(checkInCluster?.id);
        setSelectedClusterId(null);
      }, 'Checked in. Follow the route on the map.')}>
        {guidedTransfer ? 'Check in manually' : transfer ? `Check in at ${clusterName(checkInCluster)}`
          : leg ? 'Check in again' : 'Check in'}</button>
    </section>}
    {checkInCameras.length > 0 && <details className="panel">
      <summary>{visit ? 'Check in again from any grid' : 'Check in from any grid'}</summary>
      <p>Stand alone inside your grid, then select it below.</p>
      <label>Current grid
        <select value={gridCamera ? checkInTile : ''} disabled={busy} onChange={event => setCheckInTile(event.target.value)}>
          <option value="">Choose your grid</option>
          {checkInCameras.map(camera => <optgroup key={camera.id} label={camera.name ?? camera.label ?? camera.id}>
            {data.layout.checkInTilesByCamera[camera.id].map(tile =>
              <option key={tile} value={tile}>{data.layout.tileLabels[tile] ?? tile}</option>)}
          </optgroup>)}
        </select>
      </label>
      <button type="button" disabled={busy || !gridCluster} onClick={() => run(async () => {
        await checkIn(gridCluster.id, checkInTile);
        setSelectedClusterId(null);
      }, visit ? 'Checked in again at your current grid.' : 'Checked in at your current grid.')}>
        Check in here
      </button>
    </details>}
    {allCameras && data && <FloorViewer key="all-cameras" data={data} cameraOnly />}
    {!showOverview && !allCameras && floorData && <FloorViewer key={viewedCluster?.id} data={floorData}
      visit={trackingView ? visit : null} task={trackingView ? mapTask : null} guide={trackingView ? guide : null}
      workerName={workerName} follow={trackingView}
      actionLink={trackingView && leg && !transfer && <a className="floor-action" href="#wms-qr-scan">Task scanner</a>} />}
    {visit && !task && <section className="panel wms-check-in">
      <p>{hasReadyTasks ? 'Checked in. A task is ready to start.' : 'Checked in. There is no eligible task ready to start.'}</p>
      <button type="button" className="secondary" disabled={busy}
        onClick={() => run(() => api('/api/wms/guidance', { method: 'DELETE' }), 'Checked out.')}>Check out</button>
    </section>}
    {task && <section className="panel wms-assigned-task">
      <div className="panel-title"><h2>Assigned task</h2>
        <button type="button" className="secondary" disabled={busy} onClick={() => run(
          () => api('/api/wms/guidance', { method: 'DELETE' }), 'Guidance stopped.')}>Stop guidance</button>
      </div>
      {workerName && <p className="wms-assignee">Assigned to <strong>{workerName}</strong></p>}
      <WmsTaskTable tasks={[task]} />
      <ol className="wms-task-legs">
        <li aria-current={goingToSource ? 'step' : undefined}>Check-in → <strong>{locationLabel(task.receivingLocation, task.legs[0])}</strong>
          <span className="muted"> · {goingToSource ? (guide?.arrived ? 'Source reached' : 'Current leg') : 'Source confirmed'}</span></li>
        <li aria-current={!goingToSource ? 'step' : undefined}>{locationLabel(task.receivingLocation, task.legs[0])} → <strong>{locationLabel(task.destinationLocation, task.legs[1])}</strong>
          <span className="muted"> · {goingToSource ? 'Waiting' : guide?.arrived ? 'Reached' : 'Current leg'}</span></li>
      </ol>
      {!transfer && <div id="wms-qr-scan">
        {!guide?.arrived && <p className="muted">{leg.requiresLocationQr
          ? 'Follow the route to the location and scan its QR code.'
          : 'Reach the marked tile to confirm this stop.'}</p>}
        {task.itemMissing && <p className="error" role="status">Item reported missing. Resume the source scan when it is found.</p>}
        <TaskLegScan key={`${task.id}:${task.guidanceStage}:${Boolean(task.itemMissing)}`} leg={leg}
          onMissing={goingToSource && !task.itemMissing ? qrCode => run(
            () => api(`/api/wms/tasks/${task.id}/missing-item`, { method: 'POST', body: { qrCode } }),
            'Missing item reported. The task is still open.') : undefined}
          disabled={busy || (!leg.requiresLocationQr && !guide?.arrived)} onScan={(qrCode, itemBarcode) => run(async () => {
            const result = await api(`/api/wms/tasks/${task.id}/scan`, {
              method: 'POST', body: { stage: task.guidanceStage, qrCode, itemBarcode },
            });
            if (!goingToSource) {
              setList(previous => previous && { ...previous, tasks: previous.tasks.map(item => item.id === task.id ?
                { ...item, status: result.completedInWms || task.manual ? 'COMPLETED' : item.status, guidanceCompleted: true } : item) });
              setReload(value => value + 1);
            }
            return result;
          }, result => {
            if (goingToSource) return 'Source confirmed.';
            if (result.result === 'next') return 'Task completed. Follow the route for your next task.';
            return task.manual ? 'Manual task completed.' : result.completedInWms ?
              'Task marked Completed in WMS.' : 'Task marked Completed in the camera app.';
          })} />
      </div>}
    </section>}
    {canManageManualTasks && <section className="panel" id="manual-task-form">
      <div className="panel-title"><h2>{editingTask ? `Edit manual task #${-editingTask.id}` : 'Create manual task'}</h2></div>
      {manualError && <p className="error" role="alert">{manualError}</p>}
      {!manual && !manualError && <p role="status">Loading manual tasks…</p>}
      {manual && manual.manualLocations.length < 2 && <p>
        Add two distinct task locations in <a href="/admin/camera-config">Camera Configuration</a>.
        Save each grid with its location name, or save the numbered grid already assigned to that location.
        Use “Connect area to route” to link the grids for route guidance.
      </p>}
      {manual?.manualLocations.length > 1 && <ManualTaskForm key={editingTask?.id ?? 'new'}
        locations={manual.manualLocations} assignees={manual.assignees} disabled={busy}
        newRequestId={newRequestId} task={editingTask} onCancel={() => setEditingTask(null)}
        onSave={(fields, reset) => run(async () => {
          const path = editingTask ? `/api/wms/tasks/manual/${editingTask.id}` : '/api/wms/tasks/manual';
          await api(path, { method: editingTask ? 'PUT' : 'POST', body: fields });
          reset();
          setEditingTask(null);
          setPage(1);
          setReload(value => value + 1);
        }, editingTask ? 'Manual task updated.' : 'Manual task created.')} />}
      {manual && <>
        <h3>Manual tasks</h3>
        {manual.tasks.length ? <WmsTaskTable tasks={manual.tasks} assignees={manual.assignees} disabled={busy}
          onEdit={item => {
            setEditingTask(item);
            document.getElementById('manual-task-form')?.scrollIntoView({ block: 'start' });
          }}
          onDelete={item => {
            if (!window.confirm(`Delete manual task #${-item.id}?`)) return;
            void run(async () => {
              await api(`/api/wms/tasks/manual/${item.id}`, { method: 'DELETE' });
              if (editingTask?.id === item.id) setEditingTask(null);
              setReload(value => value + 1);
            }, 'Manual task deleted.');
          }} /> :
          <p>No manual tasks.</p>}
      </>}
    </section>}
    <section className="panel">
      <div className="panel-title"><h2>Assigned to me</h2>
        <button type="button" className="secondary" onClick={() => setReload(value => value + 1)}>Refresh tasks</button>
      </div>
      {listError && <p className="error" role="alert">{listError}</p>}
      {!list && !listError && <p role="status">Loading WMS tasks…</p>}
      {list && <>
        {list.tasks.length ? <WmsTaskTable tasks={list.tasks} activeTask={task} showGuidance /> :
          <p>No tasks assigned to you on this page.</p>}
        {(page > 1 || list.pagination.pages > page) && <div className="camera-config-actions">
          <button type="button" className="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page}</span>
          <button type="button" className="secondary" disabled={list.pagination.pages <= page} onClick={() => setPage(page + 1)}>Next</button>
        </div>}
      </>}
    </section>
  </div>;
}
