import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { taxReportPdf } from './pdf';
import { largeGermanTaxReport, sampleTaxReport } from './report-test-fixtures';
import { germanEstimate, usEstimate } from './calculation';
import { interestRows } from './interest';

async function readPdf(bytes: Uint8Array) {
  const task = getDocument({ data: bytes, useSystemFonts: true }), document = await task.promise;
  try {
    const pages: string[] = [];
    for (let i = 1; i <= document.numPages; i++) {
      const page = await document.getPage(i), content = await page.getTextContent(), viewport = page.getViewport({ scale: 1 });
      const text: string[] = [];
      for (const item of content.items) if ('str' in item && item.str.trim()) {
        text.push(item.str);
        expect(item.transform[4]).toBeGreaterThanOrEqual(39);
        expect(item.transform[4] + item.width, item.str).toBeLessThanOrEqual(viewport.width - 39);
        expect(item.transform[5]).toBeGreaterThanOrEqual(15);
        expect(item.transform[5]).toBeLessThanOrEqual(viewport.height - 20);
      }
      const joined = text.join(' '); expect(joined).toContain(`Page ${i} of ${document.numPages}`);
      pages.push(joined);
    }
    return { pages, text: pages.join('\n') };
  } finally { await task.destroy(); }
}

describe('downloadable tax PDFs read by an independent PDF engine', () => {
  it.each(['us', 'germany'] as const)('includes %s cash interest totals, sweep evidence and withholding review', async approach => {
    const report = sampleTaxReport(approach);
    const rows = interestRows([
      { id: 'sweep-payment-evidence', type: 'INT', date: '2026-03-31', amountUsd: 100, netAmountUsd: 0, quantity: 100,
        amountSource: 'sweep_qty', symbol: 'SWEEPFDIC', status: 'executed', description: 'March cash sweep' },
      { id: 'nra-review-evidence', type: 'INTNRA', date: '2026-03-31', amountUsd: -10, netAmountUsd: -10, quantity: null,
        amountSource: 'net_amount', symbol: '', status: 'executed', description: 'Interest withholding' },
    ], 2026, approach, { '2026-03-31': { rate: .8, source: 'ECB', date: '2026-03-31' } });
    report.cashInterest = { complete: true, checkedAt: report.historyCheckedAt, error: '', total: approach === 'germany' ? 80 : 100, totalUsd: 100, rows };
    report.estimate = approach === 'germany' ? germanEstimate(110, report.inputs, 80) : usEstimate(0, 200, report.inputs, 100);
    const result = await readPdf(await taxReportPdf(report));
    expect(result.text).toContain('Interest payment evidence'); expect(result.text).toContain('sweep-payment-evidence');
    expect(result.text).toContain('nra-review-evidence'); expect(result.text).toContain('Review withholding');
    expect(result.text).toContain('SWEEPFDIC'); expect(result.text).toContain('sweep_qty'); expect(result.text).toContain('Sweep quantity: 100');
    expect(result.text).toContain('Net cash USD 0.00');
    if (approach === 'germany') {
      expect(result.pages[0]).toContain('190,00 Euro'); expect(result.pages[0]).toContain('50,11 Euro');
      expect(result.pages[0]).toContain('Guthabenzinsen'); expect(result.text).toContain('0.8 EUR/USD; ECB;');
    } else { expect(result.text).toContain('USD 54.00'); expect(result.text).toContain('Tax on interest income'); }
  });
  it('states that failed interest coverage is unknown instead of reporting zero', async () => {
    const report = sampleTaxReport('germany'); report.status = 'Incomplete estimate'; report.estimate = null; report.grossGains = null;
    report.cashInterest = { complete: false, error: 'Import failed. Interest coverage is unknown.', total: null, totalUsd: null, rows: [] };
    report.blockers = ['Import cash interest to establish income coverage.'];
    const result = await readPdf(await taxReportPdf(report));
    expect(result.pages[0]).toContain('Nicht verfügbar'); expect(result.text).toContain('Interest coverage is unknown.');
    expect(result.text).toContain('Interest import: incomplete'); expect(result.text).not.toContain('No interest activities returned');
  });
  it.each(['us', 'germany'] as const)('preserves %s totals, inputs, matching evidence, sources and simulation status', async approach => {
    const result = await readPdf(await taxReportPdf(sampleTaxReport(approach)));
    expect(result.text).toContain('PAPER ACCOUNT: simulated trades');
    expect(result.text).toContain('synthetic-report-account');
    expect(result.text).toContain('2026-09-17T14:30:00.000Z');
    expect(result.text).toContain('Calculation inputs'); expect(result.text).toContain('entry-0001'); expect(result.text).toContain('exit-0001');
    expect(result.text).toContain('Method and limitations');
    if (approach === 'us') {
      expect(result.text).toContain('USD 30.00'); expect(result.text).toContain('Short-term scenario rate');
      expect(result.text).toContain('https://www.irs.gov/taxtopics/tc409');
    } else {
      expect(result.text).toContain('EUR 29.01'); expect(result.text).toContain('0.9 EUR/USD; manual;');
      expect(result.text).toContain('fixing 2024-01-03'); expect(result.text).toContain('0.8 EUR/USD; ECB;');
      expect(result.text).toContain('EStG §20'); expect(result.text).toContain('€1,000');
    }
  });
  it('paginates the entire ledger and evidence beyond the UI limit, with repeated table headers', async () => {
    const result = await readPdf(await taxReportPdf(sampleTaxReport('us', 125)));
    expect(result.pages.length).toBeGreaterThan(10);
    expect(result.text).toContain('125 matched lots: 125 included');
    expect(result.text).toContain('entry-0125'); expect(result.text).toContain('exit-0125');
    expect(result.text).toContain('USD 3,750.00');
    expect(result.pages.filter(page => page.includes('Matched sale lots (continued)')).length).toBeGreaterThan(0);
    expect(result.pages.filter(page => page.includes('Matching and conversion details (continued)')).length).toBeGreaterThan(0);
  });
  it('fits 1,362 German lots, 1,914 source fills and 497 instruments below 200 pages without dropping evidence', async () => {
    const report = largeGermanTaxReport(), result = await readPdf(await taxReportPdf(report));
    expect(result.pages.length).toBeLessThanOrEqual(200);
    expect(result.pages[0]).toContain('Steuerübersicht 2026');
    expect(result.text).toContain('Matching fills (continued)'); expect(result.text).toContain('Exchange rates');
    for (const [i, lot] of report.lots.entries()) {
      expect(result.text).toContain(`${i + 1}. ${lot.symbol}`);
      expect(result.text).toContain(lot.entryId); expect(result.text).toContain(lot.exitId);
    }
    for (const item of Object.values(report.classifications!)) expect(result.text).toContain(item.name);
    expect(result.text.match(/No fund partial exemption assumed\./g)).toHaveLength(1);
    expect(result.text).toContain('2024-01-03T15:00:00.123456789Z');
    console.info(`German PDF scale regression: ${result.pages.length} pages for 1,362 lots / 1,914 fills / 497 instruments.`);
  }, 30000);
  it('places the German certificate-style table on page one with localized amounts before and after the allowance', async () => {
    const report = sampleTaxReport('germany', 100);
    report.inputs = { ...report.inputs, allowanceUsed: '250', stockLoss: '500', otherLoss: '100', germanyOtherAdjustment: '50' };
    report.estimate = germanEstimate(11000, report.inputs);
    const result = await readPdf(await taxReportPdf(report)), cover = result.pages[0];
    expect(cover).toContain('Steuerübersicht 2026'); expect(cover).toContain('BEST EFFORT');
    expect(cover).toContain('PAPER-KONTO: simulierte Trades');
    expect(cover).toContain('Höhe der Kapitalerträge'); expect(cover).toContain('10.450,00 Euro');
    expect(cover).toContain('Höhe des in Anspruch genommenen Sparer-Pauschbetrages'); expect(cover).toContain('750,00 Euro');
    expect(cover).toContain('Kapitalertragsteuer'); expect(cover).toContain('2.425,00 Euro');
    expect(cover).toContain('Solidaritätszuschlag'); expect(cover).toContain('133,38 Euro');
    expect(cover).toContain('Kirchensteuer zur Kapitalertragsteuer'); expect(cover).toContain('0,00 Euro');
    expect(cover).toContain('Geschätzte Steuerbelastung insgesamt: 2.558,38 Euro');
    expect(cover).toContain('Keine amtliche Steuerbescheinigung'); expect(cover).toContain('kein Nachweis einbehaltener oder gezahlter Steuern');
    expect(cover).not.toContain('Zeile 7'); expect(cover).not.toContain('Calculation summary');
    expect(result.text).toContain('EUR 2,558.38'); expect(result.text).toContain('entry-0100');
  });
  it('keeps negative German income in the loss details and shows a zero-tax live cover without a negative allowance', async () => {
    const report = sampleTaxReport('germany'); report.account.environment = 'live';
    report.inputs.allowanceUsed = '0'; report.estimate = germanEstimate(-500, report.inputs, -100);
    report.grossGains = { shortTerm: -600, longTerm: 0 };
    const result = await readPdf(await taxReportPdf(report)), cover = result.pages[0];
    expect(cover).toContain('Höhe der Kapitalerträge'); expect(cover).toContain('Höhe des in Anspruch genommenen Sparer-Pauschbetrages');
    expect(cover.match(/0,00 Euro/g)).toHaveLength(6); expect(cover).not.toContain('PAPER-KONTO');
    expect(result.text).toContain('Remaining stock loss EUR 500.00'); expect(result.text).toContain('Remaining general loss EUR 100.00');
  });
  it('labels incomplete reports without a fabricated zero estimate and retains exclusions', async () => {
    const report = sampleTaxReport('germany');
    report.estimate = null; report.grossGains = null; report.status = 'Incomplete estimate'; report.completeHistory = false;
    report.blockers = ['Finish importing history.', 'Missing EUR rate.'];
    report.missingExchangeRateDates = ['2024-01-03', '2026-03-02'];
    report.lots[0] = { ...report.lots[0], status: 'Missing EUR rate', cost: null, proceeds: null, gain: null, taxableGain: null, exitFx: undefined };
    report.includedLots = 0;
    const fill = { id: 'unmatched-identifier', orderId: 'order', type: 'fill', symbol: 'MSFT', side: 'sell' as const, qty: 7, price: 99, transactionTime: '2026-03-02T15:00:00Z' };
    report.salesWithoutPriorBuy = [{ fill, qty: 3 }]; report.unsupportedFills = [{ ...fill, id: 'option-identifier', symbol: 'AAPL260320C00200000' }];
    const result = await readPdf(await taxReportPdf(report));
    expect(result.pages[0]).toContain('Unvollständige Berechnung');
    expect(result.pages[0].match(/Nicht verfügbar/g)).toHaveLength(6);
    expect(result.pages[0]).not.toContain('0,00 Euro');
    expect(result.text).toContain('INCOMPLETE ESTIMATE'); expect(result.text).toContain('Tax estimate unavailable');
    expect(result.text).not.toContain('Calculation summary'); expect(result.text).toContain('Missing EUR rate.');
    expect(result.text).toContain('Missing EUR rates'); expect(result.text).toContain('2024-01-03, 2026-03-02');
    expect(result.text).toContain('option-identifier'); expect(result.text).toContain('unmatched-identifier'); expect(result.text).toContain('3 / 99');
  });
  it('paginates classification evidence with broker names, reasons, timestamps and manual overrides', async () => {
    const report = sampleTaxReport();
    report.classifications = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`EXM${i}`, {
      treatment: i % 2 ? 'exclude' as const : 'stock' as const, name: `Example ${i} Corporation Common Stock`,
      reason: i % 2 ? 'Manual override.' : 'Broker name explicitly identifies common or ordinary shares.',
      source: i % 2 ? 'manual' as const : 'Alpaca asset catalog' as const, checkedAt: Date.parse('2026-09-17T14:30:00Z'),
    }]));
    const result = await readPdf(await taxReportPdf(report));
    expect(result.text).toContain('Instrument classifications (continued)');
    expect(result.text).toContain('EXM64'); expect(result.text).toContain('Example 64 Corporation Common Stock');
    expect(result.text).toContain('Manual override.'); expect(result.text).toContain('Alpaca asset catalog');
    expect(result.text).toContain('2026-09-17T14:30:00.000Z');
  });
  it.each(['us', 'germany'] as const)('wraps long %s identifiers and messages without losing characters or overflowing pages', async approach => {
    const report = sampleTaxReport(approach); report.account.id = 'very-long-account-'.repeat(60);
    report.historyError = 'A message with (parentheses), <tags>, backslashes \\ and a character: 漢. '.repeat(60);
    const result = await readPdf(await taxReportPdf(report));
    expect(result.text).toContain('[U+6F22]'); expect(result.text).toContain('(parentheses), <tags>, backslashes \\');
    expect(result.text).toContain('entry-0001');
    if (approach === 'germany') expect(result.pages[0]).toContain('Kirchensteuer zur Kapitalertragsteuer');
    else expect(result.pages[0]).not.toContain('Steuerübersicht');
  });
  it('cancels before rendering and during a large report', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(taxReportPdf(sampleTaxReport(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const active = new AbortController(), task = taxReportPdf(sampleTaxReport('us', 125), active.signal);
    setTimeout(() => active.abort(), 0);
    await expect(task).rejects.toMatchObject({ name: 'AbortError' });
  });
});
