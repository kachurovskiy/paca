import { expect, it } from 'vitest';
import { analyzeTrend, sizeTrade } from './trade-plan';

function series(step = 0.25, width = 1) {
  return Array.from({ length: 30 }, (_, i) => {
    const close = 100 + (i - 29) * step;
    return { time: 1000 + i * 60, open: close, close, high: close + width, low: close - width, volume: 100 };
  });
}
function trend(step = 0.25, width = 1) {
  const result = analyzeTrend(series(step, width), step < 0 ? 'sell' : 'buy');
  if ('reason' in result) throw new Error(result.reason);
  return result;
}
const account = { equity: 10_000, availableCents: 2_000_000, riskPercent: 1, shortingEnabled: true,
  quote: { bid: 99.98, ask: 100.02, price: 100 } };

it('sizes long and short limits using the correct quote side, ATR and equity risk', () => {
  expect(sizeTrade(trend(), account)).toMatchObject({
    side: 'buy', entry: 100.02, stop: 97.02, shares: 33, budget: 100, perShare: 3, risk: 99, cap: null,
  });
  expect(sizeTrade(trend(-0.25), { ...account, riskPercent: 0.5 })).toMatchObject({
    side: 'sell', entry: 99.98, stop: 102.98, shares: 16, budget: 50, perShare: 3, risk: 48, cap: null,
  });
  expect(sizeTrade(trend(), { ...account, quote: null })).toMatchObject({ entry: 100, stop: 97 });
});

it('places a stop beyond the recent swing when it is wider than 1.5 ATR', () => {
  expect(sizeTrade(trend(1), account)).toMatchObject({ stop: 94.99, shares: 19, risk: 95.57 });
  expect(sizeTrade(trend(-1), account)).toMatchObject({ stop: 105.01, shares: 19, risk: 95.57 });
});

it('caps shares by available capital, the short reserve and the ticket maximum', () => {
  const limited = { ...account, availableCents: 101_000 };
  expect(sizeTrade(trend(), limited)).toMatchObject({ shares: 10, cap: 'buying power' });
  expect(sizeTrade(trend(-0.25), limited)).toMatchObject({ shares: 9, cap: 'buying power' });
  expect(sizeTrade(trend(), { ...account, equity: 1e8, availableCents: 2e9 })).toMatchObject({ shares: 100000, cap: 'share limit' });
});

it('uses the selected side even against the trend or in a sideways market', () => {
  const short = analyzeTrend(series(), 'sell');
  if ('reason' in short) throw new Error(short.reason);
  expect(short).toMatchObject({ side: 'sell', swing: 101 });
  expect(sizeTrade(short, account)).toMatchObject({ entry: 99.98, stop: 102.98, shares: 33 });
  expect(analyzeTrend(series(0), 'buy')).toMatchObject({ side: 'buy', swing: 99 });
  expect(analyzeTrend(series(0, 0), 'buy')).toHaveProperty('reason');
  expect(analyzeTrend(series().slice(-20), 'sell')).toHaveProperty('reason');
});

it('rejects invalid prices, crossed quotes, disabled shorts and sub-share budgets', () => {
  for (const change of [{ equity: NaN }, { riskPercent: 0.01 }, { riskPercent: 0 }, { riskPercent: 1.234 },
    { availableCents: 100 }, { quote: { bid: 102, ask: 101, price: 100 } }])
    expect(sizeTrade(trend(), { ...account, ...change })).toHaveProperty('reason');
  expect(sizeTrade(trend(-1), { ...account, shortingEnabled: false })).toHaveProperty('reason');
  expect(sizeTrade({ ...trend(), range: 100 }, account)).toHaveProperty('reason');
});

it('handles sub-dollar ticks and the minimum cent of stop clearance', () => {
  const penny = { ...trend(), fast: 0.45, close: 0.5, swing: 0.499, range: 0.001 };
  const quote = { bid: 0.4991, ask: 0.50101, price: 0.5 };
  expect(sizeTrade(penny, { ...account, quote })).toMatchObject({ entry: 0.5011, stop: 0.49, shares: 9009 });
});
