import { useEffect, useEffectEvent, useRef, useState } from 'react';

export function loadRackQrDecoder() {
  return import('jsqr');
}

export async function loadCodeDecoder(itemBarcode) {
  const qrDecoder = loadRackQrDecoder().then(({ default: decodeQR }) =>
    ({ data, width, height }) => decodeQR(data, width, height)?.data.trim());
  if (!itemBarcode) {
    return qrDecoder;
  }
  const [decodeQr, { BinaryBitmap, HybridBinarizer, MultiFormatOneDReader, NotFoundException, RGBLuminanceSource }] =
    await Promise.all([qrDecoder, import('@zxing/library')]);
  const reader = new MultiFormatOneDReader(new Map());
  return pixels => {
    const { data, width, height } = pixels;
    const gray = new Uint8ClampedArray(width * height);
    for (let i = 0, j = 0; i < data.length; i += 4, j += 1) {
      gray[j] = (data[i] + 2 * data[i + 1] + data[i + 2]) >> 2;
    }
    try {
      const image = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(gray, width, height)));
      return reader.decode(image).getText().trim();
    } catch (failure) {
      if (!(failure instanceof NotFoundException)) throw failure;
      return decodeQr(pixels);
    }
  };
}

export function rackCode(value) {
  const text = value.trim().toUpperCase();
  const parts = /^([ABC])-?(\d{1,2})$/.exec(text);
  return parts ? parts[1] + parts[2].padStart(2, '0') : text;
}

export function LiveRackScan({ expectedRack, itemBarcode = false, location = false, onRead, onClose }) {
  const dialog = useRef(null);
  const video = useRef(null);
  const track = useRef(null);
  const [hint, setHint] = useState('Opening camera…');
  const [error, setError] = useState('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const label = itemBarcode ? 'item barcode' : location ? 'location QR' : 'rack QR';

  function toggleTorch() {
    const videoTrack = track.current;
    if (!videoTrack) return;
    const next = !torchOn;
    videoTrack.applyConstraints({ advanced: [{ torch: next }] }).then(() => setTorchOn(next), () => {});
  }

  const checkCode = useEffectEvent(value => {
    if (!itemBarcode && rackCode(value) !== rackCode(expectedRack)) {
      setHint(`Found ${value.slice(0, 40)}. Point at the ${expectedRack} ${label}.`);
      return false;
    }
    onRead(value);
    return true;
  });

  useEffect(() => {
    const player = video.current;
    dialog.current.showModal();
    let disposed = false;
    let stream;
    let timer;

    function stop() {
      clearTimeout(timer);
      stream?.getTracks().forEach(videoTrack => videoTrack.stop());
      stream = undefined;
      track.current = null;
      player.srcObject = null;
    }

    async function start() {
      try {
        const opening = navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        }).then(media => {
          stream = media;
          if (disposed) return stop();
          track.current = stream.getVideoTracks()[0] ?? null;
          setTorchSupported(Boolean(track.current?.getCapabilities?.().torch));
          player.srcObject = stream;
          return player.play();
        });
        const [, decode] = await Promise.all([opening, loadCodeDecoder(itemBarcode)]);
        if (disposed) return;
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        function scan() {
          if (player.readyState >= 2 && player.videoWidth && player.videoHeight) {
            const scale = Math.min(1, 960 / Math.max(player.videoWidth, player.videoHeight));
            const width = Math.round(player.videoWidth * scale);
            const height = Math.round(player.videoHeight * scale);
            if (canvas.width !== width || canvas.height !== height) {
              canvas.width = width;
              canvas.height = height;
            }
            ctx.drawImage(player, 0, 0, width, height);
            const pixels = ctx.getImageData(0, 0, width, height);
            let value;
            try {
              value = decode(pixels);
            } catch {
              setError('Could not read the code. Reopen the scanner or enter the code.');
              return stop();
            }
            if (value && checkCode(value)) return stop();
          }
          timer = setTimeout(scan, 150);
        }
        setHint(`Center the ${label} in the camera.`);
        scan();
      } catch (failure) {
        const showError = !disposed;
        disposed = true;
        stop();
        if (showError) {
          setError(failure.name === 'NotAllowedError'
            ? 'Allow camera access in your browser, then reopen the scanner.'
            : 'Could not start the live camera. You can scan a photo or enter the code.');
        }
      }
    }
    void start();
    return () => {
      disposed = true;
      stop();
    };
  }, []);

  return <dialog className="live-rack-scan" ref={dialog} aria-label={`Scan ${label}`}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="panel-title rack-scan-header">
      <h2>Scan {itemBarcode ? 'Barcode' : label}{!itemBarcode && ` for ${expectedRack}`}</h2>
      <button type="button" className="rack-scan-icon-button rack-scan-close" onClick={onClose} aria-label="Close scanner">
        <span aria-hidden="true">&#10005;</span>
      </button>
    </header>
    <div className="rack-scan-viewfinder">
      <video ref={video} playsInline muted autoPlay />
      {!error && <div className="rack-scan-target" aria-hidden="true">
        <span className="rack-scan-corner rack-scan-corner-tl" />
        <span className="rack-scan-corner rack-scan-corner-tr" />
        <span className="rack-scan-corner rack-scan-corner-bl" />
        <span className="rack-scan-corner rack-scan-corner-br" />
        <span className="rack-scan-sweep" />
      </div>}
      {torchSupported && <button type="button" className={`rack-scan-icon-button rack-scan-torch${torchOn ? ' active' : ''}`}
        onClick={toggleTorch} aria-pressed={torchOn} aria-label={torchOn ? 'Turn off flash' : 'Turn on flash'}>
        <span aria-hidden="true">&#9889;</span>
      </button>}
      {!error && <p className="rack-scan-status" role="status">{hint}</p>}
      {error && <p className="rack-scan-status rack-scan-status-error" role="alert">{error}</p>}
    </div>
  </dialog>;
}
