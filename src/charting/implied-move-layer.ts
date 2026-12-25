import type { IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, UTCTimestamp } from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import { IMPLIED_PERIODS, type ImpliedMove } from '../analysis/implied-moves';

/** Current option ranges do not extend the timeline or annotate historical candles. */
export class ImpliedMoveLayer implements ISeriesPrimitive {
  private api?: SeriesAttachedParameter;
  private moves: readonly ImpliedMove[] = [];
  private time?: number;
  private format = (price:number) => price.toFixed(2);
  private readonly views: IPrimitivePaneView[] = [{zOrder:() => 'normal', renderer:() => ({draw:target => this.draw(target)})}];
  attached(api:SeriesAttachedParameter) { this.api = api; }
  detached() { this.api = undefined; }
  paneViews() { return this.views; }
  update(moves:readonly ImpliedMove[], time:number | undefined, format:(price:number)=>string) {
    this.moves = moves; this.time = time; this.format = format;
    this.api?.requestUpdate();
  }
  autoscaleInfo(from:Logical, to:Logical) {
    if (!this.api || !this.moves.length || this.time === undefined) return null;
    const index = this.api.chart.timeScale().timeToIndex(this.time as UTCTimestamp);
    if (index == null || index < from || index > to) return null;
    return {priceRange:{minValue:Math.min(...this.moves.map(move => move.low)), maxValue:Math.max(...this.moves.map(move => move.high))}};
  }
  private draw(target:CanvasRenderingTarget2D) {
    const {api, time, moves} = this;
    if (!api || time === undefined || !moves.length) return;
    const x = api.chart.timeScale().timeToCoordinate(time as UTCTimestamp);
    if (x == null) return;
    target.useMediaCoordinateSpace(({context:ctx, mediaSize:{width, height}}) => {
      if (x < 0 || x > width) return;
      ctx.save();
      ctx.font = '600 11px "DM Sans Variable", system-ui';
      ctx.textBaseline = 'middle';
      const labels: number[] = [];
      for (const move of [...moves].reverse()) {
        const {color} = IMPLIED_PERIODS[move.period];
        const low = api.series.priceToCoordinate(move.low);
        const high = api.series.priceToCoordinate(move.high);
        if (low !== null && high !== null) {
          ctx.fillStyle = color + '08';
          ctx.fillRect(Math.max(0, x - 70), Math.min(low, high), width - Math.max(0, x - 70), Math.abs(high - low));
        }
        for (const [price, y, sign] of [[move.high, high, '+'], [move.low, low, '−']] as const) {
          if (y === null || y < 0 || y > height) continue;
          ctx.strokeStyle = ctx.fillStyle = color; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
          const lineY = Math.round(y) + .5;
          ctx.beginPath(); ctx.moveTo(0, lineY); ctx.lineTo(width, lineY); ctx.stroke(); ctx.setLineDash([]);
          if (height < 70 || width < 130 || labels.some(label => Math.abs(label - y) < 18)) continue;
          labels.push(y);
          const percent = sign === '−' && move.low === 0 ? 100 : move.percent;
          const text = `${move.period} ${sign}${percent.toFixed(2)}% · ${this.format(price)}`;
          const labelWidth = Math.min(width - 16, ctx.measureText(text).width + 12);
          const labelY = Math.max(10, Math.min(height - 10, y));
          ctx.fillStyle = '#ffffffed'; ctx.fillRect(6, labelY - 9, labelWidth, 18);
          ctx.fillStyle = color; ctx.fillText(text, 12, labelY, labelWidth - 12);
        }
      }
      ctx.restore();
    });
  }
}
