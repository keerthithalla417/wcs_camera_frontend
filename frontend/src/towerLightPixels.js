export function segmentBrightness(pixels, color) {
  const histogram = new Uint16Array(256);
  for (let i = 0; i < pixels.length; i += 4) {
    const red = pixels[i];
    const green = pixels[i + 1];
    const value = color === 'amber' ? (red + green) >> 1 : color === 'red' ? red : green;
    histogram[value]++;
  }
  // Average the brightest quarter so the illuminated core can be smaller than the lens.
  const count = Math.ceil(pixels.length / 16);
  let remaining = count;
  let total = 0;
  for (let value = 255; remaining && value >= 0; value--) {
    const use = Math.min(remaining, histogram[value]);
    total += value * use;
    remaining -= use;
  }
  return Math.round(total / count);
}

export function collectSegment(context, frame, width, height, region, color) {
  const [[x1, y1], , [x2, y2]] = region.points;
  const left = Math.floor(x1 * width);
  const top = Math.floor(y1 * height);
  const cropWidth = Math.ceil(x2 * width) - left;
  const cropHeight = Math.ceil(y2 * height) - top;
  if (cropWidth < 2 || cropHeight < 2) return null;
  const columns = Math.min(context.canvas.width, cropWidth);
  const rows = Math.min(context.canvas.height, cropHeight);
  context.drawImage(frame, left, top, cropWidth, cropHeight, 0, 0, columns, rows);
  return segmentBrightness(context.getImageData(0, 0, columns, rows).data, color);
}

export function updateLightReading(value, region, threshold, previous) {
  if (previous?.region !== region || previous?.threshold !== threshold) previous = null;
  const delta = region.off === null ? null : value - region.off;
  const candidate = delta === null ? null : delta >= (previous?.on ? Math.max(1, threshold - 6) : threshold);
  const count = previous?.candidate === candidate ? Math.min(previous.count + 1, 3) : 1;
  return { value, region, threshold, delta, candidate, count, on: count >= 3 ? candidate : previous?.on ?? null };
}
