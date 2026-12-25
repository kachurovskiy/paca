import { indexAtTime } from '../core/candle-time';
export { indexAtTime, timeAtIndex } from '../core/candle-time';
import { lowerBound } from '../core/bar-history';
import type { Candle } from './types';

/** First candle at or after a timestamp, clamped to the last available bar for drawing anchors. */
export function candleIndex(bars: readonly Candle[], time: number): number {
  return bars.length ? Math.min(lowerBound(bars, time, bar => bar.time), bars.length - 1) : 0;
}

export function candleAt(bars: readonly Candle[], time: number) {
  const bar = bars[candleIndex(bars, time)];
  return bar?.time === time ? bar : undefined;
}

export interface ViewRange { from: number; to: number }

/** Lightweight Charts maps fractional logical indices to zero. Interpolate between integer coordinates. */
export function coordinateAtIndex(index: number, coordinate: (index: number) => number | null): number | null {
  if (!Number.isFinite(index)) return null;
  const left = Math.floor(index), x = coordinate(left);
  if (x === null || !Number.isFinite(x)) return null;
  if (index === left) return x;
  const next = coordinate(left + 1);
  return next === null || !Number.isFinite(next) ? null : x + (next - x) * (index - left);
}

/** Daily and hourly charts open on calendar windows, regardless of session gaps.
 * Short/new listings show all available candles; other intervals retain 100 bars. */
export function defaultViewRange(times: readonly number[], interval: number): ViewRange {
  const months = interval === 86400 ? 12 : interval === 3600 ? 3 : 0;
  let from = Math.max(0, times.length - 100);
  if (months && times.length) {
    const start = new Date(times[times.length - 1] * 1000), day = start.getUTCDate();
    start.setUTCDate(1);
    start.setUTCMonth(start.getUTCMonth() - months);
    const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
    start.setUTCDate(Math.min(day, lastDay));
    from = Math.max(0, indexAtTime(start.getTime() / 1000, times, interval));
  }
  return {from, to:times.length + 4};
}

interface ViewPeer { read(): ViewRange | null; apply(range: ViewRange): void }
const valid = (range: ViewRange | null): range is ViewRange => !!range && Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from;

/** Only the last interacted chart publishes, so asynchronous follower updates cannot feed back. */
export class ViewRangeLink {
  private peers = new Map<string, ViewPeer>();
  private muted = new Set<string>();
  private source = '';
  private enabled = true;
  private broadcasting = false;
  private range: ViewRange | null = null;

  configure(enabled: boolean, active: string): void {
    if (!this.source) this.source = active;
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.range = null;
    if (enabled) { this.source = active; this.changed(active); }
  }
  attach(id: string, peer: ViewPeer): () => void {
    this.peers.set(id, peer);
    if (!this.source) this.source = id;
    return () => {
      if (this.peers.get(id) !== peer) return;
      this.peers.delete(id);
      if (this.source === id) this.source = this.peers.keys().next().value ?? '';
    };
  }
  lead(id: string): void { this.source = id; }
  follows(id: string): boolean { return this.enabled && this.source !== id; }
  silence(id: string, update: () => void): void {
    this.muted.add(id);
    try { update(); } finally { this.muted.delete(id); }
  }
  align(id: string): boolean {
    if (!this.enabled || !this.range) return false;
    this.peers.get(id)?.apply(this.range);
    return true;
  }
  changed(id: string): void {
    if (!this.enabled || this.source !== id || this.muted.has(id) || this.broadcasting) return;
    this.broadcasting = true;
    try {
      const range = this.peers.get(id)?.read() ?? null;
      if (!valid(range)) return;
      if (this.range && Math.abs(this.range.from - range.from) < .001 && Math.abs(this.range.to - range.to) < .001) return;
      this.range = { ...range };
      for (const [other, peer] of this.peers) if (other !== id) peer.apply(range);
    } finally { this.broadcasting = false; }
  }
}
