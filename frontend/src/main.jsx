import { useEffect, useId, useReducer, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MAX_DETECTION_STATUS_AGE_MS, detectedPeople, followDetections, paintDetections, playCamera, playCameraFrames } from './cameraStream.js';
import { TileOverlay, tileLabel } from './tileOverlay.jsx';
import { AisleMap, ConveyorLights } from './aisleMap.jsx';
import { CameraConfiguration } from './cameraConfiguration.jsx';
import { canvasColors } from './palette.js';
import { ClusterTileGrid } from './clusterTileGrid.jsx';
import { FloorMonitor } from './floorMonitor.jsx';
import { RackScan } from './RackScan.jsx';
import { WmsTasks } from './wmsTasks.jsx';
import './styles.css';

const WAITING_FOR_DETECTIONS = 'Waiting for detection data';

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers['Content-Type'] = 'application/json';

  const response = await fetch(path, {
    method: options.method,
    signal: options.signal,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof data.detail === 'string' ? data.detail : data.detail?.[0]?.msg;
    const error = new Error(message || 'The server could not complete this request.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function useConveyorSignals(fallback, enabled) {
  const [live, setLive] = useState(null);
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    let timer;
    let previous = '';
    async function poll() {
      try {
        const signals = await api('/api/conveyor-signals', { signal: controller.signal });
        const text = JSON.stringify(signals);
        if (!controller.signal.aborted && text !== previous) {
          previous = text;
          setLive(signals);
        }
      } catch {
        // The regular state refresh still supplies the lights if this fast poll fails.
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 120);
    }
    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [enabled]);
  return enabled && live ? live : fallback;
}

function useWarehouse(onUnauthorized, statePath = '/api/me/state', activeIntervalMs = 700) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [version, refresh] = useReducer(value => value + 1, 0);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function load() {
      let delay = 700;
      try {
        const state = await api(statePath, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (state.activeVisits?.length) delay = activeIntervalMs;
        setData(state);
        setError('');
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure.status === 401) {
          onUnauthorized(null);
          return;
        }
        setError(failure.message);
      }
      if (!controller.signal.aborted) timer = setTimeout(load, delay);
    }
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [onUnauthorized, statePath, activeIntervalMs, version]);
  return { data, error, refresh };
}

