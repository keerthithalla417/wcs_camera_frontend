import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectedPeople, detectionForPreview, followDetections } from './cameraStream.js';

const frame = (epoch, observedAt, tracks = []) => ({ epoch, observedAt, tracks, untrackedBoxes: [] });

test('preview uses a recent, earlier report from the same camera epoch', () => {
  const matching = frame('current', 1800);
  const frames = [frame('current', 1300), matching, frame('old', 1900), frame('current', 2050)];
  assert.equal(detectionForPreview(frames, frame('current', 2000)), matching);
  assert.equal(detectionForPreview([matching], frame('current', 3000)), matching);
  assert.equal(detectionForPreview(frames, frame('current', 3551)), null);
  assert.equal(detectionForPreview(frames, frame('reconnected', 2000)), null);
});

test('a fresh empty report clears older person boxes', () => {
  const older = frame('current', 1800, [{ trackId: '1' }]);
  const empty = frame('current', 1900);
  const result = detectionForPreview([older, empty], frame('current', 2000));
  assert.equal(result, empty);
  assert.equal(detectedPeople(result), 0);
  assert.equal(detectedPeople(null), null);
});

test('preview can use a paired report while the metadata socket catches up', () => {
  const paired = frame('current', 1900, [{ trackId: '1' }]);
  const newerEmpty = frame('current', 1950);
  const preview = frame('current', 2000);
  assert.equal(detectionForPreview([], preview, paired), paired);
  assert.equal(detectionForPreview([newerEmpty], preview, paired), newerEmpty);
  assert.equal(detectionForPreview([], frame('reconnected', 2000), paired), null);
  assert.equal(detectionForPreview([], frame('current', 3401), paired), null);
});

test('WebRTC displays incoming reports without frame matching and expires old boxes', () => {
  const previousWindow = globalThis.window;
  const previousSocket = globalThis.WebSocket;
  const previousPerformance = globalThis.performance;
  let socket;
  let now = 100;
  globalThis.window = { location: new URL('https://warehouse.test/admin') };
  globalThis.performance = { now: () => now };
  globalThis.WebSocket = class {
    constructor() { socket = this; }
    close() {}
  };
  const feed = followDetections('rtsp-122');
  const send = report => socket.onmessage({ data: JSON.stringify({ type: 'detections', ...report }) });
  const tracked = [{ trackId: '1', box: [0.1, 0.1, 0.2, 0.2] }];
  let updates = 0;
  feed.onReport(() => { updates++; });
  try {
    send({ ...frame('current', 2000, tracked), processingMs: 900 });
    assert.equal(updates, 1);
    assert.equal(detectedPeople(feed.latestOverlay()), 1);

    now += 501;
    assert.equal(feed.latestOverlay(), null);
    assert.equal(detectedPeople(feed.latestReport()), 1);

    send(frame('current', 2200));
    assert.equal(detectedPeople(feed.latestOverlay()), 0);
    send(frame('current', 2100, tracked));
    assert.equal(updates, 2);
    assert.equal(detectedPeople(feed.latestOverlay()), 0);

    send(frame('reconnected', 2300, tracked));
    assert.equal(feed.latestOverlay().epoch, 'reconnected');
    assert.equal(detectedPeople(feed.latestOverlay()), 1);
  } finally {
    feed.close();
    globalThis.window = previousWindow;
    globalThis.WebSocket = previousSocket;
    globalThis.performance = previousPerformance;
  }
});
