import type { IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, UTCTimestamp } from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { Projection } from './projection';

const violet = '#7043ca';

/** Only the calendar is added to the time scale. Projected prices live here. */
export class ProjectionLayer implements ISeriesPrimitive {
  private api?: SeriesAttachedParameter;
  private views: IPrimitivePaneView[] = [{ zOrder: () => 'normal', renderer: () => ({draw: target => this.draw(target)}) }];
  value?: Projection;
  paneViews() { return this.views; }
  attached(api: SeriesAttachedParameter) { this.api = api; }
  detached() { this.api = undefined; }
  update(value?: Projection) {
    if (this.value === value) return;
    this.value = value;
    this.api?.requestUpdate();
  }

  autoscaleInfo(from: Logical, to: Logical) {
    const {api, value} = this;
    if (!api || !value) return null;
    const start = api.chart.timeScale().timeToIndex(value.anchor as UTCTimestamp);
    if (start == null || to < start || from > start + value.points.length - 1) return null;
    const visible = value.points.slice(Math.max(0, Math.floor(from - start)), Math.ceil(to - start) + 1);
    return {priceRange: {minValue: Math.min(...visible.map(p => p.low)), maxValue: Math.max(...visible.map(p => p.high))}};
  }

  private draw(target: CanvasRenderingTarget2D) {
    const {api, value} = this;
    if (!api || !value) return;
    const scale = api.chart.timeScale();
    const first = scale.timeToCoordinate(value.anchor as UTCTimestamp);
    if (first === null || first > scale.width()) return;
    const points = value.points.map(p => ({
      x: scale.timeToCoordinate(p.time as UTCTimestamp),
      y: api.series.priceToCoordinate(p.median),
      low: api.series.priceToCoordinate(p.low),
      high: api.series.priceToCoordinate(p.high),
    }));
    if (points.some(p => p.x === null || p.low === null || p.high === null || p.y === null)) return;
    const last = points.at(-1)!;
    target.useMediaCoordinateSpace(({context: ctx, mediaSize: {width, height}}) => {
      ctx.save();
      ctx.fillStyle = '#7043ca09';
      ctx.fillRect(first, 0, last.x! - first, height);
      ctx.strokeStyle = '#7043ca88';
      ctx.setLineDash([3,4]);
      ctx.beginPath(); ctx.moveTo(first, 0); ctx.lineTo(first, height); ctx.stroke();
      ctx.fillStyle = '#8551ed32';
      ctx.beginPath();
      for (const p of points) ctx.lineTo(p.x!, p.high!);
      for (let i = points.length - 1; i >= 0; i--) ctx.lineTo(points[i].x!, points[i].low!);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = ctx.fillStyle = violet;
      ctx.lineWidth = 2;
      ctx.setLineDash([5,3]);
      ctx.beginPath();
      for (const p of points) ctx.lineTo(p.x!, p.y!);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(last.x!, last.y!, 3.5, 0, 2 * Math.PI); ctx.fill();
      const available = Math.min(width, last.x!) - Math.max(0, first);
      if (available > 55) {
        ctx.font = '600 11px "DM Sans Variable", system-ui';
        const label = available > 115 ? `Projection · ${value.cadence}` : 'Projection';
        ctx.fillText(label, Math.max(first, 0) + 5, 16, available - 8);
      }
      ctx.restore();
    });
  }
}
