export function pixelCoverage(x, y, crop) {
  const { x: left, y: top, width, height } = crop;
  const right = left + width, bottom = top + height;
  if (!(width > 0 && height > 0) || !Number.isFinite(right) || !Number.isFinite(bottom)) return 0;

  const overlapWidth = Math.min(x + 1, right) - Math.max(x, left);
  const overlapHeight = Math.min(y + 1, bottom) - Math.max(y, top);
  return Math.max(0, overlapWidth) * Math.max(0, overlapHeight);
}
