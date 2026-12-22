import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { LiveRackScan, loadCodeDecoder } from './LiveRackScan.jsx';

const SCANNER_PAUSE_MS = 250;
const RACK_PREFIX = /^[ABC](?:-?\d{0,2})$/i;
const RACK_CODE = /^[ABC]-?\d{2}$/i;

async function readCodePhoto(file, itemBarcode) {
  const decode = await loadCodeDecoder(itemBarcode);
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('Could not open the photo. Take a new photo or enter the code.'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const longestSide = Math.max(image.naturalWidth, image.naturalHeight);
    for (const limit of [1600, 2800]) {
      const scale = Math.min(1, limit / longestSide);
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const code = decode(pixels);
      if (code) return code;
      if (scale === 1) break;
    }
    throw new Error('No code found. Move closer and take another photo.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function RackScan({ expectedRack, itemBarcode = false, location = false, disabled, onScan }) {
  const [code, setCode] = useState('');
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [live, setLive] = useState(false);
  const photoInput = useRef(null);
  const codeInput = useRef(null);
  const submitting = useRef(false);
  const liveAvailable = Boolean(navigator.mediaDevices?.getUserMedia);
  const label = itemBarcode ? 'Item barcode' : location ? 'Location QR code' : 'Rack QR code';

  useEffect(() => {
    void loadCodeDecoder(itemBarcode).catch(() => {});
  }, [itemBarcode]);

  useEffect(() => {
    if (itemBarcode && !disabled && !live) {
      codeInput.current?.focus();
      codeInput.current?.select();
    }
  }, [itemBarcode, disabled, live]);

  async function submitCode(raw) {
    const value = raw.trim();
    if (disabled || submitting.current || !value) return;
    setCode(value);
    setError('');
    submitting.current = true;
    try {
      await onScan(value);
    } finally {
      submitting.current = false;
    }
  }

  const submitScannerCode = useEffectEvent(value => {
    if (!reading) void submitCode(value);
  });

  useEffect(() => {
    if (disabled || reading || live || itemBarcode) return;
    let buffer = '';
    let timer;
    const expected = expectedRack?.trim().toUpperCase();
    const matchesCode = value => RACK_CODE.test(value) || value.toUpperCase() === expected;
    function flush() {
      clearTimeout(timer);
      const value = buffer;
      buffer = '';
      if (matchesCode(value)) submitScannerCode(value);
    }
    function capture(event) {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey ||
          event.target.closest?.('input, textarea, select, [contenteditable=true]')) {
        buffer = '';
        clearTimeout(timer);
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && matchesCode(buffer)) {
        event.preventDefault();
        flush();
        return;
      }
      if (event.key === 'Shift') return;
      clearTimeout(timer);
      const next = buffer + event.key;
      buffer = event.key.length === 1 && (RACK_PREFIX.test(next) || expected?.startsWith(next.toUpperCase())) ? next : '';
      if (buffer) timer = setTimeout(flush, SCANNER_PAUSE_MS);
    }
    document.addEventListener('keydown', capture);
    return () => {
      document.removeEventListener('keydown', capture);
      clearTimeout(timer);
    };
  }, [disabled, reading, live, expectedRack, itemBarcode]);

  async function readPhoto(event) {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (!file || disabled || reading) return;
    setReading(true);
    setError('');
    try {
      await submitCode(await readCodePhoto(file, itemBarcode));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setReading(false);
    }
  }

  return <><form className="form" onSubmit={event => {
    event.preventDefault();
    if (!reading) void submitCode(new FormData(event.currentTarget).get('rackCode') ?? '');
  }}>
    <label className="rack-scan-label">{label}
      <input ref={codeInput} name="rackCode" value={code} onChange={event => setCode(event.target.value)} maxLength={80}
        disabled={disabled || reading} autoComplete="off" autoCapitalize={itemBarcode ? 'off' : 'characters'} spellCheck={false}
        enterKeyHint="go" placeholder={`Scan or enter the ${label.toLowerCase()}`} />
    </label>
    <input type="file" ref={photoInput} accept="image/*" capture="environment" hidden disabled={disabled || reading}
      onChange={readPhoto} />
    <div className="camera-config-actions">
      {liveAvailable && <button type="button" disabled={disabled || reading} onClick={() => setLive(true)}>
        Scan with camera</button>}
      <button type="button" className="secondary" disabled={disabled || reading} onClick={() => photoInput.current.click()}>
        {reading ? 'Reading QR…' : 'Scan a photo'}</button>
      <button type="submit" disabled={disabled || reading || !code.trim()}>Confirm {itemBarcode ? 'barcode' : 'QR'}</button>
    </div>
    {!liveAvailable && !window.isSecureContext && <p className="muted">Open the app over HTTPS to use the live camera scanner.</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </form>
    {live && <LiveRackScan expectedRack={expectedRack} itemBarcode={itemBarcode} location={location}
      onClose={() => setLive(false)} onRead={value => { setLive(false); void submitCode(value); }} />}
  </>;
}
