import { expect, it } from 'vitest';
import { positionChartLevels } from './position-chart-levels';
import type { PositionFinding } from '../research/position-types';

it('distinguishes broker stops, AI proposals, alerts and dated evidence even at the same price', () => {
  const finding: PositionFinding = {fingerprint: 'saved', model: 'test/vision', asOf: '2026-09-17', createdAt: 1, cost: null,
    position: {symbol: 'SPY', side: 'short', quantity: 10, averageEntry: 100,
      stops: [{type: 'stop_limit', quantity: 5, stopPrice: 105, limitPrice: 106, status: 'held'},
        {type: 'trailing_stop', quantity: 5, stopPrice: null, limitPrice: null, status: 'new'}]},
    opinion: {assessment: 'caution', summary: 'Range.', trend: 'Range.', protection: 'Held stop.', invalidation: 'Above range.', strengths: [], concerns: [],
      actions: [{type: 'set_stop', price: 105, fraction: null, reason: 'Above resistance.'}, {type: 'reduce', price: null, fraction: .5, reason: 'Exposure.'}],
      alerts: [{price: 105, direction: 'up', label: 'Resistance', reason: 'Prior range.'}],
      chartReferences: [{label: 'Swing high', price: 105, date: '2026-09-15'}, {label: 'Volume event', price: null, date: '2026-09-16'}]}};
  const levels = positionChartLevels(finding);
  expect(levels.map(l => [l.source, l.price, l.date])).toEqual([
    ['Position', 100, null], ['Broker snapshot', 105, null], ['Broker snapshot', 106, null], ['AI proposal', 105, null],
    ['AI alert suggestion', 105, null], ['AI chart reference', 105, '2026-09-15'], ['AI chart reference', null, '2026-09-16']]);
  expect(levels[1].detail).toContain('held');
  const legacy = {...finding, opinion: {...finding.opinion, actions: undefined, chartReferences: undefined}};
  expect(positionChartLevels(legacy)).toHaveLength(4);
});
