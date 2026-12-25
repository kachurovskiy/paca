import type { Candle } from '../core/types';
import type { PositionFinding } from './position-types';

export function positionLevels(finding: PositionFinding) {
  const actions = finding.opinion.actions ?? [];
  return {stop: finding.opinion.plan?.stop ?? actions.find(a => a.type === 'set_stop')?.price ?? null,
    target: finding.opinion.plan?.target ?? actions.find(a => a.type === 'take_profit')?.price ?? null};
}
export interface TouchFrequency {
  sessions: number; samples: number; stopTouches: number | null; targetTouches: number | null;
  medianTargetSessions: number | null;
}
/** Descriptive overlapping historical windows, not a calibrated forecast or fill simulation.
 * Each window starts at a close, then tests subsequent daily highs/lows at the SAME
 * percentage distances as today's proposed levels. Both barriers can touch in one window.
 */
export function historicalTouches(bars: readonly Candle[], side: 'long' | 'short', stop: number | null, target: number | null,
  horizons: readonly number[] = [5, 10, 20]): TouchFrequency[] {
  const reference = bars.at(-1)?.close, sign = side === 'long' ? 1 : -1;
  if (!reference || !Number.isFinite(reference) || bars.some((b, i) => ![b.time, b.open, b.high, b.low, b.close].every(Number.isFinite)
    || b.low <= 0 || b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close) || i > 0 && b.time <= bars[i - 1].time)) return [];
  const stopRatio = stop !== null && Number.isFinite(stop) && stop > 0 && (reference - stop) * sign > 0 ? stop / reference : null;
  const targetRatio = target !== null && Number.isFinite(target) && target > 0 && (target - reference) * sign > 0 ? target / reference : null;
  return horizons.filter(h => Number.isInteger(h) && h > 0).map(sessions => {
    const samples = Math.max(0, bars.length - sessions);
    let stopTouches = 0, targetTouches = 0;
    const targetTimes: number[] = [];
    for (let i = 0; i < samples; i++) {
      const base = bars[i].close; let stopHit = false, targetHit = false;
      for (let d = 1; d <= sessions; d++) {
        const b = bars[i + d];
        if (stopRatio !== null && (side === 'long' ? b.low / base <= stopRatio : b.high / base >= stopRatio)) stopHit = true;
        if (!targetHit && targetRatio !== null && (side === 'long' ? b.high / base >= targetRatio : b.low / base <= targetRatio)) {
          targetHit = true; targetTimes.push(d);
        }
      }
      if (stopHit) stopTouches++;
      if (targetHit) targetTouches++;
    }
    targetTimes.sort((a, b) => a - b);
    const mid = Math.floor(targetTimes.length / 2);
    return {sessions, samples, stopTouches: stopRatio === null ? null : stopTouches, targetTouches: targetRatio === null ? null : targetTouches,
      medianTargetSessions: targetTimes.length ? (targetTimes[mid] + targetTimes[Math.floor((targetTimes.length - 1) / 2)]) / 2 : null};
  });
}
