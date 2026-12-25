import { expect, it } from 'vitest';
import { minimumBars, similarSetups } from './similar-setups';

function history(length = minimumBars, step = 0.25) {
  return Array.from({ length }, (_, i) => {
    const close = 100 + (i - 20) * step;
    return { time: 1000 + i * 60, open: close, close, high: close + 1, low: close - 1, volume: 100 };
  });
}

it('uses only earlier signals with a complete ten-bar outcome before the current pattern', () => {
  const bars = history();
  expect(similarSetups(bars.slice(1), 'buy')).toEqual([]);
  const [long] = similarSetups(bars, 'buy');
  expect(long).toMatchObject({ time: bars[20].time, entryTime: bars[21].time, exitTime: bars[30].time,
    entry: 100.25, stop: 97.25, exit: 102.5, reason: 'close', held: 10 });
  expect(long.percent).toBeCloseTo(2.2444);
  const [short] = similarSetups(bars, 'sell');
  expect(short).toMatchObject({ time: long.time, entry: long.entry, stop: 103.25, exit: 103.25, reason: 'stop', held: 9 });
  expect(short.percent).toBeCloseTo(-2.9925);
});

it('does not use subsequent returns to score the pattern or set its stop', () => {
  const bars = history();
  const [base] = similarSetups(bars, 'buy');
  bars[21].low = 90;
  expect(similarSetups(bars, 'buy')[0]).toMatchObject({ time: base.time, stop: base.stop,
    reason: 'stop', held: 1, exit: base.stop, exitTime: bars[21].time });
});

it('accounts for a gap through either stop and checks the stop before the last close', () => {
  for (const [side, open] of [['buy', 95], ['sell', 105]] as const) {
    const bars = history(minimumBars, 0);
    Object.assign(bars[30], { open, high: 106, low: 94 });
    expect(similarSetups(bars, side)[0]).toMatchObject({ reason: 'gap', exit: open, held: 10, percent: -5 });
  }
});

it('rejects dissimilar trends, very different volatility and missing range', () => {
  const bars = history();
  for (const bar of bars.slice(-21)) {
    bar.open = bar.close = 200 - bar.close;
    bar.high = bar.close + 1;
    bar.low = bar.close - 1;
  }
  expect(similarSetups(bars, 'sell')).toEqual([]);
  const flat = history(minimumBars, 0);
  flat.slice(-21).forEach(b => { b.high = 104; b.low = 96; });
  expect(similarSetups(flat, 'buy')).toEqual([]);
  flat.forEach(b => { b.high = b.low = b.close; });
  expect(similarSetups(flat, 'buy')).toEqual([]);
});

it('ranks by proximity, avoids overlapping examples and limits annotations', () => {
  const bars = history(300, 0.125);
  const matches = similarSetups(bars, 'sell');
  expect(matches).toHaveLength(5);
  expect(matches[0].time).toBe(bars.at(-32)!.time);
  for (const [i, match] of matches.entries()) {
    for (const other of matches.slice(i + 1)) expect(Math.abs(other.time - match.time)).toBeGreaterThanOrEqual(31 * 60);
  }
  expect(similarSetups(bars, 'buy').map(m => m.time)).toEqual(matches.map(m => m.time));
});
