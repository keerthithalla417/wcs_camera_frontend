import { canvasColors } from './palette.js';

const MAX_LIVE_OVERLAY_AGE_MS = 500;
const MAX_PREVIEW_OVERLAY_AGE_MS = 1500;
export const MAX_DETECTION_STATUS_AGE_MS = 2200;
const ICE_TIMEOUT_MS = 12000;

function waitForIce(peer, signal) {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    function cleanup() {
      peer.removeEventListener('icegatheringstatechange', changed);
      signal.removeEventListener('abort', aborted);
    }
    function changed() {
      if (peer.iceGatheringState === 'complete') {
        cleanup();
        resolve();
      }
    }
    function aborted() {
      cleanup();
      reject(signal.reason);
    }
    peer.addEventListener('icegatheringstatechange', changed);
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
  });
}

export function playCamera(video, cameraId, onError) {
  if (!window.RTCPeerConnection) {
    onError('This browser does not support WebRTC video.', false);
    return { stop() {}, async playbackStats() { return null; } };
  }

  const controller = new AbortController();
  const peer = new RTCPeerConnection();
  let resource;
  let disconnectTimer;
  const release = () => {
    if (resource) {
      fetch(resource, { method: 'DELETE', keepalive: true }).catch(() => {});
      resource = null;
    }
  };
  function stop() {
    if (controller.signal.aborted) return;
    clearTimeout(timer);
    clearTimeout(disconnectTimer);
    video.removeEventListener('playing', clearStartTimeout);
    controller.abort();
    peer.close();
    video.srcObject = null;
    release();
  }
  function failed(message = 'WebRTC video unavailable', retryable = true) {
    if (controller.signal.aborted) return;
    stop();
    onError(message, retryable);
  }
  const timer = setTimeout(failed, ICE_TIMEOUT_MS);
  function clearStartTimeout() {
    clearTimeout(timer);
  }
  video.addEventListener('playing', clearStartTimeout, { once: true });
  peer.addTransceiver('video', { direction: 'recvonly' });
  peer.ontrack = ({ track, streams }) => {
    video.srcObject = streams[0] || new MediaStream([track]);
  };
  peer.onconnectionstatechange = () => {
    clearTimeout(disconnectTimer);
    if (peer.connectionState === 'failed') failed();
    if (peer.connectionState === 'disconnected') disconnectTimer = setTimeout(failed, 5000);
  };
  async function start() {
    await peer.setLocalDescription(await peer.createOffer());
    await waitForIce(peer, controller.signal);
    const response = await fetch(`/api/streams/${encodeURIComponent(cameraId)}/whep`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp' },
      body: peer.localDescription.sdp,
      signal: controller.signal,
    });
    resource = response.headers.get('location');
    if (controller.signal.aborted) {
      release();
      return;
    }
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      const body = await response.json().catch(() => null);
      failed(typeof body?.detail === 'string' ? body.detail : 'This camera is unavailable for this account.', false);
      return;
    }
    if (response.status === 503) {
      const body = await response.json().catch(() => null);
      if (!controller.signal.aborted) {
        failed(typeof body?.detail === 'string' ? body.detail : 'The video relay is unavailable.');
      }
      return;
    }
    if (response.status !== 201 || !resource) throw new Error('WebRTC session was refused.');
    await peer.setRemoteDescription({ type: 'answer', sdp: await response.text() });
  }
  start().catch(() => {
    if (!controller.signal.aborted) failed();
  });
  let previousStats;
  async function playbackStats() {
    const reports = await peer.getStats();
    const current = Array.from(reports.values()).find(report =>
      report.type === 'inbound-rtp' && report.kind === 'video');
    const previous = previousStats;
    previousStats = current;
    if (!current || previous?.id !== current.id || current.timestamp <= previous.timestamp) return null;
    const seconds = (current.timestamp - previous.timestamp) / 1000;
    const transport = reports.get(current.transportId);
    const pair = reports.get(transport?.selectedCandidatePairId);
    const remote = reports.get(pair?.remoteCandidateId);
    const jitterSamples = current.jitterBufferEmittedCount - previous.jitterBufferEmittedCount;
    return {
      receivedFps: (current.framesReceived - previous.framesReceived) / seconds,
      decodedFps: (current.framesDecoded - previous.framesDecoded) / seconds,
      dropped: current.framesDropped - previous.framesDropped,
      packetsLost: current.packetsLost - previous.packetsLost,
      protocol: remote?.protocol,
      videoBufferMs: jitterSamples > 0
        ? 1000 * (current.jitterBufferDelay - previous.jitterBufferDelay) / jitterSamples : undefined,
    };
  }
  return { stop, playbackStats };
}

