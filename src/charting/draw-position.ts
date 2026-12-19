import type { Drawing } from './workspace';
import { positionLevels, positionPrice, ratioLabel, type PositionHandle, type PositionLevels } from './position-drawing';

/** Price tags are vertical grips. Only the two square handles resize time. */
export function drawPosition(ctx: CanvasRenderingContext2D, drawing: Drawing, start: number, end: number,
  width: number, priceY: (price: number) => number | null): (x: number, y: number) => PositionHandle | undefined {
  const levels = positionLevels(drawing.tool, drawing.points);
  const entry = priceY(levels.entry), target = priceY(levels.target), stop = priceY(levels.stop);
  if (entry === null || target === null || stop === null) return () => undefined;
  const left = Math.min(start, end), right = Math.max(start, end);
  const mid = (Math.max(0, left) + Math.min(width, right)) / 2;
  if (right < 0 || left > width) return () => undefined;
  ctx.save();
  ctx.fillStyle = '#08998130';
  ctx.fillRect(left, entry, right - left, target - entry);
  ctx.fillStyle = '#f2364530';
  ctx.fillRect(left, entry, right - left, stop - entry);
  ctx.font = '600 11px system-ui';
  ctx.textBaseline = 'middle';
  const lines = [
    {key: 'target', y: target, color: '#07816e', title: 'Target'},
    {key: 'stop', y: stop, color: '#c6374a', title: 'Stop'},
    {key: 'entry', y: entry, color: drawing.color, title: 'Entry'}
  ] as const;
  for (const {color, y} of lines) {
    ctx.fillStyle = color;
    ctx.fillRect(left, y - .75, right - left, 1.5);
  }
  // On narrow drawings lift the entry tag clear of the two square time grips.
  const entryText = 'Entry ' + positionPrice(levels.entry) + '  ·  R/R 1:' + ratioLabel(levels);
  const narrow = Math.min(width, right) - Math.max(0, left) < ctx.measureText(entryText).width + 46;
  const entryTag = narrow ? entry + (entry > 32 ? -19 : 19) : entry;
  const tags = lines.map(({key, y, color, title}) => {
    const label = key === 'entry' ? entryText : title + ' ' + positionPrice(levels[key]);
    const w = Math.ceil(ctx.measureText(label).width) + 26;
    const x = Math.max(1, Math.min(width - w - 1, mid - w / 2));
    const top = (key === 'entry' ? entryTag : y < entry ? Math.min(y, entryTag - 24, entry - 19)
      : Math.max(y, entryTag + 24, entry + 19)) - 10;
    ctx.beginPath();
    ctx.roundRect(x, top, w, 20, 4);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#1e2636';
    ctx.fillText(label, x + 18, top + 10.5);
    ctx.fillStyle = color;
    for (const sign of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(x + 9, top + 10 + sign * 6);
      ctx.lineTo(x + 5.5, top + 10 + sign * 1.5);
      ctx.lineTo(x + 12.5, top + 10 + sign * 1.5);
      ctx.fill();
    }
    return {key, x, top, w};
  });
  for (const x of [start, end]) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(x - 4, entry - 4, 8, 8);
    ctx.strokeStyle = drawing.color;
    ctx.lineWidth = 2;
    ctx.strokeRect(x - 4, entry - 4, 8, 8);
  }
  ctx.restore();

  return (x, y) => {
    if (Math.abs(y - entry) <= 8) {
      if (Math.abs(x - start) <= 8) return 'start';
      if (Math.abs(x - end) <= 8) return 'end';
    }
    for (const tag of tags) {
      if (x >= tag.x && x <= tag.x + tag.w && y >= tag.top && y <= tag.top + 20) return tag.key;
    }
    if (x < left - 5 || x > right + 5) return;
    let nearest: keyof PositionLevels | undefined, distance = 8;
    for (const line of lines) {
      const dy = Math.abs(y - line.y);
      if (dy <= distance) { nearest = line.key; distance = dy; }
    }
    if (nearest) return nearest;
    return x >= left && x <= right && y > Math.min(target, stop) && y < Math.max(target, stop) ? 'move' : undefined;
  };
}
