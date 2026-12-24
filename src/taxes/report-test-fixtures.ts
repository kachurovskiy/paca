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
    cashInterest: { complete: true, checkedAt: Date.parse('2026-09-17T14:30:00Z'), error: '', total: 0, totalUsd: 0, rows: [] },
    cashActivities: { complete: true, checkedAt: Date.parse('2026-09-17T14:30:00Z'), error: '', rows: [], fees: [], realizedTradingFees: 0,
      totals: { ordinaryDividends: 0, capitalDistributions: 0, grossDividends: 0, taxableDividends: 0, withholding: 0, federalWithholding: 0, foreignCredit: 0, missingDates: [], feesPaid: { trading: 0, transfer: 0, other: 0 } } },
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

/** Synthetic scale regression: partial fills, long broker IDs, and repeated evidence. */
export function largeGermanTaxReport(): TaxReport {
  const report = sampleTaxReport('germany', 1362);
  const symbol = (i: number) => `EXM${String(i % 497).padStart(3, '0')}`;
  const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  report.classifications = Object.fromEntries(Array.from({ length: 497 }, (_, i) => [symbol(i), {
    treatment: i % 2 ? 'fund' as const : 'stock' as const, name: `Example Global Investments ${i} Corporation ${i % 2 ? 'ETF' : 'Common Stock'}`,
    source: 'Alpaca asset catalog' as const, reason: i % 2 ? 'Fund or exchange-traded product included; no partial exemption assumed.'
      : 'Broker name explicitly identifies common or ordinary shares.', checkedAt: report.historyCheckedAt!,
  }]));
  report.lots = report.lots.map((lot, i) => {
    const date = new Date(Date.UTC(2026, 0, 1 + i % 63)).toISOString().slice(0, 10);
    return { ...lot, symbol: symbol(i % 552), entryId: id(i % 552), exitId: id(552 + i),
      openedAt: '2024-01-03T15:00:00.123456789Z', closedAt: `${date}T15:00:00.123456789Z`, disposed: date, realized: date,
      instrument: i % 552 % 497 % 2 ? 'fund' as const : 'stock' as const,
      assumptions: i % 552 % 497 % 2 ? ['No fund partial exemption assumed.'] : [], exitFx: { date, rate: .8, source: 'ECB' as const } };
  });
  return report;
}