export function followDetections(cameraId) {
  const frames = [];
  const url = new URL(`/api/cameras/${encodeURIComponent(cameraId)}/detections`, window.location.href);
  url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  let reportListener;
  let socket;
  let reconnect;
  let latestReceivedAt;
  let closed = false;
  let retryDelay = 500;
  let received = 0;
  let sampledAt = performance.now();

  function connect() {
    socket = new WebSocket(url);
    socket.onopen = () => { retryDelay = 500; };
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (closed || message.type !== 'detections') return;
      const previous = frames.at(-1);
      if (previous && message.observedAt <= previous.observedAt) return;
      if (previous && previous.epoch !== message.epoch) frames.length = 0;
      frames.push(message);
      if (frames.length > 40) frames.shift();
      received++;
      latestReceivedAt = performance.now();
      reportListener?.();
    };
    socket.onclose = event => {
      frames.length = 0;
      reportListener?.();
      if (!closed && event.code !== 1008) {
        reconnect = setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 5000);
      }
    };
  }
  connect();
  return {
    onReport(callback) {
      reportListener = callback;
    },
    sampleFps() {
      const now = performance.now();
      const fps = received * 1000 / (now - sampledAt);
      sampledAt = now;
      received = 0;
      return fps;
    },
    status(apiHasReports) {
      if (socket.readyState !== WebSocket.OPEN) return 'Detection connection unavailable';
      if (apiHasReports) return 'Detection delivery interrupted';
      return latestReceivedAt === undefined ? 'Detector reports unavailable' : 'Tracking interrupted';
    },
    latestReport() {
      return performance.now() - latestReceivedAt <= MAX_DETECTION_STATUS_AGE_MS ? frames.at(-1) ?? null : null;
    },
    latestOverlay() {
      return performance.now() - latestReceivedAt <= MAX_LIVE_OVERLAY_AGE_MS ? frames.at(-1) ?? null : null;
    },
    previewOverlay(preview, displayedReport) {
      const now = performance.now();
      const recentReports = now - latestReceivedAt <= MAX_PREVIEW_OVERLAY_AGE_MS ? frames : [];
      const paired = now - displayedReport?.at <= MAX_PREVIEW_OVERLAY_AGE_MS
        ? displayedReport.detection : null;
      return detectionForPreview(recentReports, preview, paired);
    },
    close() {
      closed = true;
      reportListener = undefined;
      clearTimeout(reconnect);
      socket.close();
    },
  };
}

const lastOverlay = new WeakMap();
const FRAME_REQUEST_WINDOW = 3;

export function detectedPeople(detection) {
  if (!detection) return null;
  return detection.tracks.filter(track => !track.predicted).length + detection.untrackedBoxes.length;
}

export function detectionForPreview(frames, preview, paired) {
  function fits(frame) {
    const age = preview.observedAt - frame.observedAt;
    return frame.epoch === preview.epoch && age >= 0 && age <= MAX_PREVIEW_OVERLAY_AGE_MS;
  }
  const latest = frames.findLast(fits);
  if (paired && fits(paired) && (!latest || paired.observedAt > latest.observedAt)) return paired;
  return latest ?? null;
}

