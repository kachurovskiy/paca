import type { IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, UTCTimestamp } from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { PastProjection } from '../analysis/past-projections';
import type { Projection } from '../analysis/projection';

const violet = '#7043ca';

/** Only the calendar is added to the time scale. Projected prices live here. */
export class ProjectionLayer implements ISeriesPrimitive {
  private api?: SeriesAttachedParameter;
  private views: IPrimitivePaneView[] = [{ zOrder: () => 'normal', renderer: () => ({draw: target => this.draw(target)}) }];
  value?: Projection;
  private past?: PastProjection[];
  paneViews() { return this.views; }
  attached(api: SeriesAttachedParameter) { this.api = api; }
  detached() { this.api = undefined; }
  update(value?: Projection, past?: PastProjection[]) {
    if (this.value === value && this.past === past) return;
    this.value = value;
    this.past = past;
    this.api?.requestUpdate();
  }

  autoscaleInfo(from: Logical, to: Logical) {
    const {api, value} = this;
    if (!api || !value) return null;
    // Daily checkpoints on an intraday chart can be hundreds of real bars apart.
    // Include both ends of every visible segment, even when it spans the viewport.
    const scale = api.chart.timeScale();
    let minValue = Infinity, maxValue = -Infinity;
    for (const path of [value, ...(this.past ?? [])]) {
      let previous = scale.timeToIndex(path.anchor as UTCTimestamp);
      if (previous == null || previous > to) continue;
      const end = scale.timeToIndex(path.points.at(-1)!.time as UTCTimestamp);
      if (end == null || end < from) continue;
      for (let i = 1; i < path.points.length && previous <= to; i++) {
        const a = path.points[i - 1], b = path.points[i];
        const index = scale.timeToIndex(b.time as UTCTimestamp);
        if (index == null) break;
        if (index >= from) {
          minValue = Math.min(minValue, a.low, b.low);
          maxValue = Math.max(maxValue, a.high, b.high);
        }
        previous = index;
      }
    }
    return Number.isFinite(minValue) ? {priceRange: {minValue, maxValue}} : null;
  }

  private draw(target: CanvasRenderingTarget2D) {
    if (!this.value || !this.api) return;
    for (const path of this.past ?? []) this.drawPath(target, this.api, path, path.months);
    this.drawPath(target, this.api, this.value);
  }

  private drawPath(target: CanvasRenderingTarget2D, api: SeriesAttachedParameter, value: Projection, months?: number) {
    const scale = api.chart.timeScale();
    const first = scale.timeToCoordinate(value.anchor as UTCTimestamp);
    if (first === null || first > scale.width()) return;
    const end = scale.timeToCoordinate(value.points.at(-1)!.time as UTCTimestamp);
    if (end === null || end < 0) return;
    const points = value.points.map(p => ({
      x: scale.timeToCoordinate(p.time as UTCTimestamp),
      y: api.series.priceToCoordinate(p.median),
      low: api.series.priceToCoordinate(p.low),
      high: api.series.priceToCoordinate(p.high),
    }));
    if (points.some(p => p.x === null || p.low === null || p.high === null || p.y === null)) return;
    const last = points.at(-1)!;
    const observed = value.comparison?.actual;
    const actualY = observed?.length ? api.series.priceToCoordinate(observed.at(-1)!.close) : null;
    target.useMediaCoordinateSpace(({context: ctx, mediaSize: {width, height}}) => {
      ctx.save();
      if (!months) {
        ctx.fillStyle = '#7043ca09';
        ctx.fillRect(first, 0, last.x! - first, height);
      }
      ctx.strokeStyle = months ? '#7043ca44' : '#7043ca88';
      ctx.setLineDash([3,4]);
      ctx.beginPath(); ctx.moveTo(first, 0); ctx.lineTo(first, height); ctx.stroke();
      ctx.fillStyle = months ? '#8551ed1b' : '#8551ed32';
      ctx.beginPath();
      for (const p of points) ctx.lineTo(p.x!, p.high!);
      for (let i = points.length - 1; i >= 0; i--) ctx.lineTo(points[i].x!, points[i].low!);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = ctx.fillStyle = violet;
      ctx.lineWidth = months ? 1.5 : 2;
      ctx.setLineDash([5,3]);
      ctx.beginPath();
      for (const p of points) ctx.lineTo(p.x!, p.y!);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(last.x!, last.y!, 3.5, 0, 2 * Math.PI); ctx.fill();
      if (observed) {
        ctx.beginPath(); ctx.arc(first, points[0].y!, 3.5, 0, 2 * Math.PI); ctx.fill();
      }
      if (observed && actualY !== null) {
        const {x, y} = points[observed.length];
        ctx.strokeStyle = '#2063ad';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([2, 2]);
        ctx.beginPath(); ctx.moveTo(x!, y!); ctx.lineTo(x!, actualY); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#2063ad';
        ctx.strokeStyle = '#fff';
        ctx.beginPath(); ctx.arc(x!, actualY, 4, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
        ctx.fillStyle = violet;
      }
      const available = Math.min(width, last.x!) - Math.max(0, first);
      if (available > (months ? 42 : 55)) {
        ctx.font = '600 11px "DM Sans Variable", system-ui';
        const label = months ? `−${months}M` : available > 115 ? `Projection · ${value.horizon}` : 'Projection';
        const right = observed && !months;
        if (right) ctx.textAlign = 'right';
        const x = right ? Math.min(width, last.x!) - 5 : Math.max(first, 0) + 5;
        ctx.fillText(label, x, months ? 34 : 16, available - 8);
      }
      ctx.restore();
    });
  }
}
