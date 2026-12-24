import { expect, it } from 'vitest';
import { taxSupportMessage } from './support-message';
import { sampleTaxReport } from './report-test-fixtures';
import { tradingFill } from './cash-test-fixtures';

it('does not create broker complaints for clean reports or local tax/FX limitations', () => {
  const report = sampleTaxReport('germany');
  expect(taxSupportMessage(report)).toBeNull();
  report.blockers = ['Missing EUR rate']; report.missingExchangeRateDates = ['2026-03-31'];
  report.excludedLots = 1; report.unsupportedFills = [tradingFill('option-id', 'buy', 1, 100, '2026-03-31', 'AAPL260320C00200000')];
  report.completeHistory = false; // A running/paused import alone is not a support problem.
  expect(taxSupportMessage(report)).toBeNull();
});

it('includes remaining quantity and broker evidence while allowing legitimate short positions', () => {
  const report = sampleTaxReport('germany'); report.account.environment = 'live';
  report.salesWithoutPriorBuy = [{ fill: tradingFill('sell-source-id', 'sell', 10, 123, '2026-03-31', 'EXM'), qty: 3.125 }];
  const message = taxSupportMessage(report)!;
  expect(message).toContain('Subject: Account activity reconciliation for 2026 (LIVE)');
  expect(message).toContain('synthetic-report-account (live)'); expect(message).toContain('2026 German tax reconciliation');
  expect(message).toContain('import marked complete'); expect(message).toContain('2026-09-17T14:30:00.000Z');
  expect(message).toContain('1 sell entry has remaining quantities without matching purchases across 1 symbol');
  expect(message).toContain('EXM: 3.125 unmatched shares; execution 2026-03-31T15:00:00Z; fill ID sell-source-id');
  expect(message).toContain('open short positions, transferred holdings, corporate actions, or missing historical activity');
  expect(message).not.toContain('10 unmatched shares'); expect(message).not.toContain('entry-0001');
});

it('limits examples in a large history and states that more IDs are available', () => {
  const report = sampleTaxReport();
  report.salesWithoutPriorBuy = Array.from({ length: 250 }, (_, i) => ({ fill: tradingFill(`sell-${i}`, 'sell', 1, 10, '2026-03-31', `EXM${i}`), qty: 1 }));
  const message = taxSupportMessage(report)!;
  expect(message).toContain('250 sell entries'); expect(message).toContain('across 250 symbols');
  expect(message.match(/fill ID /g)).toHaveLength(5);
  expect(message).toContain('Showing 5 of 250 entries'); expect(message).not.toContain('EXM5:');
  expect(message.length).toBeLessThan(1800);
});

it('identifies incomplete imports and all-history invalid records without sharing raw errors or tax inputs', () => {
  const report = sampleTaxReport(); report.completeHistory = false; report.historyCheckedAt = undefined;
  report.historyError = 'Failure with apca-api-secret-key=do-not-share';
  report.cashInterest.error = 'Authorization: secret-token'; report.cashActivities.error = 'private account payload';
  report.inputs.germanyAdjustment = '991234'; report.invalidFills = 2;
  const message = taxSupportMessage(report)!;
  expect(message).toContain('import incomplete; last checked not recorded');
  expect(message).toContain('may be due to missing local records');
  expect(message).toContain('trading history; cash interest; dividends, fees and withholding');
  expect(message).toContain('not limited to 2026'); expect(message).toContain('2 invalid or conflicting fill records');
  expect(message).not.toContain('without matching purchases');
  for (const privateValue of ['apca-api-secret-key', 'do-not-share', 'secret-token', 'private account payload', '991234']) expect(message).not.toContain(privateValue);
});

it('does not claim cached complete history is missing after an unrelated refresh failure', () => {
  const report = sampleTaxReport(); report.cashInterest.error = 'Failed to refresh';
  const message = taxSupportMessage(report)!;
  expect(message).toContain('Trading history: import marked complete');
  expect(message).toContain('latest import/refresh failed for: cash interest');
  expect(message).toContain('previously cached records may be stale');
  expect(message).not.toContain('imported history is incomplete');
});