export function playCameraFrames(cameraId, render, unavailable) {
  const url = new URL(`/api/cameras/${encodeURIComponent(cameraId)}/frames`, window.location.href);
  url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const decoder = new TextDecoder();
  let socket;
  let reconnect;
  let watchdog;
  let closed = false;
  let delay = 500;

  function connect() {
    const current = socket = new WebSocket(url);
    current.binaryType = 'arraybuffer';
    const isOpen = () => !closed && socket === current && current.readyState === WebSocket.OPEN;
    let inFlight = 0;
    function requestFrames() {
      while (isOpen() && inFlight < FRAME_REQUEST_WINDOW) {
        current.send('next');
        inFlight++;
      }
    }
    function waitForFrame() {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => current.close(), 15000);
    }
    waitForFrame();
    current.onopen = requestFrames;
    let pendingFrame = null;
    let decoding = false;

    async function renderNext() {
      if (decoding || !pendingFrame || !isOpen()) return;
      const data = pendingFrame;
      pendingFrame = null;
      decoding = true;
      try {
        const metadataEnd = 4 + new DataView(data).getUint32(0);
        if (metadataEnd >= data.byteLength) throw new Error('Missing camera JPEG');
        const detection = JSON.parse(decoder.decode(new Uint8Array(data, 4, metadataEnd - 4)));
        const jpeg = new Uint8Array(data, metadataEnd);
        const bitmap = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
        try {
          if (!isOpen()) return;
          render(bitmap, detection.type === 'video' ? null : detection, detection);
          delay = 500;
        } finally {
          bitmap.close();
        }
      } catch {
        current.close();
      } finally {
        decoding = false;
        if (pendingFrame && isOpen()) void renderNext();
      }
    }

    current.onmessage = ({ data }) => {
      if (!isOpen()) return;
      inFlight--;
      waitForFrame();
      pendingFrame = data;
      requestFrames();
      void renderNext();
    };
    current.onerror = () => current.close();
    current.onclose = ({ code }) => {
      if (closed || socket !== current) return;
      clearTimeout(watchdog);
      pendingFrame = null;
      unavailable(code === 1008 ? 'Camera stream access expired' : 'Waiting for camera to reconnect…');
      if (code !== 1008) {
        reconnect = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 10000);
      }
    };
  }
  connect();
  return () => {
    closed = true;
    clearTimeout(reconnect);
    clearTimeout(watchdog);
    socket.close();
  };
}

export function paintDetections(canvas, detection, report, frameSize) {
  const ratio = window.devicePixelRatio || 1;
  // A paired video frame and its overlay must scale together, including on a resolution change.
  const width = frameSize?.width ?? Math.round(canvas.clientWidth * ratio);
  const height = frameSize?.height ?? Math.round(canvas.clientHeight * ratio);
  const labels = detection?.workerLabels ??
    (report?.epoch && report.epoch === detection?.epoch ? report.workerLabels : null);
  const previous = lastOverlay.get(canvas);
  if (previous?.detection === detection && previous?.labels === labels &&
      previous?.width === width && previous?.height === height && previous?.ratio === ratio) return;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  lastOverlay.set(canvas, { detection, labels, width, height, ratio });
  ctx.clearRect(0, 0, width, height);
  if (!detection) return;
  const colors = canvasColors();
  ctx.lineWidth = 2 * ratio;
  ctx.font = `${12 * ratio}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  function drawLabel(label, x, y, background, foreground = colors.navy) {
    const labelY = Math.max(0, y - 17 * ratio);
    const labelWidth = Math.min(width, ctx.measureText(label).width + 8 * ratio);
    const labelX = Math.min(x, width - labelWidth);
    ctx.fillStyle = background;
    ctx.fillRect(labelX, labelY, labelWidth, 17 * ratio);
    ctx.fillStyle = foreground;
    if (labelWidth > 8 * ratio) ctx.fillText(label, labelX + 4 * ratio, labelY + 8 * ratio, labelWidth - 8 * ratio);
  }
  function person(bounds, name, color, position) {
    let label = name;
    if (position?.footpoint) {
      const tile = position.tileId;
      const grid = tile === 'CHECKIN' ? 'Check-in' : tile?.replace(/^TILE_/, 'Grid ') ?? 'No unique grid';
      label += ` \u00b7 ${grid}${position.predicted || position.poseEstimated ? ' (estimated)' : ''}`;
    }
    if (position?.poseRequired && !position.footpoint) label += ' · Grid unavailable';
    const [left, top, right, bottom] = bounds;
    ctx.strokeStyle = color;
    ctx.strokeRect(left * width, top * height, (right - left) * width, (bottom - top) * height);
    drawLabel(label, left * width, top * height, color);
    if (position?.footpoint) {
      const [x, y] = position.footpoint;
      ctx.beginPath();
      ctx.arc(x * width, y * height, 4 * ratio, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = colors.navy;
      ctx.stroke();
    }
  }
  for (const track of detection?.tracks ?? []) {
    if (track.predicted) continue;
    const name = labels && Object.hasOwn(labels, track.trackId) ? labels[track.trackId] : `Track ${track.trackId}`;
    person(track.box, `Person \u00b7 ${name}`, colors.cyan, track);
  }
  detection?.untrackedBoxes.forEach((bounds, i) => person(bounds, 'Person', colors.white, detection.untrackedPositions?.[i]));
}