function Camera({ camera, report, tiles, currentTile, stop, anchorTile, focused, onChangeView, renderAreaEditor, occupiedTiles, tileLabels }) {
  const element = useRef(null);
  const canvasRef = useRef(null);
  const reportRef = useRef(report);
  useEffect(() => { reportRef.current = report; }, [report]);
  const [retry, setRetry] = useState(0);
  const retryAttempts = useRef(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [overlay, setOverlay] = useState(WAITING_FOR_DETECTIONS);
  const [videoStats, setVideoStats] = useState('');
  const [transportStats, setTransportStats] = useState('');
  const [ratio, setRatio] = useState(16 / 9);
  const [framePeople, setFramePeople] = useState(null);
  const usesWebSocket = camera.playback === 'websocket';
  const showDetections = !renderAreaEditor;
  useEffect(() => {
    const video = element.current;
    const canvas = canvasRef.current;
    if (usesWebSocket) {
      const context = video.getContext('2d');
      const feed = showDetections ? followDetections(camera.id) : null;
      let shownRatio;
      let shownPeople;
      let displayedReport;
      let videoEpoch;
      let shownOverlay;
      let playing = false;
      let displayedFrames = 0;
      let sampledAt = 0;
      function updatePeople() {
        const detection = performance.now() - displayedReport?.at <= MAX_DETECTION_STATUS_AGE_MS
          ? displayedReport.detection : null;
        const latest = feed?.latestReport();
        const current = latest && (!videoEpoch || latest.epoch === videoEpoch) &&
          (!detection || latest.observedAt >= detection.observedAt) ? latest : detection;
        const people = detectedPeople(current);
        if (people !== shownPeople) {
          shownPeople = people;
          setFramePeople(people);
        }
      }
      const statsTimer = feed && setInterval(() => {
        setTransportStats(`${feed.sampleFps().toFixed(1)} FPS detection reports`);
        updatePeople();
      }, 2000);
      const closeFrames = playCameraFrames(camera.id, (bitmap, detection, frame) => {
        const { width, height } = bitmap;
        if (video.width !== width || video.height !== height) {
          video.width = width;
          video.height = height;
        }
        context.drawImage(bitmap, 0, 0);
        const overlayDetection = showDetections ? detection ?? feed.previewOverlay(frame, displayedReport) : null;
        paintDetections(canvas, overlayDetection, reportRef.current, { width, height });
        const frameRatio = width / height;
        if (frameRatio !== shownRatio) {
          shownRatio = frameRatio;
          setRatio(frameRatio);
        }
        if (detection) displayedReport = { at: performance.now(), detection };
        if (displayedReport?.detection.epoch !== frame.epoch) displayedReport = undefined;
        videoEpoch = frame.epoch;
        updatePeople();
        let overlayStatus = 'Live video';
        if (overlayDetection && detection) {
          overlayStatus = 'Frame matched';
        } else if (overlayDetection?.tracks.length || overlayDetection?.untrackedBoxes.length) {
          overlayStatus = 'Approximate live boxes';
        }
        if (overlayStatus !== shownOverlay) {
          shownOverlay = overlayStatus;
          setOverlay(overlayStatus);
        }
        const now = performance.now();
        if (!playing) {
          playing = true;
          sampledAt = now;
          displayedFrames = 0;
          setPlaying(true);
          setError('');
        } else {
          displayedFrames++;
        }
        if (now - sampledAt >= 3000) {
          setVideoStats(`${Math.round(displayedFrames * 1000 / (now - sampledAt))} FPS displayed`);
          sampledAt = now;
          displayedFrames = 0;
        }
      }, (message) => {
        context.clearRect(0, 0, video.width, video.height);
        paintDetections(canvas, null);
        playing = false;
        shownPeople = undefined;
        displayedReport = undefined;
        videoEpoch = undefined;
        setVideoStats('');
        setFramePeople(null);
        setPlaying(false);
        setError(message);
      });
      return () => {
        clearInterval(statsTimer);
        feed?.close();
        closeFrames();
      };
    }
    const feed = showDetections ? followDetections(camera.id) : null;
    const dimensions = () => {
      if (video.videoWidth && video.videoHeight) setRatio(video.videoWidth / video.videoHeight);
    };
    let failureHandled = false;
    let retryTimer;
    let lastProgressAt = performance.now();
    let healthySince;
    let previousVideoTime;
    let videoReady = false;
    const started = () => {
      if (failureHandled) return;
      videoReady = true;
      setError('');
      setReconnecting(false);
      setPlaying(true);
      if (feed) renderOverlay();
    };
    let shownPeople = null;
    const clearOverlay = () => {
      videoReady = false;
      paintDetections(canvas, null);
      shownPeople = null;
      setFramePeople(null);
    };
    const failed = (message, retryable = true) => {
      if (failureHandled) return;
      failureHandled = true;
      clearOverlay();
      setPlaying(false);
      setVideoStats('');
      setTransportStats('');
      setError(typeof message === 'string' ? message : 'WebRTC video unavailable');
      setReconnecting(retryable);
      if (retryable) {
        const delay = Math.min(1000 * 2 ** retryAttempts.current, 8000);
        retryAttempts.current = Math.min(retryAttempts.current + 1, 3);
        retryTimer = setTimeout(() => setRetry(value => value + 1), delay + Math.random() * 250);
      }
    };
    video.addEventListener('loadedmetadata', dimensions);
    video.addEventListener('resize', dimensions);
    video.addEventListener('playing', started);
    video.addEventListener('waiting', clearOverlay);
    video.addEventListener('stalled', clearOverlay);
    video.addEventListener('pause', clearOverlay);
    video.addEventListener('error', failed);
    const playback = playCamera(video, camera.id, failed);
    const watchdog = setInterval(() => {
      const now = performance.now();
      if (failureHandled) return;
      if (document.hidden || !video.srcObject) {
        lastProgressAt = now;
        healthySince = undefined;
        return;
      }
      if (video.currentTime !== previousVideoTime) {
        previousVideoTime = video.currentTime;
        lastProgressAt = now;
        healthySince ??= now;
        if (now - healthySince >= 5000) retryAttempts.current = 0;
      } else if (now - lastProgressAt >= 6000) {
        failed('Live video stalled.');
        playback.stop();
      } else if (now - lastProgressAt >= 2000) {
        healthySince = undefined;
      }
    }, 1000);
    let active = true;
    let sampling = false;
    const statsTimer = feed && setInterval(async () => {
      if (failureHandled || sampling || video.paused || !video.srcObject) return;
      sampling = true;
      try {
        const detectionFps = feed.sampleFps();
        const stats = await playback.playbackStats();
        if (!active || failureHandled) return;
        const { receivedFps, decodedFps, dropped, packetsLost, protocol, videoBufferMs } = stats ?? {};
        const readings = [
          `${detectionFps.toFixed(1)} FPS detection reports`,
          Number.isFinite(receivedFps) && `${Math.round(receivedFps)} FPS received`,
          Number.isFinite(decodedFps) && `${Math.round(decodedFps)} FPS decoded`,
          Number.isFinite(dropped) && dropped > 0 && `${dropped} frames dropped`,
          packetsLost > 0 && `${packetsLost} packets lost`,
          Number.isFinite(videoBufferMs) && `${Math.round(videoBufferMs)} ms video buffer`,
          protocol?.toUpperCase(),
        ];
        setTransportStats(readings.filter(Boolean).join(' · '));
      } catch {
        if (active) setTransportStats('');
      } finally {
        sampling = false;
      }
    }, 3000);
    let frameCallback;
    let status = '';
    let sampleStart;
    let sampleFrames;
    function updateOverlay(_now, frame) {
      if (failureHandled) return;
      if (sampleStart === undefined) {
        sampleStart = _now;
        sampleFrames = frame.presentedFrames;
      } else if (_now - sampleStart >= 3000) {
        const fps = Math.round((frame.presentedFrames - sampleFrames) * 1000 / (_now - sampleStart));
        setVideoStats(`${video.videoWidth}\u00d7${video.videoHeight} \u00b7 ${fps} FPS displayed`);
        sampleStart = _now;
        sampleFrames = frame.presentedFrames;
      }
      frameCallback = video.requestVideoFrameCallback(updateOverlay);
    }
    function renderOverlay() {
      if (failureHandled || !videoReady || video.paused || video.readyState < 2) return;
      const detection = feed.latestOverlay();
      paintDetections(canvas, detection, reportRef.current);
      const people = detectedPeople(feed.latestReport());
      if (people !== shownPeople) {
        shownPeople = people;
        setFramePeople(people);
      }
      const nextStatus = people === null ? feed.status(reportRef.current?.online)
        : people === 0 ? '' : detection ? 'Latest detections' : 'Waiting for fresh detections';
      if (status !== nextStatus) {
        status = nextStatus;
        setOverlay(status);
      }
    }
    feed?.onReport(renderOverlay);
    const overlayTimer = feed && setInterval(renderOverlay, 250);
    if (feed && video.requestVideoFrameCallback) {
      frameCallback = video.requestVideoFrameCallback(updateOverlay);
    }
    return () => {
      active = false;
      clearTimeout(retryTimer);
      clearInterval(watchdog);
      clearInterval(statsTimer);
      clearInterval(overlayTimer);
      if (frameCallback !== undefined) video.cancelVideoFrameCallback(frameCallback);
      video.removeEventListener('loadedmetadata', dimensions);
      video.removeEventListener('resize', dimensions);
      video.removeEventListener('playing', started);
      video.removeEventListener('waiting', clearOverlay);
      video.removeEventListener('stalled', clearOverlay);
      video.removeEventListener('pause', clearOverlay);
      video.removeEventListener('error', failed);
      feed?.close();
      playback.stop();
    };
  }, [camera.id, retry, showDetections, usesWebSocket]);
  const people = framePeople;
  return (
    <article className="camera" style={{ '--video-ratio': ratio }}>
      <header>
        <div className="camera-heading"><strong>{camera.name}</strong><span>{camera.host}</span></div>
        {onChangeView && <button type="button" className="secondary"
          aria-label={focused ? undefined : `View ${camera.name}`} onClick={onChangeView}>
          {focused ? 'Back to all cameras' : 'View camera'}
        </button>}
      </header>
      <div className="camera-viewport"><div className="picture" style={{ aspectRatio: ratio }}>
        {usesWebSocket
          ? <canvas ref={element} role="img" aria-label={`${camera.name} live video`} />
          : <video ref={element} autoPlay playsInline muted aria-label={`${camera.name} live video`} />}
        {playing && !error && tiles && <TileOverlay tiles={tiles} current={currentTile} anchorTile={anchorTile}
          path={stop?.tilePath} destination={stop?.destinationTile} occupiedTiles={occupiedTiles} labels={tileLabels}
          showZone={stop?.locationId === camera.locationId && !stop.destinationTile} />}
        <canvas className="detections" ref={canvasRef} aria-hidden="true" />
        {playing && !error && renderAreaEditor?.()}
        {error && <div className="video-error"><span>{reconnecting ? `${error} Reconnecting…` : error}</span><button onClick={() => {
          retryAttempts.current = 0;
          setError('');
          setReconnecting(false);
          setPlaying(false);
          setOverlay(WAITING_FOR_DETECTIONS);
          setVideoStats('');
          setTransportStats('');
          setRetry(value => value + 1);
        }}>Retry video</button></div>}
        {!error && !playing && <div className="video-error">Connecting to camera…</div>}
      </div></div>
      {showDetections && <footer className={people !== null ? 'online' : 'muted'}>
        {people !== null ? `Tracking live · ${people} ${people === 1 ? "person" : "people"} detected`
          : playing && !error && !usesWebSocket ? overlay : 'Waiting for camera tracking'}
        {playing && !error && (usesWebSocket
          ? <span>{videoStats && `${videoStats} · `}Video and detections synced</span>
          : <span>{videoStats} {people !== null && overlay}</span>)}
        {playing && !error && transportStats && <span className="muted">{transportStats}</span>}
      </footer>}
    </article>
  );
}

function FloorMap({ layout, visit, task, follow }) {
  const canvas = useRef(null);
  const scroller = useRef(null);
  const locations = new Map(layout.locations.map(point => [point.id, point]));
  const target = layout.bins.find(bin => bin.id === task?.binId);
  const path = visit?.stops[0]?.path ?? [];
  const current = locations.get(visit?.locationId);
  const camera = layout.cameras.find(point => point.id === visit?.lastCameraId);
  const marker = current && { x: camera?.x ?? current.x, y: current.y - 6 };
  const markerX = marker?.x;
  useEffect(() => {
    if (!follow || markerX === undefined) return;
    const element = scroller.current;
    const left = markerX * element.scrollWidth / 100;
    if (left < element.scrollLeft + 24 || left > element.scrollLeft + element.clientWidth - 24) {
      element.scrollLeft = left - element.clientWidth / 2;
    }
  }, [follow, markerX]);
  useEffect(() => {
    const element = canvas.current;
    function draw() {
      const pixelRatio = window.devicePixelRatio || 1;
      element.width = element.clientWidth * pixelRatio;
      element.height = element.clientHeight * pixelRatio;
      const context = element.getContext('2d');
      function line(points, color, width) {
        context.beginPath();
        points.forEach(({x, y}, index) => {
          const coordinates = [x * element.width / 100, y * element.height / 100];
          if (index) context.lineTo(...coordinates);
          else context.moveTo(...coordinates);
        });
        context.lineWidth = width * pixelRatio;
        context.lineJoin = 'round';
        context.strokeStyle = color;
        context.stroke();
      }
      const colors = canvasColors();
      for (const link of layout.links) line(link.map(id => locations.get(id)), colors.muted, 2);
      if (marker && path.length) {
        const route = [marker, ...path.map(id => locations.get(id))];
        if (target) route.push({x: route.at(-1).x, y: target.y}, target);
        line(route, colors.active, 4);
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    draw();
    return () => observer.disconnect();
  }, [layout, visit, task]);
  const position = ({x, y}) => ({left: `${x}%`, top: `${y}%`});
  return (
    <div className="map-scroll" ref={scroller}>
      <div className="floor-map" aria-label="Warehouse floor and pick route">
        <canvas ref={canvas} aria-hidden="true" />
        {layout.locations.map(point => <span key={point.id} className={`map-pin location ${path.includes(point.id) ? 'route' : ''}`} style={position(point)}>{point.name}</span>)}
        {layout.cameras.map(point => <span key={point.id} className="map-pin camera-pin" style={position(point)}>{point.name}</span>)}
        {layout.cages.map(point => <span aria-hidden="true" key={point.id} className="map-pin cage" style={position(point)}>{point.name}</span>)}
        {layout.bins.map(point => <span key={point.id} className={`map-pin bin ${target?.id === point.id ? 'target' : ''}`} style={position(point)}>{point.id}</span>)}
        {marker && <span role="img" aria-label={`${visit.workerId} in ${current.name}`} className={`map-pin marker ${visit.cameraFresh ? 'fresh' : ''}`} style={position(marker)} />}
      </div>
    </div>
  );
}

const taskTypeLabels = { pick: 'Pick', put: 'Put', replenishment: 'Replenishment' };

function AssignmentForm({ data, action, disabled, onSubmit, onDestinationChange, typeDestination, selfAssigneeId }) {
  const id = useId();
  const [destination, setDestination] = useState('');
  const taskTypes = data.taskTypesByBin?.[destination] ?? [];
  const groups = new Map();
  for (const bin of data.layout.bins) {
    if (bin.assignable === false) continue;
    const key = bin.warehouseZoneId ?? bin.locationId;
    if (!groups.has(key)) {
      const label = bin.warehouseZoneName ?? data.layout.locations.find(location => location.id === bin.locationId).name;
      groups.set(key, { label, bins: [] });
    }
    groups.get(key).bins.push(bin);
  }
  return (
    <form className="form" onSubmit={event => {
      event.preventDefault();
      const fields = Object.fromEntries(new FormData(event.currentTarget));
      onSubmit({ ...fields, quantity: Number(fields.quantity) });
    }}>
      {selfAssigneeId && <label>Assignee<select name="workerId" required defaultValue="">
        <option value="" disabled>Select assignee</option>
        <option value={selfAssigneeId}>Me ({selfAssigneeId})</option>
        {(data.taskAssigneeIds ?? data.workerIds).filter(id => id !== selfAssigneeId)
          .map(id => <option key={id}>{id}</option>)}
      </select></label>}
      <label>SKU<input name="item" placeholder="SKU-882" maxLength="80" required /></label>
      <div className="form-field"><label htmlFor={`${id}-bin`}>Destination location</label>
        {typeDestination ? <>
          <input id={`${id}-bin`} name="binId" list={`${id}-locations`} placeholder="B10" maxLength="80"
            autoComplete="off" autoCapitalize="characters" disabled={!groups.size} required />
          <datalist id={`${id}-locations`}>
            {[...groups.values()].flatMap(group => group.bins.map(bin =>
              <option key={bin.id} value={bin.name ?? bin.id} label={group.label} />))}
          </datalist>
        </> : <select id={`${id}-bin`} name="binId" required defaultValue=""
          onChange={event => {
            const binId = event.target.value;
            if (selfAssigneeId) setDestination(binId);
            onDestinationChange?.(binId);
          }}>
        <option value="" disabled>{groups.size ? 'Select location' : 'No mapped locations available'}</option>
        {[...groups].map(([key, group]) => (
          <optgroup key={key} label={group.label}>
            {group.bins.map(bin => <option key={bin.id} value={bin.id}>{bin.name ?? bin.id}</option>)}
          </optgroup>
        ))}
      </select>}</div>
      {selfAssigneeId && <label>Task type
        <select name="taskType" key={destination} defaultValue={taskTypes[0] ?? ''} disabled={!taskTypes.length} required>
          {!taskTypes.length && <option value="">Choose a destination first</option>}
          {taskTypes.map(type => <option key={type} value={type}>{taskTypeLabels[type]}</option>)}
        </select>
      </label>}
      <label>Quantity<input name="quantity" type="number" defaultValue="1" min="1" max="1000000" required /></label>
      <button disabled={disabled || !groups.size}>{action}</button>
    </form>
  );
}

function Tasks({ selfAssigneeId, onUnauthorized }) {
  const { data, error } = useWarehouse(onUnauthorized, '/api/state');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  async function updateTask(path, options, success) {
    setBusy(true);
    setNotice('');
    setProblem('');
    try {
      await api(path, options);
      setNotice(success);
    } catch (failure) {
      setProblem(failure.message);
    } finally {
      setBusy(false);
    }
  }
  if (!data) return <p role="status">{error || 'Loading tasks…'}</p>;
  const bins = new Map(data.layout.bins.map(bin => [bin.id, bin.name || bin.id]));
  const active = new Set(data.activeVisits.map(visit => visit.stops[0]?.taskId));
  return <>
    <h1>Tasks</h1>
    {(error || problem) && <p className="error" role="alert">{error || problem}</p>}
    {notice && <p className="signal" role="status">{notice}</p>}
    <div className="workspace">
      <section className="panel">
        <h2>Assign a task</h2>
        <AssignmentForm data={data} selfAssigneeId={selfAssigneeId} action="Assign task" disabled={busy}
          onSubmit={fields => updateTask('/api/admin/tasks', { method: 'POST', body: fields },
            `Added ${fields.item} to ${fields.workerId}’s queue.`)} />
      </section>
      <section className="panel">
        <h2>Assigned tasks</h2>
        <div className="map-scroll"><table className="data-table">
          <thead><tr><th>Assignee</th><th>SKU</th><th>Destination</th><th>Type</th><th>Quantity</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{data.tasks.map(task => <tr key={task.id}>
            <td>{task.workerId}</td><td>{task.item}</td><td>{bins.get(task.binId) || task.binId}</td>
            <td>{taskTypeLabels[task.taskType]}</td><td>{task.quantity}</td>
            <td>{task.completedAt ? 'Completed' : active.has(task.id) ? 'In progress' : 'Queued'}</td>
            <td><button type="button" className="secondary" disabled={busy || active.has(task.id)}
              aria-label={`Delete ${task.item} for ${task.workerId} at ${bins.get(task.binId) || task.binId}`}
              onClick={() => {
                const rack = bins.get(task.binId) || task.binId;
                if (window.confirm(`Permanently delete ${task.item} at ${rack} for ${task.workerId}?`)) {
                  updateTask(`/api/admin/tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE' }, 'Task deleted.');
                }
              }}>Delete</button></td>
          </tr>)}</tbody>
        </table></div>
      </section>
    </div>
  </>;
}

function newCheckInRequestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

async function assignOwnPick(fields) {
  const requestId = newCheckInRequestId();
  return waitForCheckIn(await api('/api/me/picks', { method: 'POST', body: { ...fields, requestId } }),
    `/api/me/picks/${requestId}`);
}

async function waitForCheckIn(result, statusPath) {
  for (let attempt = 0; result.status === 'pending' && attempt < 15; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    result = await api(statusPath);
  }
  if (result.status === 'pending') throw new Error('The check-in is still pending. Check your current route before retrying.');
  return result;
}

function TestCheckIn({ data }) {
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const { anchor, layout, cameraReports, activeVisits } = data;
  const camera = layout.cameras.find(camera => camera.id === anchor.cameraId);
  const activeVisit = activeVisits[0];
  const guide = activeVisit?.stops[0];
  const task = data.tasks.find(entry => entry.id === guide?.taskId);
  async function checkIn(fields) {
    if (busy || activeVisit) return;
    setBusy(true);
    setResult({ status: 'pending', message: 'Checking the tile for a worker…' });
    try {
      const result = await assignOwnPick(fields);
      const destination = layout.bins.find(bin => bin.id === fields.binId);
      setResult(result.status === 'bound' ? {
        ...result, message: `Checked in. Pick ${fields.item} at ${destination?.name ?? fields.binId}.`,
      } : result);
    } catch (error) {
      setResult({ status: 'rejected', message: error.message });
    } finally {
      setBusy(false);
    }
  }
  async function endVisit() {
    if (busy || !confirmEndVisit(activeVisit)) return;
    setBusy(true);
    try {
      await api('/api/me/end-visit', { method: 'POST', body: { visitId: activeVisit.id } });
      setResult({ status: 'ended', message: `Visit ended for ${activeVisit.workerId}.` });
    } catch (error) {
      setResult({ status: 'error', message: error.message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h1>Camera check-in test</h1>
      <div className="test-grid">
        {activeVisit ? <FloorViewer data={data} visit={activeVisit} task={task} guide={guide} follow />
          : <Camera camera={camera} report={cameraReports[camera.id]} tiles={data.tilePolygons?.[camera.id]}
            anchorTile={anchor.tileId} />}
        <div className="panel">
          <h2>Check in</h2>
          <p>Stand alone on the green check-in tile. Enter your pick and destination, then trigger check-in.</p>
          <p className="signal"><strong>Check-in tile</strong> {anchor.people === null ? 'Tracking unavailable' : `${anchor.people} ${anchor.people === 1 ? "person" : "people"} inside`}</p>
          <AssignmentForm data={data} action="Trigger check-in" disabled={busy || Boolean(activeVisit)} typeDestination
            onSubmit={checkIn} />
          {activeVisit && <p>{activeVisit.workerId} has an active visit. <button type="button" className="secondary"
            disabled={busy} onClick={endVisit}>End visit</button></p>}
          {result && <p role="status" className={result.status === 'rejected' || result.status === 'error' ? 'error' : 'signal'}>
            {result.status === 'rejected' && <strong>Last check-in failed. </strong>}{result.message}
          </p>}
        </div>
      </div>
    </section>
  );
}

function confirmEndVisit(visit) {
  return window.confirm(`End the active visit for ${visit.workerId}? Unfinished picks will stay pending.`);
}

function nextStep(layout, path) {
  const [from, to] = path ?? [];
  if (!to) return null;
  const destination = tileLabel(to, layout.tileLabels);
  const fromColumn = layout.aisle?.findIndex(column => column.tiles.includes(from)) ?? -1;
  const toColumn = layout.aisle?.findIndex(column => column.tiles.includes(to)) ?? -1;
  if (from === layout.anchorTile && toColumn >= 0) return { text: `Move right to ${destination}`, mobileText: `Move up to ${destination}` };
  if (fromColumn < 0 || toColumn < 0) return { text: `Go to ${destination}` };
  if (fromColumn !== toColumn) {
    const forward = toColumn > fromColumn;
    return { text: `Move ${forward ? 'right' : 'left'} to ${destination}`,
      mobileText: `Move ${forward ? 'up' : 'down'} to ${destination}` };
  }
  const fromRow = layout.aisle[fromColumn].tiles.indexOf(from);
  const toRow = layout.aisle[toColumn].tiles.indexOf(to);
  const towardsSouth = toRow > fromRow;
  return { text: `Move ${towardsSouth ? 'down' : 'up'} to ${destination}`,
    mobileText: `Move ${towardsSouth ? 'right' : 'left'} to ${destination}` };
}

const CAMERAS_PER_PAGE = 12;


function FloorViewer({ data, visit, task, guide, actionLink, follow, mapRequest, previewDestination, workerName, workersByTile, monitorRoutes, title = 'Warehouse floor', cameraOnly = false }) {
  const { layout, cameraReports, tilePolygons } = data;
  const titleId = useId();
  const [liveView, setShowCameras] = useState(false);
  const showCameras = cameraOnly || liveView;
  const [cameraId, setCameraId] = useState(null);
  const [cameraPage, setCameraPage] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState('');
  const viewer = useRef(null);
  const liveButton = useRef(null);
  const selectedCamera = layout.cameras.find(camera => camera.id === cameraId);
  const cameraPageCount = Math.ceil(layout.cameras.length / CAMERAS_PER_PAGE);
  const currentCameraPage = Math.min(cameraPage, Math.max(0, cameraPageCount - 1));
  const firstCamera = currentCameraPage * CAMERAS_PER_PAGE;
  const pageCameras = layout.cameras.slice(firstCamera, firstCamera + CAMERAS_PER_PAGE);
  const cameras = selectedCamera ? [selectedCamera] : pageCameras;
  const step = nextStep(layout, guide?.tilePath);
  const occupiedTiles = guide?.occupiedTiles ?? visit?.occupiedTiles ?? data.occupiedTiles;
  const blockedTiles = monitorRoutes && !visit ? data.otherPersonTiles ?? occupiedTiles : occupiedTiles;
  const atDestination = guide?.arrived;
  const hasAisle = !layout.cameraAreaRoutes && Boolean(layout.aisle?.length);
  const hasClusterTiles = layout.cameras.some(camera => Object.keys(data.clusterTilePolygons?.[camera.id] ?? {}).length > 0);
  const conveyorSignals = useConveyorSignals(data.conveyorSignals,
    layout.cameras.some(camera => data.conveyorSignals?.[camera.id]));

  useEffect(() => {
    if (!mapRequest) return;
    setShowCameras(false);
    viewer.current.scrollIntoView({ block: 'start' });
  }, [mapRequest]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === viewer.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  async function toggleFullscreen() {
    setFullscreenError('');
    try {
      if (document.fullscreenElement === viewer.current) await document.exitFullscreen();
      else await viewer.current.requestFullscreen();
    } catch {
      setFullscreenError('Full screen is unavailable in this browser window.');
    }
  }

  function openCamera(id) {
    liveButton.current.focus();
    setCameraId(id);
    setCameraPage(Math.max(0, Math.floor(layout.cameras.findIndex(camera => camera.id === id) / CAMERAS_PER_PAGE)));
    setShowCameras(true);
  }

  return (
    <section className="panel floor-viewer" ref={viewer} aria-labelledby={titleId}>
      <header className="floor-toolbar">
        <h2 id={titleId}>{showCameras ? 'Live cameras' : title}</h2>
        <div className="floor-view-controls">
          {!cameraOnly && <div className="view-switch" role="group" aria-label="Floor view">
            <button type="button" aria-pressed={!showCameras} onClick={() => setShowCameras(false)}>Map</button>
            <button type="button" ref={liveButton} aria-pressed={showCameras}
              onClick={() => setShowCameras(true)}>Live cameras</button>
          </div>}
          {document.fullscreenEnabled && <button type="button" className="secondary" onClick={toggleFullscreen}>
            {fullscreen ? 'Exit full screen' : 'Full screen'}
          </button>}
        </div>
      </header>
      {fullscreenError && <p className="error" role="alert">{fullscreenError}</p>}
      <div className="floor-context">
        {previewDestination && <p role="status">Route preview to <strong>{previewDestination}</strong></p>}
        {(visit || previewDestination) && (step || visit?.currentTile || guide?.destinationTile) && <dl className="tile-directions">
          {(step || atDestination) && <div className="next-tile"><dt>Next step on the map</dt>
            <dd>{step?.mobileText ? <><span className="desktop-direction">{step.text}</span>
              <span className="mobile-direction">{step.mobileText}</span></> : step?.text ?? (task?.guidanceStage === 0 ? 'Receiving / source reached' : task?.guidanceStage === 1
              ? 'Destination reached' : task?.requiresQr ? 'Scan the rack QR' : 'Confirm pick')}</dd>
          </div>}
          {visit?.currentTile && <div><dt>Current tile</dt><dd>{tileLabel(visit.currentTile, layout.tileLabels)}</dd></div>}
          {guide?.destinationTile && <div><dt>Destination tile</dt><dd>{tileLabel(guide.destinationTile, layout.tileLabels)}</dd></div>}
        </dl>}
        {visit && (hasAisle || hasClusterTiles) && !visit.currentTile && <p className="muted">
          {visit.lastConfirmedTile && <>Last confirmed on {tileLabel(visit.lastConfirmedTile, layout.tileLabels)}. </>}
          {visit.cameraFresh ? 'Step onto a marked tile to get live directions.' : 'Tracking paused. Waiting for a confirmed camera sighting.'}
        </p>}
        {guide?.routeBlocked && <p className="route-blocked" role="status">
          {occupiedTiles?.includes(guide.destinationTile)
            ? 'Destination blocked. Wait for the tile to clear.'
            : 'All routes are blocked. Wait for a tile to clear.'}
        </p>}
        {!fullscreen && actionLink}
      </div>
      {hasAisle && (!showCameras || visit || previewDestination || monitorRoutes?.length) && <AisleMap layout={layout}
        polygons={tilePolygons} cameraReports={cameraReports}
        visit={visit} stop={guide} task={task} occupiedTiles={occupiedTiles}
        anchorTile={layout.anchorTile} personAtCheckIn={!visit && data.anchor?.people === 1}
        follow={follow} workerName={workerName} workersByTile={workersByTile} monitorRoutes={monitorRoutes}
        conveyorSignals={showCameras ? null : conveyorSignals} onSelectCamera={openCamera} />}
      {(showCameras || !hasAisle) && (showCameras ? cameras : layout.cameras).some(camera => conveyorSignals?.[camera.id]) &&
        <div className="conveyor-status-row">
          <ConveyorLights cameras={showCameras ? cameras : layout.cameras} signals={conveyorSignals} />
        </div>}
      {showCameras && <>
        <div className="camera-selector" role="group" aria-label="Select a camera">
          <button type="button" aria-pressed={!selectedCamera} onClick={() => setCameraId(null)}>All cameras</button>
          {pageCameras.map(camera => <button type="button" key={camera.id}
            aria-pressed={selectedCamera?.id === camera.id} onClick={() => setCameraId(camera.id)}>{camera.name}</button>)}
        </div>
        {cameraPageCount > 1 && <div className="camera-selector" role="group" aria-label="Camera pages">
          <button type="button" disabled={!currentCameraPage} onClick={() => {
            setCameraPage(currentCameraPage - 1);
            setCameraId(null);
          }}>Previous</button>
          <span>{firstCamera + 1}–{firstCamera + pageCameras.length} of {layout.cameras.length} cameras</span>
          <button type="button" disabled={currentCameraPage + 1 >= cameraPageCount} onClick={() => {
            setCameraPage(currentCameraPage + 1);
            setCameraId(null);
          }}>Next</button>
        </div>}
        {cameras.length ? <div className={`cameras${selectedCamera ? ' cameras-focused' : ''}`}>
          {cameras.map(camera => <Camera key={camera.id} camera={camera} report={cameraReports[camera.id]}
            tiles={tilePolygons?.[camera.id]} tileLabels={layout.tileLabels} currentTile={visit?.currentTile} stop={guide}
            anchorTile={layout.anchorTile} focused={Boolean(selectedCamera)} occupiedTiles={blockedTiles}
            onChangeView={() => setCameraId(selectedCamera ? null : camera.id)} />)}
        </div> : <p className="muted">No cameras configured.</p>}
      </>}
      {!showCameras && !hasAisle && (hasClusterTiles
        ? <ClusterTileGrid cameras={layout.cameras} polygons={data.clusterTilePolygons} labels={layout.tileLabels}
          locationsByTile={layout.wmsLocationsByTile} routeMapColumns={layout.routeMapColumns}
          anchorTile={layout.anchorTile} visit={visit} guide={guide} occupiedTiles={blockedTiles} workerName={workerName}
          workersByTile={workersByTile} monitorRoutes={monitorRoutes} onSelectCamera={openCamera} />
        : <FloorMap layout={layout} visit={visit} task={task} follow={follow} />)}
    </section>
  );
}

function Workspace({ role, onUnauthorized, test }) {
  const { data, error } = useWarehouse(onUnauthorized);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [mapRequest, setMapRequest] = useState(0);
  const [previewBin, setPreviewBin] = useState('');
  const [preview, setPreview] = useState(null);
  const [assignedTaskId, setAssignedTaskId] = useState(null);
  const visit = data?.activeVisits[0];
  const activeTaskId = visit?.stops[0]?.taskId;
  const routePreviewBin = activeTaskId ? '' : previewBin;
  const previewKey = JSON.stringify([routePreviewBin, visit?.id, visit?.currentTile, visit?.lastConfirmedTile,
    visit?.occupiedTiles ?? data?.occupiedTiles]);

  useEffect(() => {
    if (!routePreviewBin) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ binId: routePreviewBin });
    api(`/api/me/route-preview?${query}`, { signal: controller.signal })
      .then(guide => setPreview({ key: previewKey, guide }))
      .catch(failure => { if (!controller.signal.aborted) setProblem(failure.message); });
    return () => controller.abort();
  }, [routePreviewBin, previewKey]);

  useEffect(() => {
    if (assignedTaskId && activeTaskId === assignedTaskId) {
      setPreviewBin('');
      setAssignedTaskId(null);
    }
  }, [activeTaskId, assignedTaskId]);

  async function submit(path, body, success) {
    setBusy(true);
    setNotice('');
    setProblem('');
    try {
      const response = await api(path, { method: 'POST', body });
      setNotice(response.journeyComplete ? 'Your tasks are complete. You can go now.'
        : response.hasPendingPicks === false ? 'Pick completed. Choose your next destination.' : success);
    } catch (failure) {
      setProblem(failure.message);
    } finally {
      setBusy(false);
    }
  }
  async function assignPick(fields) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    setProblem('');
    try {
      const result = await assignOwnPick(fields);
      if (result.status !== 'bound') throw new Error(result.message);
      setNotice(result.queued ? 'Pick queued. Complete your current pick first.' : 'Your pick is assigned. Follow the route on the map.');
      if (result.queued) setPreviewBin('');
      else setAssignedTaskId(result.taskId);
      setMapRequest(value => value + 1);
    } catch (failure) {
      setProblem(failure.message);
    } finally {
      setBusy(false);
    }
  }
  async function recheckIn() {
    if (busy) return;
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      const path = `/api/me/recheck-ins/${newCheckInRequestId()}`;
      const result = await waitForCheckIn(await api(path, { method: 'POST' }), path);
      if (result.status !== 'bound') throw new Error(result.message);
      setNotice('Tracking resumed. Continue your current pick.');
      setMapRequest(value => value + 1);
    } catch (failure) {
      setProblem(failure.message);
    } finally {
      setBusy(false);
    }
  }
  async function startAssignedPicks() {
    if (busy) return;
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      const path = `/api/me/check-ins/${newCheckInRequestId()}`;
      const result = await waitForCheckIn(await api(path, { method: 'POST' }), path);
      if (result.status !== 'bound') throw new Error(result.message);
      setNotice('Checked in. Follow your first task route.');
      setMapRequest(value => value + 1);
    } catch (failure) {
      setProblem(failure.message);
    } finally {
      setBusy(false);
    }
  }
  if (!data) return <p role="status">{error || 'Loading warehouse…'}</p>;
  if (test) return <><TestCheckIn data={data} />{error && <p className="error" role="alert">{error}</p>}</>;
  const stop = visit?.stops[0];
  const task = data.tasks.find(entry => entry.id === stop?.taskId);
  const bin = data.layout.bins.find(bin => bin.id === task?.binId);
  const location = data.layout.locations.find(point => point.id === visit?.locationId);
  const coversDestination = data.layout.cameras.some(camera => camera.locationId === bin?.locationId);
  const canPick = !visit?.identityPaused && (stop?.destinationTile ? stop.arrived :
    !coversDestination || (visit?.cameraFresh && visit.locationId === bin.locationId));
  const route = (stop?.path ?? []).map(id => data.layout.locations.find(point => point.id === id).name);
  const allPicksCompleted = data.tasks.length > 0 && data.tasks.every(entry => entry.completedAt);
  const hasAssignedPicks = data.tasks.some(entry => !entry.completedAt);
  const isWorkerView = role === 'worker';
  const listedTasks = isWorkerView ? data.tasks.filter(entry => !entry.completedAt) : data.tasks;
  const destination = bin?.name ?? bin?.id;
  const assignmentTitle = activeTaskId ? 'Queue a pick' : visit ? 'Start a pick' : 'Assign a pick';
  const previewDestination = data.layout.bins.find(bin => bin.id === routePreviewBin);
  const shownPreview = preview?.key === previewKey ? preview.guide : null;
  return (
    <>
      <h1>{role === 'operator' ? 'Warehouse operations' : 'My pick route'}</h1>
      {(error || problem) && <p role="alert" className="error">{error || problem}</p>}
      {notice && <p role="status" className="signal">{notice}</p>}
      <FloorViewer data={data} visit={visit}
        task={previewDestination ? { binId: routePreviewBin } : task} guide={previewDestination ? shownPreview : stop}
        previewDestination={previewDestination?.name ?? previewDestination?.id} follow mapRequest={mapRequest}
        actionLink={<a className="floor-action" href={isWorkerView ? '#current-pick' : '#assign-pick'}>
          {isWorkerView ? 'Current task' : assignmentTitle}</a>} />
      <div className="guidance-actions">
        <section className="panel" id="current-pick">
          <h2>{visit ? (task ? `${taskTypeLabels[task.taskType] ?? 'Pick'} ${task.item}` : 'Ready for next task') : 'Current task'}</h2>
          {visit ? <>
            <p className="signal">{location.name} · {visit.cameraFresh ? 'Live camera sighting' : visit.lastCameraId ? 'Last confirmed sighting' : 'Awaiting camera lock'}</p>
            {task && <p>{task.quantity} × {task.item} · <strong>{destination}</strong>{bin.warehouseZoneName && ` · ${bin.warehouseZoneName}`}</p>}
            {task && <p>{[...route, destination].join(' → ')}</p>}
            {task && <div className="pick-controls">
              {!task.requiresQr && !canPick && <p className="muted">{stop.destinationTile ? `Waiting for a live sighting on ${tileLabel(stop.destinationTile)}.`
                : `Waiting for a live sighting in the camera area for ${destination}.`}</p>}
              {task.requiresQr ? <RackScan key={task.id} expectedRack={task.binId} disabled={busy} onScan={qrCode =>
                submit('/api/me/complete-pick', { visitId: visit.id, taskId: task.id, confirmArrival: true, qrCode }, 'Task complete. Follow your next route.')} />
                : <button disabled={busy || !canPick} onClick={() => submit('/api/me/complete-pick',
                  { visitId: visit.id, taskId: task.id, confirmArrival: true }, 'Pick recorded.')}>Complete pick</button>}
            </div>}
            {!visit.cameraFresh && <div className="pick-controls">
              <p>Tracking paused. If it does not resume, stand alone on the green check-in tile and recheck in.</p>
              <button type="button" className="secondary" disabled={busy} onClick={recheckIn}>Recheck in</button>
            </div>}
            <button type="button" className="secondary" disabled={busy} onClick={() => {
              if (confirmEndVisit(visit)) submit('/api/me/end-visit', { visitId: visit.id }, 'Your visit ended.');
            }}>End visit</button>
          </> : hasAssignedPicks ? <>
            <p>Stand alone on the green tile and tap Check in to start your first task.</p>
            <button type="button" disabled={busy} onClick={startAssignedPicks}>Check in</button>
          </> : <p className="muted">{allPicksCompleted ? 'Your tasks are complete. You can go now.' : 'Waiting for an assigned task.'}</p>}
        </section>
        {!isWorkerView && <section className="panel" id="assign-pick">
          <h2>{assignmentTitle}</h2>
          {!visit && <p>Stand alone on the check-in tile to start your route.</p>}
          <AssignmentForm data={data} action={activeTaskId ? 'Queue pick' : visit ? 'Start pick' : 'Assign pick'} disabled={busy} onSubmit={assignPick}
            onDestinationChange={binId => {
              setAssignedTaskId(null);
              setPreviewBin(activeTaskId ? '' : binId);
            }} />
        </section>}
        <section className="panel picks">
        <h2>{isWorkerView ? 'Tasks to do' : 'Assigned tasks'}</h2>
        {!listedTasks.length ? <p className="muted">{isWorkerView ? 'No pending tasks.' : 'No tasks assigned.'}</p> : <ol>{listedTasks.map(task => (
          <li key={task.id}>{taskTypeLabels[task.taskType]} · {task.quantity} × {task.item} · {data.layout.bins.find(bin => bin.id === task.binId)?.name ?? task.binId}
            <span className={task.completedAt ? 'online' : 'muted'}>{task.completedAt ? 'Completed' : task.id === activeTaskId ? 'Current' : 'Pending'}</span></li>
        ))}</ol>}
        </section>
      </div>
    </>
  );
}

function CamerasView() {
  const [cameras, setCameras] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/api/cameras')
      .then(setCameras)
      .catch(err => setError(err.message));
  }, []);

  return (
    <div className="panel">
      <div className="panel-title">
        <h2>Registered Cameras (PostgreSQL core.cameras)</h2>
        <span className="badge badge-success">{cameras.length} Active Cameras</span>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="cards-grid">
        {cameras.map(cam => (
          <div key={cam.id} className="card-item">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3>{cam.name}</h3>
              <span className="badge badge-success">Active</span>
            </div>
            <p><strong>Host:</strong> {cam.host}:{cam.rtsp_port}</p>
            <p><strong>Stream:</strong> <code>{cam.stream || cam.stream_name}</code></p>
            <p><strong>RTSP Path:</strong> <small>{cam.rtsp_path}</small></p>
            {cam.station_id && <p><strong>Station ID:</strong> Station #{cam.station_id}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

function UsersView({ isAdmin }) {
  const [users, setUsers] = useState([]);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ username: '', email: '', password: '', role: 'operator' });
  const [busy, setBusy] = useState(false);

  function loadUsers() {
    api('/api/auth/users')
      .then(setUsers)
      .catch(err => setError(err.message));
  }

  useEffect(() => {
    loadUsers();
  }, []);

  async function handleRegister(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/auth/register', { method: 'POST', body: form });
      setForm({ username: '', email: '', password: '', role: 'operator' });
      loadUsers();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="workspace">
      <section className="panel">
        <h2>Create user</h2>
        <form className="form" onSubmit={handleRegister}>
          <label>Username<input value={form.username} onChange={e => setForm({ ...form, username: e.target.value })} required /></label>
          <label>Email<input type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} required /></label>
          <label>Password<input type="password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} required /></label>
          <label>Role
            <select value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}>
              <option value="operator">Operator</option>
              {isAdmin && <option value="admin">Administrator</option>}
              <option value="worker">Worker</option>
            </select>
          </label>
          <button disabled={busy}>Register User</button>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      </section>

      <section className="panel">
        <h2>System Users (PostgreSQL core.users)</h2>
        <table className="data-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Username</th>
              <th>Email</th>
              <th>Roles</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {users.map(u => (
              <tr key={u.id}>
                <td>#{u.id}</td>
                <td><strong>{u.username}</strong></td>
                <td>{u.email}</td>
                <td>
                  {u.roles.map(r => (
                    <span key={r} className="badge badge-info" style={{ marginRight: '4px' }}>{r}</span>
                  ))}
                </td>
                <td><span className="badge badge-success">Active</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function SignIn({ onSignIn, wmsMode }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function signIn(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    const id = fields.identifier || fields.workerId;
    try {
      const { user } = await api('/api/auth/login', {
        method: 'POST',
        body: { identifier: id, password: fields.password },
      });
      onSignIn(user);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel sign-in">
      <h1>{wmsMode ? 'Sign in to WMS' : 'Sign in'}</h1>
      <form className="form" onSubmit={signIn}>
        <label>
          {wmsMode ? 'WMS username' : 'Username or Email'}
          <input name="identifier" autoComplete="username" placeholder={wmsMode ? undefined : 'e.g. admin or admin@warehouse.local'} required />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <button disabled={busy}>Sign in</button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </section>
  );
}

function canAccess(account, role) {
  return account?.roles.includes(role) || (role === 'operator' && account?.roles.includes('admin'));
}

function viewFromLocation() {
  const path = location.pathname;
  if (path === '/worker') return 'worker';
  if (path === '/admin/floor-monitor') return 'floor-monitor';
  if (path === '/admin/test') return 'test';
  if (path === '/admin/cameras') return 'cameras';
  if (path === '/admin/camera-config') return 'camera-config';
  if (path === '/admin/users') return 'users';
  if (path === '/admin/tasks') return 'tasks';
  return 'operations';
}

function AdminFloorWorkspace({ onUnauthorized }) {
  const { data, error } = useWarehouse(onUnauthorized, '/api/admin/floor-monitor');
  return <FloorMonitor data={data} error={error} FloorViewer={FloorViewer} />;
}

function WmsWorkspace({ workerName, onUnauthorized, canManageManualTasks }) {
  const { data, error, refresh } = useWarehouse(onUnauthorized, '/api/wms/state', 350);
  async function checkIn(clusterId = 'cluster-1', tileId = null) {
    const requestId = newCheckInRequestId();
    const query = new URLSearchParams({ clusterId });
    if (tileId) query.set('tileId', tileId);
    const result = await waitForCheckIn(await api(`/api/wms/check-ins/${requestId}?${query}`, { method: 'POST' }),
      `/api/wms/guidance/${requestId}`);
    if (result.status !== 'bound') throw new Error(result.message ?? 'Check-in was unsuccessful.');
  }
  return <WmsTasks api={api} data={data} workerName={workerName} trackingError={error} onUnauthorized={onUnauthorized}
    FloorViewer={FloorViewer} checkIn={checkIn} refreshTracking={refresh} newRequestId={newCheckInRequestId}
    canManageManualTasks={canManageManualTasks} />;
}

function App() {
  const [view, setView] = useState(viewFromLocation);

  const role = view === 'worker' ? 'worker' : 'operator';
  const test = view === 'test';
  const [account, setAccount] = useState(undefined);
  const [provider, setProvider] = useState('local');
  const [localGuidance, setLocalGuidance] = useState(false);
  const [error, setError] = useState('');
  const operatorAccount = canAccess(account, 'operator');
  const adminAccount = canAccess(account, 'admin');
  const wmsMode = provider === 'wms' || account?.identityProvider === 'wms';
  const ownView = wmsMode || (localGuidance && account && !operatorAccount)
    ? 'tasks' : account && !operatorAccount ? 'worker' : 'operations';
  const ownPath = ownView === 'tasks' ? '/admin/tasks' : ownView === 'worker' ? '/worker' : '/admin';
  const useTaskWorkspace = wmsMode || (localGuidance && view === 'tasks');

  useEffect(() => {
    const restoreView = () => setView(viewFromLocation());
    window.addEventListener('popstate', restoreView);
    return () => window.removeEventListener('popstate', restoreView);
  }, []);

  useEffect(() => {
    if (account && !useTaskWorkspace && !canAccess(account, role)) {
      history.replaceState(null, '', ownPath);
      setView(ownView);
    }
  }, [account, role, ownPath, ownView, useTaskWorkspace]);

  useEffect(() => {
    localStorage.removeItem('wms_jwt_token');
    localStorage.removeItem('wms_jwt_user');
    api('/api/auth/provider').then(result => {
      setProvider(result.identityProvider);
      setLocalGuidance(Boolean(result.localGuidance));
    }).catch(() => {});
    api('/api/auth/me')
      .then(setAccount)
      .catch(failure => {
        if (failure.status !== 401) setError(failure.message);
        setAccount(null);
      });
  }, []);

  async function logout() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
      setAccount(null);
    } catch (failure) {
      setError(failure.message);
    }
  }

  function navigate(nextView, url) {
    history.pushState(null, '', url);
    setView(nextView);
  }

  return (
    <>
      <header className="topbar">
        <a className="brand" href={ownPath} onClick={e => { e.preventDefault(); navigate(ownView, ownPath); }}>
          Warehouse Guidance
        </a>
        {wmsMode ? <nav aria-label="Main views">
          {account && <a href="/admin/tasks" aria-current={view !== 'camera-config' && view !== 'floor-monitor' ? 'page' : undefined}
            onClick={event => { event.preventDefault(); navigate('tasks', '/admin/tasks'); }}>My tasks</a>}
          {operatorAccount && <a href="/admin/camera-config" aria-current={view === 'camera-config' ? 'page' : undefined}
            onClick={event => { event.preventDefault(); navigate('camera-config', '/admin/camera-config'); }}>Camera Configuration</a>}
        </nav> : <nav aria-label="Main views">
          {(operatorAccount || (localGuidance && account)) && <a href="/admin/tasks"
            aria-current={view === 'tasks' ? 'page' : undefined}
            onClick={e => { e.preventDefault(); navigate('tasks', '/admin/tasks'); }}>
            {localGuidance ? 'My WMS tasks' : 'Tasks'}
          </a>}
          {(!account || operatorAccount) && <><a href="/admin" aria-current={view === 'operations' ? 'page' : undefined}
            onClick={e => { e.preventDefault(); navigate('operations', '/admin'); }}>
            Operations
          </a>
          <a href="/admin/cameras" aria-current={view === 'cameras' ? 'page' : undefined}
            onClick={e => { e.preventDefault(); navigate('cameras', '/admin/cameras'); }}>
            Cameras (DB)
          </a>
          <a href="/admin/camera-config" aria-current={view === 'camera-config' ? 'page' : undefined}
            onClick={e => { e.preventDefault(); navigate('camera-config', '/admin/camera-config'); }}>
            Camera Configuration
          </a>
          <a href="/admin/users" aria-current={view === 'users' ? 'page' : undefined}
            onClick={e => { e.preventDefault(); navigate('users', '/admin/users'); }}>
            Users
          </a>
          <a href="/admin/test" aria-current={view === 'test' ? 'page' : undefined}
            onClick={e => { e.preventDefault(); navigate('test', '/admin/test'); }}>
            Check-in Test
          </a></>}
          {(!account || ownView === 'worker') && <a href="/worker" aria-current={view === 'worker' ? 'page' : undefined}
            onClick={e => { e.preventDefault(); navigate('worker', '/worker'); }}>
            My pick route
          </a>}
        </nav>}
        {adminAccount && <nav className="floor-monitor-nav" aria-label="Administration">
          <a href="/admin/floor-monitor" aria-current={view === 'floor-monitor' ? 'page' : undefined}
            onClick={event => { event.preventDefault(); navigate('floor-monitor', '/admin/floor-monitor'); }}>Live floor</a>
        </nav>}
        {account && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
            <span className="user-pill">{account.workerId} ({account.roles.join(', ')})</span>
            <button className="secondary" onClick={logout}>Sign out</button>
          </div>
        )}
      </header>
      <main className={view === 'operations' || view === 'worker' || view === 'floor-monitor' ? 'guidance-page' : undefined}>
        {error && <p role="alert" className="error">{error}</p>}
        {account === undefined ? (
          <p>Checking sign-in…</p>
        ) : view === 'floor-monitor' && account ? (
          adminAccount ? <AdminFloorWorkspace onUnauthorized={setAccount} /> : <p role="alert">Live floor requires an admin account.</p>
        ) : useTaskWorkspace && account ? (
          view === 'camera-config' && operatorAccount ? <CameraConfiguration Camera={Camera} api={api} onUnauthorized={setAccount} /> :
            <WmsWorkspace key={account.id} workerName={account.username ?? account.workerId} onUnauthorized={setAccount}
              canManageManualTasks={adminAccount} />
        ) : canAccess(account, role) ? (
          view === 'tasks' ? (
            <Tasks selfAssigneeId={account.workerId} onUnauthorized={setAccount} />
          ) : view === 'cameras' ? (
            <CamerasView />
          ) : view === 'camera-config' ? (
            <CameraConfiguration Camera={Camera} api={api} onUnauthorized={setAccount} />
          ) : view === 'users' ? (
            <UsersView isAdmin={account.roles.includes('admin')} />
          ) : (
            <Workspace key={account.id} role={role} onUnauthorized={setAccount} test={test} />
          )
        ) : (
          <SignIn onSignIn={setAccount} wmsMode={wmsMode} />
        )}
      </main>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
