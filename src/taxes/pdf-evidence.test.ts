import { expect, it } from 'vitest';
import { germanPdfEvidence } from './pdf-evidence';
import { sampleTaxReport } from './report-test-fixtures';

it('shares identical fills and notes while keeping distinct short-sale currency evidence', () => {
  const report = sampleTaxReport('germany', 3);
  report.lots[1] = { ...report.lots[1], entryId: report.lots[0].entryId };
  report.lots[2] = { ...report.lots[2], direction: 'short', acquired: '2026-03-02', disposed: '2024-01-03' };
  for (const lot of report.lots) lot.assumptions = ['Repeated note'];
  const data = germanPdfEvidence(report);
  expect(data.fills).toHaveLength(5); expect(data.notes).toEqual([{ ref: 'N1', value: 'Repeated note' }]);
  expect(data.lots[0].entry).toBe(data.lots[1].entry);
  const entry = data.fills.find(row => row.ref === data.lots[2].entry)!.value;
  const exit = data.fills.find(row => row.ref === data.lots[2].exit)!.value;
  expect(entry).toMatchObject({ side: 'sell', date: '2024-01-03' });
  expect(exit).toMatchObject({ side: 'buy', date: '2026-03-02' });
  expect(data.rates.find(row => row.ref === entry.rate)!.value.rate).toEqual(report.lots[2].exitFx);
  expect(data.rates.find(row => row.ref === exit.rate)!.value.rate).toEqual(report.lots[2].entryFx);
});

it('does not merge conflicting evidence for the same fill ID or lose missing rates', () => {
  const report = sampleTaxReport('germany', 3);
  report.lots[1] = { ...report.lots[1], entryId: report.lots[0].entryId, entryFx: { ...report.lots[0].entryFx!, rate: .7 } };
  report.lots[2].entryFx = undefined;
  const data = germanPdfEvidence(report);
  expect(data.lots[0].entry).not.toBe(data.lots[1].entry);
  expect(data.rates.some(row => row.value.rate === null)).toBe(true);
  expect(data.fills).toHaveLength(6);
});
