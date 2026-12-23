import { defaultInputs, germanEstimate, usEstimate } from './calculation';
import type { TaxApproach } from './ledger';
import { taxAssumptions, taxSources, type TaxReport } from './report';

export function sampleTaxReport(approach: TaxApproach = 'us', count = 1): TaxReport {
  const inputs = { ...defaultInputs(), allowanceUsed: '1000' };
  const germany = approach === 'germany';
  return {
    version: 1, title: 'Annual trading estimate — best effort', generatedAt: '2026-09-17T14:30:06.000Z',
    account: { broker: 'alpaca', id: 'synthetic-report-account', environment: 'paper' },
    approach, year: 2026, currency: germany ? 'EUR' : 'USD', basisMethod: 'FIFO', completeHistory: true,
    historyCheckedAt: Date.parse('2026-09-17T14:30:00Z'), historyStatus: 'complete',
    status: 'Planning estimate', blockers: [], inputs, instruments: { AAPL: 'stock' }, includedLots: count, excludedLots: 0,
    estimate: germany ? germanEstimate(110 * count, inputs) : usEstimate(0, 200 * count, inputs),
    grossGains: { shortTerm: 0, longTerm: (germany ? 110 : 200) * count },
    lots: Array.from({ length: count }, (_, i) => ({
      id: `lot-${i + 1}`, symbol: 'AAPL', openedAt: '2024-01-03T15:00:00Z', closedAt: '2026-03-02T15:00:00Z',
      entryId: `entry-${String(i + 1).padStart(4, '0')}`, exitId: `exit-${String(i + 1).padStart(4, '0')}`, direction: 'long',
      qty: 5, costUsd: 500, proceedsUsd: 700, acquired: '2024-01-03', disposed: '2026-03-02', term: 'long', status: 'Included',
      realized: '2026-03-02', instrument: 'stock', exemption: 0, taxableGain: germany ? 110 : 200, assumptions: [],
      cost: germany ? 450 : 500, proceeds: germany ? 560 : 700, gain: germany ? 110 : 200,
      entryFx: germany ? { date: '2024-01-03', source: 'manual', rate: .9 } : undefined,
      exitFx: germany ? { date: '2026-03-02', source: 'ECB', rate: .8 } : undefined,
    })),
    unsupportedFills: [], salesWithoutPriorBuy: [], invalidFills: 0,
    assumptions: taxAssumptions(approach), sources: taxSources[approach],
  };
}
