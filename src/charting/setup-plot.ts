import type { IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, UTCTimestamp } from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';

export interface SetupPlot {
  time: number;
  entry: number;
  stop: number;
  entryLabel: string;
  stopLabel: string;
  compactEntry: string;
  compactStop: string;
}

/** Keep both badges readable even when the projected prices are only a pixel apart. */
export function labelPositions(entry: number, stop: number, height: number) {
  // Leave the indicator legend and lower-left chart attribution unobstructed.
  const inset = height >= 120 ? 40 : Math.min(height / 4, 12);
  const gap = Math.min(24, height - 2 * inset);
  const mid = Math.max(inset + gap / 2, Math.min(height - inset - gap / 2, (entry + stop) / 2));
  const top = Math.max(inset, Math.min(mid - gap / 2, Math.min(entry, stop)));
  const bottom = Math.min(height - inset, Math.max(mid + gap / 2, Math.max(entry, stop)));
  return entry <= stop ? [top, bottom] : [bottom, top];
}

/** A temporary annotation on the primary price series, independent of broker orders and saved drawings. */
export class SetupLayer implements ISeriesPrimitive {
  private api?: SeriesAttachedParameter;
  private plot: SetupPlot | null = null;
  private readonly views: IPrimitivePaneView[] = [{ zOrder: () => 'top', renderer: () => ({ draw: target => this.draw(target) }) }];
  attached(api: SeriesAttachedParameter) { this.api = api; }
  detached() { this.api = undefined; }
  paneViews() { return this.views; }

  update(plot: SetupPlot | null) {
    if (this.plot === plot) return;
    this.plot = plot;
    this.api?.requestUpdate();
  }

  // Include both levels on autoscale only while viewing the latest candle.
  // Panning back through history must not pull the price range towards today's quote.
  autoscaleInfo(from: Logical, to: Logical) {
    if (!this.api || !this.plot) return null;
    const { entry, stop, time } = this.plot;
    const index = this.api.chart.timeScale().timeToIndex(time as UTCTimestamp);
    if (index == null || index < from || index > to) return null;
    return { priceRange: { minValue: Math.min(entry, stop), maxValue: Math.max(entry, stop) } };
  }

  private draw(target: CanvasRenderingTarget2D) {
    const { api, plot } = this;
    if (!api || !plot) return;
    const x = api.chart.timeScale().timeToCoordinate(plot.time as UTCTimestamp);
    const entry = api.series.priceToCoordinate(plot.entry), stop = api.series.priceToCoordinate(plot.stop);
    if (x === null || entry === null || stop === null) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
      if (x < 0 || x > width || width < 40 || height < 20) return;
      const [entryY, stopY] = labelPositions(entry, stop, height);
      const left = Math.max(0, Math.min(x, width - 32));
      const right = Math.min(width, x + 96);
      ctx.save();
      ctx.fillStyle = 'rgba(230, 52, 79, .10)';
      ctx.fillRect(left, Math.min(entry, stop), right - left, Math.abs(stop - entry));
      ctx.font = '600 11px "DM Sans Variable", system-ui';
      ctx.textBaseline = 'middle';
      const level = (y: number, labelY: number, label: string, color: string, background: string) => {
        if (y < 0 || y > height) return;
        const line = Math.floor(y) + 0.5;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.moveTo(0, line); ctx.lineTo(width, line); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(x, line, 3, 0, 2 * Math.PI); ctx.fill();
        if (height < 48 || width < 96) return;
        const boxWidth = Math.min(width - 22, Math.ceil(ctx.measureText(label).width) + 16);
        const middle = Math.floor(labelY) + 0.5;
        ctx.beginPath(); ctx.moveTo(8 + boxWidth, middle); ctx.lineTo(18 + boxWidth, line); ctx.stroke();
        ctx.fillStyle = background;
        ctx.beginPath(); ctx.roundRect(8.5, middle - 10, boxWidth, 20, 4); ctx.fill(); ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillText(label, 16, middle, boxWidth - 14);
      };
      level(entry, entryY, width < 166 ? plot.compactEntry : plot.entryLabel, '#1e54cc', '#eff5ff');
      level(stop, stopY, width < 166 ? plot.compactStop : plot.stopLabel, '#bc2945', '#fff1f3');
      ctx.restore();
    });
  }
}
