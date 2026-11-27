import type { ISeriesApi, SeriesType, UTCTimestamp } from 'lightweight-charts';

/** The fields used by the terminal's candle, line and histogram series. */
export type ChartDatum = {
  time: UTCTimestamp;
  open?: number; high?: number; low?: number; close?: number;
  value?: number; color?: string;
};
type Series = Pick<ISeriesApi<SeriesType>, 'setData' | 'update'>;
const equal = (a: ChartDatum, b: ChartDatum) => a.time === b.time && a.open === b.open && a.high === b.high &&
  a.low === b.low && a.close === b.close && a.value === b.value && a.color === b.color;

/** Keep live changes incremental, but replace history when a study revises earlier points. */
export class SeriesData {
  private previous = new WeakMap<Series, ChartDatum[]>();

  write(series: Series, next: ChartDatum[]): void {
    const previous = this.previous.get(series);
    // Replay, rolling history limits, backfills and repainting indicators can change any point.
    // Check the complete prefix instead of assuming every study only changes its final value.
    let replace = !previous || !previous.length || next.length < previous.length;
    if (!replace && previous) {
      for (let i = 0; i < previous.length; i++) {
        if (previous[i].time !== next[i].time || (i < previous.length - 1 && !equal(previous[i], next[i]))) {
          replace = true; break;
        }
      }
    }
    if (replace) {
      if (!previous || previous.length || next.length) series.setData(next);
    } else if (previous) {
      const last = previous.length - 1;
      if (!equal(previous[last], next[last])) series.update(next[last]);
      for (let i = previous.length; i < next.length; i++) series.update(next[i]);
    }
    this.previous.set(series, next);
  }
}
