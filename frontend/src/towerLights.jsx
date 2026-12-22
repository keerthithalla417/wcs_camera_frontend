import { useEffect, useRef, useState } from 'react';
import { collectSegment, updateLightReading } from './towerLightPixels.js';

const segments = { red: 'Red', amber: 'Amber', green: 'Green' };
const colors = Object.keys(segments);
const readingKey = (id, color) => `${id}:${color}`;
const defaultConfig = { threshold: 25, towers: [] };

function readSaved(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved?.towers) && Number.isInteger(saved.threshold)) return saved;
  } catch {
    // Storage can be unavailable on shared or privacy-restricted browsers.
  }
  return defaultConfig;
}

function stateLabel(region, reading, live) {
  if (!region) return 'Draw region';
  if (region.off === null) return 'Set off reference';
  if (!live) return 'Waiting for video';
  if (reading?.on == null) return 'Measuring';
  return reading.on ? 'On' : 'Off';
}

export function TowerLights({ Camera, camera, AreaEditor }) {
  const storageKey = `wms:tower-lights:${camera.id}:v1`;
  const [config, setConfig] = useState(() => readSaved(storageKey));
  const [towerId, setTowerId] = useState(null);
  const [color, setColor] = useState('red');
  const [drawing, setDrawing] = useState(null);
  const [readings, setReadings] = useState(null);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const scratch = useRef(null);
  const lastSampleAt = useRef(-Infinity);
  const freshnessTimer = useRef(null);
  const tower = config.towers.find(item => item.id === towerId) ?? config.towers[0];
  const regions = tower?.regions ?? {};
  const activeReading = tower && readings?.[readingKey(tower.id, color)];

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(config));
    } catch {
      setStorageUnavailable(true);
    }
  }, [config, storageKey]);
  useEffect(() => () => clearTimeout(freshnessTimer.current), []);

  function sampleFrame(frame, width, height) {
    const now = performance.now();
    if (!width || !height || now - lastSampleAt.current < 200) return;
    lastSampleAt.current = now;
    if (!config.towers.some(item => Object.keys(item.regions).length)) return;
    if (!scratch.current) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 24;
      scratch.current = canvas.getContext('2d', { willReadFrequently: true });
    }
    const samples = [];
    try {
      for (const { id, regions: areas } of config.towers) {
        for (const [segment, region] of Object.entries(areas)) {
          const value = collectSegment(scratch.current, frame, width, height, region, segment);
          if (value !== null) samples.push([readingKey(id, segment), region, value]);
        }
      }
    } catch {
      setReadings(null);
      return;
    }
    setReadings(previous => Object.fromEntries(samples.map(([key, region, value]) =>
      [key, updateLightReading(value, region, config.threshold, previous?.[key])])));
    clearTimeout(freshnessTimer.current);
    freshnessTimer.current = setTimeout(() => setReadings(null), 2000);
  }

  function editTower(update) {
    setConfig(previous => ({ ...previous, towers: previous.towers.map(item => item.id === tower.id ? update(item) : item) }));
  }

  function addTower() {
    const id = Math.max(0, ...config.towers.map(item => item.id)) + 1;
    setConfig(previous => ({ ...previous, towers: [...previous.towers, { id, name: `Tower ${id}`, regions: {} }] }));
    setTowerId(id);
    setColor('red');
  }

  function saveRegion(segment, points) {
    editTower(item => ({ ...item, regions: { ...item.regions, [segment]: { points, off: null } } }));
    setColor(segment);
    setDrawing(null);
  }

  const outlinePoints = Object.fromEntries(Object.entries(regions).map(([segment, region]) => [segment, region.points]));
  return <div className="camera-config">
    <div className="panel form">
      <div className="camera-config-actions">
        <button type="button" disabled={Boolean(drawing)} onClick={addTower}>Add tower</button>
      </div>
      {tower ? <>
        <label>Tower
          <select value={tower.id} disabled={Boolean(drawing)} onChange={event => setTowerId(Number(event.target.value))}>
            {config.towers.map(item => <option value={item.id} key={item.id}>{item.name.trim() || `Tower ${item.id}`}</option>)}
          </select>
        </label>
        <label>Tower name
          <input value={tower.name} maxLength={32} disabled={Boolean(drawing)}
            onChange={event => editTower(item => ({ ...item, name: event.target.value }))} />
        </label>
        <label>Light segment
          <select value={color} disabled={Boolean(drawing)} onChange={event => setColor(event.target.value)}>
            {colors.map(segment => <option value={segment} key={segment}>{segments[segment]}</option>)}
          </select>
        </label>
        <div className="camera-config-actions">
          {drawing ? <button type="button" className="secondary" onClick={() => setDrawing(null)}>Cancel drawing</button>
            : <button type="button" className="secondary" onClick={() => setDrawing(color)}>
              {regions[color] ? 'Redraw region' : 'Draw region'}</button>}
          <button type="button" className="secondary" disabled={Boolean(drawing) || !activeReading || activeReading.region !== regions[color]}
            onClick={() => editTower(item => ({ ...item, regions: { ...item.regions,
              [color]: { ...item.regions[color], off: activeReading.value } } }))}>Capture off reference</button>
        </div>
        <p className="muted">{drawing ? `Drag a tight rectangle over the ${drawing} lens.` :
          'Choose a lens and capture its reference while that segment is off.'}</p>
        <label>Brightness increase to count as on
          <input type="number" min="1" max="255" step="1" value={config.threshold} onChange={event => {
            const threshold = event.target.valueAsNumber;
            if (Number.isInteger(threshold) && threshold >= 1 && threshold <= 255) {
              setConfig(previous => ({ ...previous, threshold }));
            }
          }} />
        </label>
        <button type="button" className="secondary" disabled={Boolean(drawing)} onClick={() =>
          setConfig(previous => ({ ...previous, towers: previous.towers.filter(item => item.id !== tower.id) }))}>Remove tower</button>
      </> : <p>Add a tower to draw its red, amber, and green regions.</p>}
      <p className="muted">{storageUnavailable ? 'Browser storage is unavailable. Changes will be lost on reload.' : 'Regions and references are saved in this browser.'}</p>
    </div>
    <div className="tower-light-monitor">
      <Camera camera={camera} onFrame={sampleFrame} renderAreaEditor={() => tower && <AreaEditor
        key={tower.id} tiles={outlinePoints} visibleTiles={Object.keys(outlinePoints)} selected={regions[color] ? color : null}
        drawingTile={drawing} areaLabel={segment => segments[segment]} onSelect={setColor}
        onFinishDrawing={saveRegion} onEdit={saveRegion} />} />
      {config.towers.length > 0 && <div className="panel tower-light-readings">
        <h2>Live light readings</h2>
        <table>
          <thead><tr><th>Tower</th><th>Segment</th><th>State</th><th>Live level</th><th>Off level</th><th>Change</th></tr></thead>
          {config.towers.map(item => {
            const rows = colors.map(segment => {
              const region = item.regions[segment];
              const sample = readings?.[readingKey(item.id, segment)];
              const reading = sample?.region === region && sample?.threshold === config.threshold ? sample : null;
              return { segment, region, reading };
            });
            const active = rows.filter(({ reading }) => reading?.on).map(({ segment }) => segments[segment]);
            const summary = active.length ? active.join(' + ') : rows.every(({ reading }) => reading?.on === false) ? 'Off' : 'Unknown';
            return <tbody key={item.id}>{rows.map(({ segment, region, reading }, index) => {
              const delta = reading?.delta;
              return <tr key={segment}>
                {index === 0 && <th scope="rowgroup" rowSpan={colors.length}>
                  {item.name.trim() || `Tower ${item.id}`}<br /><strong>{summary}</strong>
                </th>}
                <td><span className={`tower-light-dot tower-light-${segment}`} aria-hidden="true" />{segments[segment]}</td>
                <td className={reading?.on ? 'signal' : ''}>{stateLabel(region, reading, readings !== null)}</td>
                <td>{reading?.value ?? '—'}</td><td>{region?.off ?? '—'}</td>
                <td>{delta == null ? '—' : `${delta > 0 ? '+' : ''}${delta}`}</td>
              </tr>;
            })}</tbody>;
          })}
        </table>
      </div>}
    </div>
  </div>;
}
