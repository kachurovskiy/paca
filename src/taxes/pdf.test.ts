import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { taxReportPdf } from './pdf';
import { largeGermanTaxReport, sampleTaxReport } from './report-test-fixtures';
import { germanEstimate, usEstimate } from './calculation';
import { interestRows } from './interest';
import { cashTaxRows, cashIncome, cashFeeTotals } from './cash-income';
import { cashActivity, tradingFill } from './cash-test-fixtures';
import { allocateTradeFees } from './fees';
import { resolveInstrument } from './classification';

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
  it('exports applied name changes and unresolved basis evidence without layout overflow', async () => {
    const report = sampleTaxReport('germany');
    report.nameChanges = { complete: true, checkedAt: Date.parse('2026-09-17T14:30:00Z'), error: '', rows: [
      { date: '2026-02-03', from: 'NINE', to: 'NINEQ', qty: 903, status: 'Applied', reason: '', activities: [] },
      { date: '2026-02-04', from: 'OLD', to: 'NEW', qty: 10, status: 'Needs review', reason: 'The name-change quantity does not match the open FIFO position; reconcile acquisition history.', activities: [] },
    ] };
    report.blockers = ['1 name changes need review before cost basis can be confirmed.']; report.estimate = null;
    const result = await readPdf(await taxReportPdf(report));
    expect(result.text).toContain('Name-change import: complete'); expect(result.text).toContain('NINEQ');
    expect(result.text).toContain('903'); expect(result.text).toContain('Applied'); expect(result.text).toContain('Needs review');
    expect(result.text).toContain('reconcile acquisition history');
  });
  it('shows dividends and tax already withheld on the German cover, with cash summaries', async () => {
    const report = sampleTaxReport('germany');
    const activities = [cashActivity('div-paid', 'DIV', 10.64, { symbol: 'AAPL' }), cashActivity('div-tax', 'DIVNRA', -1.59, { description: 'DIV tax withholding on $10.64 at 15% for tax country DEU' }),
      cashActivity('wire-cost', 'FEE', -40, { description: 'Funding Wallet outgoing alpaca conversion fee' })];
    const rows = cashTaxRows(activities, 2026, 'germany', report.instruments, { '2026-03-31': { rate: .8, date: '2026-03-31', source: 'ECB' } });
    const income = cashIncome(rows, 'germany'), fees = allocateTradeFees(activities, []).rows;
    report.cashActivities = { complete: true, checkedAt: report.historyCheckedAt, error: '', rows, fees, realizedTradingFees: 0, totals: { ...income, feesPaid: cashFeeTotals(rows, fees) } };
    report.estimate = germanEstimate(110, report.inputs, income.taxableDividends, income.foreignCredit);
    const result = await readPdf(await taxReportPdf(report));
    expect(result.pages[0]).toContain('Anrechenbare ausländische Steuer'); expect(result.pages[0]).toContain('Zeile 43');
    expect(result.pages[0]).toContain('1,27 Euro'); expect(result.pages[0]).toContain('118,51 Euro');
    expect(result.text).not.toContain('div-tax'); expect(result.text).not.toContain('div-paid');
    expect(result.text).toContain('Annual dividends by instrument'); expect(result.text).toContain('Monthly withholding summary');
    expect(result.text).not.toContain('wire-cost'); expect(result.text).toContain('EUR 32.00'); expect(result.text).toContain('Monthly fees by category');
  });
  it.each(['us', 'germany'] as const)('includes %s cash interest totals, monthly payments and withholding review', async approach => {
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
    expect(result.text).toContain('Monthly interest summary'); expect(result.text).not.toContain('sweep-payment-evidence');
    expect(result.text).not.toContain('nra-review-evidence'); expect(result.text).toContain('Review withholding');
    expect(result.text).toContain('SWEEPFDIC'); expect(result.text).not.toContain('Sweep quantity: 100');
    expect(result.text).not.toContain('Net cash USD 0.00'); expect(result.text).toContain('2026-03');
    if (approach === 'germany') {
      expect(result.pages[0]).toContain('190,00 Euro'); expect(result.pages[0]).toContain('50,11 Euro');
      expect(result.pages[0]).toContain('Guthabenzinsen'); expect(result.text).toContain('transaction-date rate');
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
  it.each(['us', 'germany'] as const)('preserves %s totals, inputs, sources and simulation status without transaction identifiers', async approach => {
    const result = await readPdf(await taxReportPdf(sampleTaxReport(approach)));
    expect(result.text).toContain('PAPER ACCOUNT: simulated trades');
    expect(result.text).toContain('synthetic-report-account');
    expect(result.text).toContain('2026-09-17T14:30:00.000Z');
    expect(result.text).toContain('Calculation inputs'); expect(result.text).not.toContain('entry-0001'); expect(result.text).not.toContain('exit-0001');
    expect(result.text).toContain('Method and limitations');
    if (approach === 'us') {
      expect(result.text).toContain('USD 30.00'); expect(result.text).toContain('Short-term scenario rate');
      expect(result.text).toContain('https://www.irs.gov/taxtopics/tc409');
    } else {
      expect(result.text).toContain('EUR 29.01'); expect(result.text).toContain('individual exchange rates'); expect(result.text).toContain('transaction-date rate');
      expect(result.text).toContain('EStG §20'); expect(result.text).toContain('€1,000');
    }
  });
  it('summarizes every lot beyond the UI limit in a short report', async () => {
    const result = await readPdf(await taxReportPdf(sampleTaxReport('us', 125)));
    expect(result.pages.length).toBeLessThanOrEqual(12);
    expect(result.text).toContain('125 matched lots: 125 included');
    expect(result.text).not.toContain('entry-0125'); expect(result.text).not.toContain('exit-0125');
    expect(result.text).toContain('62,500.00'); expect(result.text).toContain('87,500.00'); expect(result.text).toContain('25,000.00');
    expect(result.text).toContain('USD 3,750.00');
    expect(result.text).toContain('Trading totals by instrument'); expect(result.text).not.toContain('Matching and conversion details');
  });
  it.each([false, true])('fits 1,362 German lots, 1,914 source fills and 497 instruments below 40 pages (with fees: %s)', async withFees => {
    const report = largeGermanTaxReport();
    if (withFees) {
      const fills = new Map<string, ReturnType<typeof tradingFill>>();
      for (const lot of report.lots) for (const side of ['buy', 'sell'] as const) {
        const id = side === 'buy' ? lot.entryId : lot.exitId, previous = fills.get(id);
        if (previous) previous.qty += lot.qty;
        else fills.set(id, tradingFill(id, side, lot.qty, (side === 'buy' ? lot.costUsd : lot.proceedsUsd) / lot.qty,
          side === 'buy' ? lot.acquired : lot.disposed, lot.symbol));
      }
      const dates = [...new Set(report.lots.map(lot => lot.disposed))];
      const activities = [cashActivity('historical-buy-fee', 'FEE', -2, { date: '2024-01-03', subtype: 'CAT', description: 'CAT fee for historical purchases' }),
        ...dates.flatMap(date => ['REG', 'TAF', 'CAT'].map(subtype => cashActivity(`${subtype}-${date}`, 'FEE', -1,
          { date, subtype, description: `${subtype} fee for proceed on ${date} by synthetic-account` }))),
        ...dates.slice(0, 12).flatMap(date => [cashActivity(`dividend-${date}`, 'DIV', 10, { date, symbol: 'EXM000', description: 'Dividend from EXM000' }),
          cashActivity(`tax-${date}`, 'DIVNRA', -1.5, { date, description: 'DIV tax withholding on $10 at 15% for tax country DEU; w8w9: w8' })])];
      const fees = allocateTradeFees(activities, [...fills.values()]);
      report.lots = report.lots.map(lot => {
        const buyFeeUsd = fees.byFill[lot.entryId] * lot.qty / fills.get(lot.entryId)!.qty, sellFeeUsd = fees.byFill[lot.exitId];
        const cost = (lot.costUsd + buyFeeUsd) * lot.entryFx!.rate, proceeds = (lot.proceedsUsd - sellFeeUsd) * lot.exitFx!.rate;
        return { ...lot, buyFeeUsd, sellFeeUsd, cost, proceeds, gain: proceeds - cost, taxableGain: proceeds - cost };
      });
      const rows = cashTaxRows(activities, 2026, 'germany', report.instruments,
        Object.fromEntries(dates.map(date => [date, { date, rate: .8, source: 'ECB' as const }]))), income = cashIncome(rows, 'germany');
      report.cashActivities = { ...report.cashActivities, rows, fees: fees.rows,
        totals: { ...income, feesPaid: cashFeeTotals(rows, fees.rows) },
        realizedTradingFees: report.lots.reduce((sum, lot) => sum + lot.buyFeeUsd! * .9 + lot.sellFeeUsd! * .8, 0) };
      const stock = report.lots.filter(lot => lot.instrument === 'stock').reduce((sum, lot) => sum + lot.gain!, 0);
      const other = report.lots.filter(lot => lot.instrument !== 'stock').reduce((sum, lot) => sum + lot.gain!, 0);
      report.grossGains = { shortTerm: 0, longTerm: stock + other };
      report.estimate = germanEstimate(stock, report.inputs, other + income.taxableDividends, income.foreignCredit);
    }
    const result = await readPdf(await taxReportPdf(report));
    expect(result.pages.length).toBeLessThanOrEqual(40);
    expect(result.pages[0]).toContain('Steuerübersicht 2026');
    expect(result.text).toContain('Trading totals by instrument (continued)'); expect(result.text).not.toContain('Matching fills');
    for (const symbol of new Set(report.lots.map(lot => lot.symbol))) expect(result.text).toContain(symbol);
    for (const lot of report.lots) { expect(result.text).not.toContain(lot.entryId); expect(result.text).not.toContain(lot.exitId); }
    for (const fee of report.cashActivities.fees) expect(result.text).not.toContain(fee.id);
    for (const activity of report.cashActivities.rows) expect(result.text).not.toContain(activity.id);
    expect(result.text).toContain('1362 included');
    expect(result.text.match(/No fund partial exemption assumed\./g)).toHaveLength(1);
    expect(result.text).not.toContain('2024-01-03T15:00:00.123456789Z');
    console.info(`German PDF scale regression: ${result.pages.length} pages for 1,362 lots / 1,914 fills / 497 instruments; fees included: ${withFees}.`);
  }, 30000);
  it('puts form amounts before estimate inputs on page one with year-specific entry guidance', async () => {
    const report = sampleTaxReport('germany', 100);
    report.inputs = { ...report.inputs, allowanceUsed: '250', stockLoss: '500', otherLoss: '100', germanyOtherAdjustment: '50' };
    report.estimate = germanEstimate(11000, report.inputs);
    const result = await readPdf(await taxReportPdf(report)), cover = result.pages[0];
    expect(cover).toContain('Steuerübersicht 2026'); expect(cover).toContain('Schätzung auf Grundlage');
    expect(cover).toContain('PAPER-KONTO: simulierte Trades');
    expect(cover).toContain('Ausländische Kapitalerträge'); expect(cover).toContain('11.000,00 Euro');
    expect(cover).toContain('Zeile 16'); expect(cover).toContain('Zeile 17'); expect(cover).toContain('Zeile 19');
    expect(cover).toContain('Anderweitig genutzter Sparer-Pauschbetrag'); expect(cover).toContain('250,00 Euro');
    expect(cover).toContain('Zwischenstand'); expect(cover).not.toContain('750,00 Euro');
    expect(cover).toContain('Kapitalertragsteuer'); expect(cover).toContain('2.425,00 Euro');
    expect(cover).toContain('Solidaritätszuschlag'); expect(cover).toContain('133,38 Euro');
    expect(cover).toContain('Kirchensteuer'); expect(cover).toContain('0,00 Euro');
    expect(cover).toContain('kein Eintrag als Steuerabzug');
    expect(cover).toContain('Geschätzte Steuerbelastung insgesamt: 2.558,38 Euro');
    expect(cover).toContain('Keine amtliche Steuerbescheinigung'); expect(cover).toContain('kein Nachweis einbehaltener oder gezahlter Steuern');
    expect(cover).not.toContain('Zeile 7'); expect(cover).not.toContain('Calculation summary');
    expect(result.text).toContain('EUR 2,558.38'); expect(result.text).not.toContain('entry-0100');
  });
  it('shows negative current-year income separately from positive loss fields and zero estimated tax', async () => {
    const report = sampleTaxReport('germany', 2); report.account.environment = 'live';
    report.lots[0].gain = -500; report.lots[1].gain = -100; report.lots[1].instrument = 'other';
    report.inputs.allowanceUsed = '0'; report.estimate = germanEstimate(-500, report.inputs, -100);
    report.grossGains = { shortTerm: -600, longTerm: 0 };
    const result = await readPdf(await taxReportPdf(report)), cover = result.pages[0];
    expect(cover).toContain('Ausländische Kapitalerträge'); expect(cover).toContain('-600,00 Euro');
    expect(cover).toContain('500,00 Euro'); expect(cover).toContain('100,00 Euro');
    expect(cover).toContain('Geschätzte Steuerbelastung insgesamt: 0,00 Euro'); expect(cover).not.toContain('PAPER-KONTO');
    expect(result.text).toContain('Remaining stock loss EUR 500.00'); expect(result.text).toContain('Remaining general loss EUR 100.00');
  });
  it('fits all supported fund categories and automatically includes fund shorts in KAP on the first page', async () => {
    const report = sampleTaxReport('germany', 4);
    const types = ['equity-fund', 'mixed-fund', 'fund', 'fund'] as const;
    report.lots.forEach((lot, i) => { lot.instrument = types[i]; if (i === 3) lot.direction = 'short'; });
    report.cashActivities.rows = cashTaxRows(types.slice(0, 3).map((_, i) => cashActivity(`fund-${i}`, 'DIV', 100, { symbol: `F${i}` })),
      2026, 'germany', { F0: 'equity-fund', F1: 'mixed-fund', F2: 'fund' }, { '2026-03-31': { date: '2026-03-31', source: 'ECB', rate: .8 } });
    const cover = (await readPdf(await taxReportPdf(report))).pages[0];
    for (const field of [4, 5, 8, 14, 17, 26]) expect(cover).toContain(`Zeile ${field}`);
    expect(cover).toContain('Vorabpauschalen (nicht ermittelt)'); expect(cover).toContain('Nicht ermittelt');
    expect(cover).toContain('110,00 Euro'); expect(cover).not.toContain('Zuordnung prüfen');
    expect(cover).toContain('Keine amtliche Steuerbescheinigung'); expect(cover).toContain('kein Eintrag als Steuerabzug');
  });
  it('retains every cent and product in the PDF while assigning all included amounts to form fields', async () => {
    const report = sampleTaxReport('germany', 4);
    report.lots = report.lots.map((lot, i) => ({ ...lot, symbol: ['IBIT', 'GLD', 'SPY', 'QQQ'][i],
      instrument: i < 2 ? 'other' : 'fund', direction: 'short', gain: [-.17, 90, 300, -100][i] }));
    report.classifications = Object.fromEntries(['IBIT', 'GLD', 'SPY', 'QQQ'].map(symbol => [symbol, resolveInstrument(undefined, undefined, { symbol, year: 2026 })]));
    const before = JSON.stringify(report);
    const result = await readPdf(await taxReportPdf(report));
    expect(result.pages[0]).toContain('289,83 Euro'); expect(result.pages[0]).toContain('100,17 Euro');
    expect(result.pages[0]).toContain('Zeile 16'); expect(result.pages[0]).toContain('Zeile 18');
    expect(result.text).not.toMatch(/Zuordnung prüfen|separat zuordnen|Formularzuordnung offen|\(tax review\)|\(reference\)/);
    expect(result.text).toContain('Automatische Berechnungsannahmen');
    for (const symbol of ['IBIT', 'GLD', 'SPY', 'QQQ']) expect(result.text).toContain(symbol);
    expect(result.text).toContain('-0.17');
    expect(JSON.stringify(report)).toBe(before);
    expect(result.text).not.toContain(report.assumptions[4]);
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
    expect(result.pages[0].match(/Nicht verfügbar/g)).toHaveLength(10);
    expect(result.pages[0]).not.toContain('0,00 Euro');
    expect(result.text).toContain('INCOMPLETE ESTIMATE'); expect(result.text).toContain('Tax estimate unavailable');
    expect(result.text).not.toContain('Calculation summary'); expect(result.text).toContain('Missing EUR rate.');
    expect(result.text).toContain('Missing EUR rates'); expect(result.text).toContain('2024-01-03, 2026-03-02');
    expect(result.text).not.toContain('option-identifier'); expect(result.text).not.toContain('unmatched-identifier');
    expect(result.text.replace(/\s+/g, '')).toContain('AAPL260320C00200000'); expect(result.text).toContain('MSFT'); expect(result.text).toContain('Remaining quantity');
  });
  it('marks manual treatment without repeating the broker classification audit trail', async () => {
    const report = sampleTaxReport();
    report.classifications = { AAPL: { treatment: 'stock', name: 'Example Company', source: 'manual', reason: 'Manual override.', checkedAt: 1 } };
    const result = await readPdf(await taxReportPdf(report));
    expect(result.text).toContain('AAPL / Shares / ADRs (manual)');
    expect(result.text).not.toContain('Classification evidence'); expect(result.text).not.toContain('Manual override.');
  });
  it.each(['us', 'germany'] as const)('wraps long %s identifiers and messages without losing characters or overflowing pages', async approach => {
    const report = sampleTaxReport(approach); report.account.id = 'very-long-account-'.repeat(60);
    report.historyError = 'A message with (parentheses), <tags>, backslashes \\ and a character: 漢. '.repeat(60);
    const result = await readPdf(await taxReportPdf(report));
    expect(result.text).toContain('[U+6F22]'); expect(result.text).toContain('(parentheses), <tags>, backslashes \\');
    expect(result.text).not.toContain('entry-0001');
    if (approach === 'germany') expect(result.pages[0]).toContain('kein Eintrag als Steuerabzug');
    else expect(result.pages[0]).not.toContain('Steuerübersicht');
  });
  it('cancels before rendering and during a large report', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(taxReportPdf(sampleTaxReport(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const active = new AbortController(), task = taxReportPdf(largeGermanTaxReport(), active.signal);
    setTimeout(() => active.abort(), 0);
    await expect(task).rejects.toMatchObject({ name: 'AbortError' });
  });
});
