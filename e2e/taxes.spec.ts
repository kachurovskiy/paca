import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { BrokerFixture, PASSWORD, unlock } from './support/broker';
import { VaultCipher } from '../src/core/vault';
import { defaultInputs } from '../src/taxes/calculation';
import { taxSettingsKey } from '../src/taxes/preferences';

const fill = (id: string, side: 'buy' | 'sell', qty: number, price: number, date: string, symbol = 'AAPL') => ({
  activity_type: 'FILL', type: 'fill', id, order_id: id, side, qty: String(qty), price: String(price), symbol, transaction_time: date + 'T15:00:00Z',
});
const cashInterest = (id: string, amount: number, date = '2026-01-30') => ({ id, activity_type: 'INT', date, net_amount: String(amount), description: 'Cash interest' });
const cashRecord = (id: string, type: string, amount: number, description = '', date = '2026-03-31') => ({ id, activity_type: type, date, net_amount: String(amount), description });
async function report(page: Page) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON', exact: true }).click();
  const download = await pending;
  return JSON.parse(await readFile((await download.path())!, 'utf8'));
}
async function pdfReport(page: Page, target?: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/^paca-taxes-(us|germany)-\d{4}-paper\.pdf$/);
  if (target) await download.saveAs(target);
  const bytes = await readFile((await download.path())!);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
  try {
    const pdf = await task.promise, text: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const content = await (await pdf.getPage(i)).getTextContent();
      text.push(content.items.map(item => 'str' in item ? item.str : '').join(' '));
    }
    return text.join('\n');
  } finally { await task.destroy(); }
}
const activities = () => [fill('a', 'buy', 10, 100, '2024-01-03'), fill('b', 'sell', 5, 140, '2026-03-02'),
  fill('c', 'buy', 10, 200, '2026-03-03'), fill('d', 'sell', 10, 220, '2026-03-04'),
  fill('e', 'buy', 1, 100, '2026-03-05', 'SPY'), fill('f', 'sell', 1, 150, '2026-03-06', 'SPY'),
  fill('g', 'sell', 1, 100, '2026-03-05', 'MSFT'), fill('h', 'buy', 1, 80, '2026-03-06', 'MSFT'),
  fill('i', 'buy', 1, 2, '2026-03-06', 'AAPL260320C00200000'), fill('j', 'sell', 2, 90, '2026-03-07', 'OPEN')];

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} applies sourced historical classifications and preserves manual overrides`, async ({ page }) => {
  const broker = new BrokerFixture();
  broker.activities = ['NINEQ', 'QQQ', 'SVC', 'IBIT'].flatMap(symbol => [
    fill(`${symbol}-buy`, 'buy', 1, 100, '2026-03-02', symbol), fill(`${symbol}-sell`, 'sell', 1, 110, '2026-03-03', symbol),
  ]);
  broker.assetCatalog = [
    { symbol: 'QQQ', name: 'Invesco QQQ Trust, Series 1', class: 'us_equity' },
    { symbol: 'SVC', name: 'Service Properties Trust Common Shares of Beneficial Interest', class: 'us_equity' },
    { symbol: 'IBIT', name: 'iShares Bitcoin Trust ETF Shares', class: 'us_equity' },
  ];
  await broker.install(page, standalone);
  await page.route('https://api.frankfurter.dev/**', route => route.fulfill({ json: ['2026-03-02', '2026-03-03'].map(date => ({ date, rate: .8, base: 'USD', quote: 'EUR' })) }));
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.tax-classification-counts')).toHaveText('2 shares · 1 funds · 1 other · 0 excluded manually · 0 overrides');
  await page.getByLabel('Instrument filter').selectOption('all');
  await expect(page.locator('.tax-instruments')).toContainText('Nine Energy Service');
  await expect(page.getByRole('link', { name: 'Issuer / SEC reference' })).toHaveCount(4);
  const initial = await report(page);
  expect(initial.classifications.NINEQ).toMatchObject({ treatment: 'stock', source: 'curated reference', reference: { taxYear: 2026 } });
  expect(initial.classifications.IBIT.taxAssumption).toContain('Spot bitcoin');
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('€0.00');
  const pdf = await pdfReport(page);
  expect(pdf).toContain('IBIT'); expect(pdf).toContain('Automatische Berechnungsannahmen');
  expect(pdf).not.toMatch(/Zuordnung prüfen|separat zuordnen|\(tax review\)|\(reference\)/);
  await page.getByLabel('NINEQ tax treatment').selectOption('exclude');
  await page.getByLabel('IBIT tax treatment').selectOption('fund');
  await page.getByRole('button', { name: 'Refresh classifications', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Refresh classifications', exact: true })).toBeEnabled();
  await page.reload(); await unlock(page); await broker.ready(page);
  const overridden = await report(page);
  expect(overridden.classifications.NINEQ).toMatchObject({ treatment: 'exclude', source: 'manual' });
  expect(overridden.classifications.IBIT).toMatchObject({ treatment: 'fund', source: 'manual' });
  expect(overridden.classifications.IBIT.taxAssumption).toBeUndefined();
  await page.getByLabel('Instrument filter').selectOption('all');
  await page.getByLabel('NINEQ tax treatment').selectOption('');
  await page.getByLabel('IBIT tax treatment').selectOption('');
  expect((await report(page)).classifications.NINEQ.source).toBe('curated reference');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

const nameChange = () => [
  { id: 'rename-in', activity_type: 'NC', date: '2026-02-03', symbol: 'NINEQ', qty: '903', net_amount: '0', description: 'Name Change from NINE to NINEQ' },
  { id: 'rename-out', activity_type: 'NC', date: '2026-02-03', symbol: 'NINE', qty: '-903', net_amount: '0', description: 'Name Change from NINE to NINEQ' },
];
for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} taxes carry NINE purchases through the NINEQ name change`, async ({ page }, info) => {
  const broker = new BrokerFixture();
  broker.activities = [fill('buy-803', 'buy', 803, .62, '2026-01-30', 'NINE'), fill('buy-100', 'buy', 100, .6194, '2026-01-30', 'NINE'),
    fill('sale', 'sell', 903, .5, '2026-02-03', 'NINEQ')];
  broker.nameChangeActivities = nameChange();
  broker.cashActivities = [cashRecord('buy-fee', 'FEE', -.1, 'CAT fee on 2026-01-30', '2026-01-30'),
    cashRecord('sell-fee', 'FEE', -.9, 'TAF fee for proceed of 903 shares on 2026-02-03', '2026-02-03')];
  broker.assetCatalog = [{ symbol: 'NINEQ', name: 'Example Common Stock', class: 'us_equity' }];
  await broker.install(page, standalone);
  await page.route('https://api.frankfurter.dev/**', route => route.fulfill({ json: [
    { date: '2026-01-30', rate: .9, base: 'USD', quote: 'EUR' }, { date: '2026-02-03', rate: .8, base: 'USD', quote: 'EUR' },
  ] }));
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  const changes = page.locator('.tax-name-changes');
  await expect(changes.locator('summary')).toHaveText('Name changes · 1 applied');
  await expect(changes).not.toHaveAttribute('open');
  await expect(changes).not.toHaveClass(/tax-review/);
  await page.screenshot({path: info.outputPath('resolved-name-change.png')});
  await changes.locator('summary').click();
  await expect(changes.getByRole('region', {name: 'Name changes', exact: true})).toBeVisible();
  await changes.locator('summary').click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$0.00');
  const us = await report(page);
  expect(us.salesWithoutPriorBuy).toEqual([]); expect(us.lots).toHaveLength(2);
  expect(us.lots.map((lot: { qty: number }) => lot.qty)).toEqual([100, 803]);
  expect(us.lots.every((lot: { entrySymbol: string; exitSymbol: string; acquired: string }) => lot.entrySymbol === 'NINE' && lot.exitSymbol === 'NINEQ' && lot.acquired === '2026-01-30')).toBe(true);
  expect(us.lots.reduce((sum: number, lot: { cost: number }) => sum + lot.cost, 0)).toBeCloseTo(559.9);
  expect(us.grossGains.shortTerm).toBeCloseTo(-109.3);
  expect(us.nameChanges).toMatchObject({ complete: true, rows: [{ from: 'NINE', to: 'NINEQ', qty: 903, status: 'Applied' }] });
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('€0.00');
  const germany = await report(page);
  expect(germany.grossGains.shortTerm).toBeCloseTo(450.6 * .8 - 559.9 * .9);
  expect(germany.lots[0].entryFx).toMatchObject({ date: '2026-01-30', rate: .9 });
  const pdf = await pdfReport(page);
  expect(pdf).toContain('Name-change import: complete'); expect(pdf).toContain('NINEQ'); expect(pdf).toContain('Applied');
  expect(pdf).not.toContain('Unmatched sales / open shorts');
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(changes.locator('summary')).toHaveText('Name changes · 1 applied');
  await expect(changes).not.toHaveAttribute('open');
  expect((await report(page)).salesWithoutPriorBuy).toEqual([]);
  expect(broker.requests.filter(url => url.searchParams.get('activity_types') === 'NC,SC')).toHaveLength(1);
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('name-change failures and incomplete pairs block estimates until a successful refresh', async ({ page }) => {
  const broker = new BrokerFixture(); broker.activities = [fill('a', 'buy', 903, .62, '2026-01-30', 'NINE'), fill('s', 'sell', 903, .5, '2026-02-03', 'NINEQ')];
  broker.nameChangeActivities = nameChange().slice(0, 1);
  await broker.install(page); let fail = true;
  await page.route('**/v2/account/activities?*', route => new URL(route.request().url()).searchParams.get('activity_types') === 'NC,SC' && fail
    ? route.fulfill({ status: 403, json: { message: 'Name changes unavailable' } }) : route.fallback());
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  const changes = page.locator('.tax-name-changes');
  await expect(changes.locator('summary')).toContainText('Import needs attention');
  await expect(changes).toHaveAttribute('open');
  await expect(changes).toHaveClass(/tax-review/);
  expect((await report(page)).estimate).toBeNull();
  await expect(changes.getByRole('alert')).toContainText('coverage is unknown');
  await expect(changes.getByRole('alert')).toBeVisible();
  fail = false; await page.getByRole('button', { name: 'Refresh name changes', exact: true }).click();
  await expect(page.locator('.tax-name-changes summary')).toContainText('0 applied · 1 need review');
  await expect(changes).toHaveAttribute('open');
  await expect(changes).toHaveClass(/tax-review/);
  const incomplete = await report(page);
  expect(incomplete.estimate).toBeNull(); expect(incomplete.nameChanges.rows[0].status).toBe('Needs review');
  expect(incomplete.salesWithoutPriorBuy[0].qty).toBe(903);
  broker.nameChangeActivities = nameChange();
  await page.getByRole('button', { name: 'Refresh name changes', exact: true }).click();
  await expect(changes.locator('summary')).toHaveText('Name changes · 1 applied');
  await expect(changes).not.toHaveAttribute('open');
  await expect(changes).not.toHaveClass(/tax-review/);
  await expect(page.locator('.tax-summary h2')).toHaveText('$0.00');
  expect((await report(page)).salesWithoutPriorBuy).toEqual([]);
});

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} includes dividends, paid tax and trade/transfer fees with a concise German PDF`, async ({ page }, info) => {
  const broker = new BrokerFixture();
  broker.activities = [fill('old-buy', 'buy', 10, 100, '2025-01-03', 'EXM'), fill('sale', 'sell', 5, 110, '2026-03-31', 'EXM')];
  broker.assetCatalog = [{ symbol: 'EXM', name: 'Example Common Stock', class: 'us_equity' }];
  broker.cashActivities = [cashRecord('old-buy-cost', 'FEE', -10, 'Buy commission on 2025-01-03', '2025-01-03'),
    cashRecord('dividend', 'DIV', 10.64, 'Dividend from EXM'), cashRecord('withheld', 'DIVNRA', -1.59, 'DIV tax withholding on $10.64 at 15% for tax country DEU; w8w9: w8'),
    cashRecord('taf', 'FEE', -.2, 'TAF fee for proceed of 5 shares on 2026-03-31'), cashRecord('cat', 'FEE', -.01, 'CAT fee for proceed of 1 trades on 2026-03-31'),
    cashRecord('reg', 'FEE', -.5, 'REG fee for proceed of $550 on 2026-03-31', '2026-04-01'),
    cashRecord('transfer', 'FEE', -40, 'Funding Wallet outgoing alpaca conversion fee', '2026-12-07')];
  await broker.install(page, standalone);
  await page.route('https://api.frankfurter.dev/**', route => route.fulfill({ json: [['2025-01-03', .9], ['2026-03-31', .8], ['2026-04-01', .81], ['2026-12-07', .85]]
    .map(([date, rate]) => ({ date, rate, base: 'USD', quote: 'EUR' })) }));
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$7.60');
  const us = await report(page);
  expect(us.estimate).toMatchObject({ tax: 9.19, withholdingApplied: 1.59, remainingTax: 7.6 });
  expect(us.cashActivities.totals).toMatchObject({ grossDividends: 10.64, withholding: 1.59, feesPaid: { transfer: 40 } });
  expect(us.lots[0].buyFeeUsd).toBe(5); expect(us.lots[0].sellFeeUsd).toBeCloseTo(.71); expect(us.lots[0].gain).toBeCloseTo(44.29);
  expect(us.cashActivities.fees.map((item: { id: string }) => item.id)).toContain('old-buy-cost');
  await page.getByLabel('Verified qualified dividends (USD)', { exact: true }).fill('10.64');
  await expect(page.locator('.tax-summary h2')).toHaveText('$6.65');
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await page.getByLabel('Allowance already used (EUR)').fill('1000');
  await expect(page.locator('.tax-summary h2')).toHaveText('€0.91');
  const de = await report(page);
  expect(de.estimate).toMatchObject({ tax: .91, foreignTaxCredit: 1.27 }); expect(de.estimate.remainingLoss).toBeCloseTo(15.068);
  expect(de.cashActivities.totals.feesPaid.transfer).toBe(34); expect(de.cashActivities.totals.grossDividends).toBeCloseTo(8.512);
  expect(de.lots[0].cost).toBeCloseTo(454.5); expect(de.lots[0].proceeds).toBeCloseTo(439.432);
  const pdf = await pdfReport(page, info.outputPath('dividends-fees-withholding.pdf'));
  expect(pdf.split('\n')[0]).toContain('-6,56 Euro'); expect(pdf.split('\n')[0]).toContain('0,91 Euro');
  expect(pdf.split('\n')[0]).toContain('15,07 Euro'); expect(pdf.split('\n')[0]).toContain('Zeile 19');
  expect(pdf.split('\n')[0]).toContain('Anrechenbare ausländische Steuer'); expect(pdf.split('\n')[0]).toContain('Zeile 43');
  expect(pdf).not.toContain('old-buy-cost'); expect(pdf).toContain('Transfer / conversion fees');
  expect(pdf).toContain('Monthly fees by category'); expect(pdf).toContain('Annual dividends by instrument'); expect(pdf).not.toContain('Dividend: dividend');
  const cashPanel = page.getByRole('region', { name: 'Dividends, fees and withholding', exact: true });
  await cashPanel.getByText('Review 6 cash activities', { exact: true }).click();
  await cashPanel.screenshot({ path: info.outputPath('cash-activities-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await cashPanel.screenshot({ path: info.outputPath('cash-activities-mobile.png') });
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('dividend-only accounts use fund exemptions, treaty caps and allowance without claiming a refund', async ({ page }, info) => {
  const broker = new BrokerFixture(); broker.cashActivities = [cashRecord('dividend', 'DIV', 100, 'Dividend from FUND'), cashRecord('withheld', 'DIVNRA', -30, 'DIV tax withholding on $100 at 30% for tax country DEU')];
  broker.assetCatalog = [{ symbol: 'FUND', name: 'Example ETF', class: 'us_equity' }]; await broker.install(page);
  await page.route('https://api.frankfurter.dev/**', route => route.fulfill({ json: [{ date: '2026-03-31', rate: .8, base: 'USD', quote: 'EUR' }] }));
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$0.00'); expect((await report(page)).estimate).toMatchObject({ tax: 24, excessWithholding: 6 });
  await page.getByRole('button', { name: 'Germany', exact: true }).click(); await page.getByLabel('Allowance already used (EUR)').fill('1000');
  await expect(page.locator('.tax-summary h2')).toHaveText('€8.44');
  expect((await report(page)).estimate).toMatchObject({ foreignTaxCredit: 12, taxBeforeCredit: 21.1 });
  await page.getByLabel('Instrument filter').selectOption('all');
  await page.getByLabel('FUND tax treatment').selectOption('equity-fund');
  await expect(page.locator('.tax-summary h2')).toHaveText('€5.91');
  await page.getByLabel('Allowance already used (EUR)').fill('0');
  await expect(page.locator('.tax-summary h2')).toHaveText('€0.00');
  expect((await report(page)).estimate).toMatchObject({ foreignTaxCredit: 0, unusedForeignTax: 8.4 });
  const fundCover = (await pdfReport(page, info.outputPath('fund-filing-guide.pdf'))).split('\n')[0];
  expect(fundCover).toContain('Anlage KAP-INV'); expect(fundCover).toContain('Zeile 4');
  expect(fundCover).toContain('80,00 Euro'); expect(fundCover).not.toContain('56,00 Euro');
  expect(fundCover).toContain('8,40 Euro'); expect(fundCover).toContain('Zeile 43');
  expect(fundCover).toContain('Nicht ermittelt');
  broker.cashActivities = [cashRecord('exempt', 'DIVTXEX', 30, 'Tax-exempt distribution from FUND')];
  await page.getByRole('button', { name: 'United States', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh dividends and fees', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Dividends, fees and withholding', exact: true })).toContainText('$30.00');
  await expect(page.locator('.tax-summary h2')).toHaveText('$0.00');
  expect((await report(page)).cashActivities.totals).toMatchObject({ grossDividends: 30, taxableDividends: 0 });
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('dividend and fee import failures are incomplete until retried, with complete pagination and replacement', async ({ page }) => {
  const broker = new BrokerFixture(); broker.cashActivities = Array.from({ length: 101 }, (_, i) => cashRecord(`div-${i}`, 'DIV', 1));
  await broker.install(page); let fail = true;
  await page.route('**/v2/account/activities?*', route => new URL(route.request().url()).searchParams.get('activity_types')?.startsWith('DIV,') && fail
    ? route.fulfill({ status: 403, json: { message: 'Cash activities unavailable' } }) : route.fallback());
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  const cashPanel = page.getByRole('region', { name: 'Dividends, fees and withholding', exact: true });
  await expect(cashPanel).toContainText('coverage is unknown'); expect(await report(page)).toMatchObject({ estimate: null, cashActivities: { complete: false, totals: null } });
  fail = false; await page.getByRole('button', { name: 'Refresh dividends and fees', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$24.24'); expect((await report(page)).cashActivities.rows).toHaveLength(101);
  broker.cashActivities[100].net_amount = '2'; await page.getByRole('button', { name: 'Refresh dividends and fees', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$24.48'); expect((await report(page)).cashActivities.rows).toHaveLength(101);
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} counts cash and sweep interest without any closed trades`, async ({ page }, info) => {
  const broker = new BrokerFixture();
  broker.interestActivities = [cashInterest('paid-cash', 100),
    { ...cashInterest('paid-sweep', 0, '2026-02-27'), symbol: 'SWEEPFDIC', qty: '50', status: 'executed', description: 'February sweep' },
    { ...cashInterest('withholding', -15), activity_type: 'INTNRA' }, cashInterest('margin-charge', -12),
    { ...cashInterest('pending', 400), status: 'pending' }, cashInterest('zero', 0), cashInterest('prior-year', 999, '2025-12-31T23:59:59-05:00')];
  await broker.install(page, standalone);
  const fxDates: string[] = [];
  await page.route('https://api.frankfurter.dev/**', route => {
    fxDates.push(route.request().url());
    return route.fulfill({ json: [{ date: '2026-01-30', rate: .8, base: 'USD', quote: 'EUR' }, { date: '2026-02-27', rate: .9, base: 'USD', quote: 'EUR' }] });
  });
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$21.00');
  const us = await report(page);
  expect(us).toMatchObject({ includedLots: 0, cashInterest: { complete: true, total: 150, totalUsd: 150 }, estimate: { tax: 36, interestIncome: 150, capitalTax: 0 } });
  expect(us.cashInterest.rows).toHaveLength(6); expect(us.cashInterest.rows.find((row: { id: string }) => row.id === 'paid-sweep')).toMatchObject({ amountSource: 'sweep_qty', netAmountUsd: 0, quantity: 50 });
  await page.getByLabel('Interest income rate (%)', { exact: true }).fill('30');
  await expect(page.locator('.tax-summary h2')).toHaveText('$30.00');
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('€0.00');
  await page.getByLabel('Allowance already used (EUR)').fill('1000');
  await expect(page.locator('.tax-summary h2')).toHaveText('€32.97');
  await page.getByLabel('Stock-loss carryforward (EUR)').fill('5000');
  await expect(page.locator('.tax-summary h2')).toHaveText('€32.97');
  const germany = await report(page);
  expect(germany).toMatchObject({ cashInterest: { total: 125, totalUsd: 150 }, estimate: { remainingLoss: 5000, otherNet: 125, taxable: 125, tax: 32.97 } });
  expect(germany.cashInterest.rows.find((row: { id: string }) => row.id === 'paid-sweep').fx).toMatchObject({ date: '2026-02-27', rate: .9 });
  expect(fxDates.length).toBeGreaterThan(0);
  const interestPanel = page.getByRole('region', { name: 'Cash interest', exact: true });
  await interestPanel.locator('summary').click();
  await interestPanel.screenshot({ path: info.outputPath('cash-interest-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await interestPanel.screenshot({ path: info.outputPath('cash-interest-mobile.png') });
  await page.setViewportSize({ width: 1280, height: 900 });
  const pdf = await pdfReport(page, info.outputPath('cash-interest.pdf'));
  expect(pdf.split('\n')[0]).toContain('125,00 Euro'); expect(pdf.split('\n')[0]).toContain('32,97 Euro');
  expect(pdf).not.toContain('paid-sweep'); expect(pdf).not.toContain('sweep_qty'); expect(pdf).toContain('Monthly interest summary'); expect(pdf).toContain('Review withholding');
  await page.getByRole('button', { name: 'United States', exact: true }).click();
  await page.getByLabel('Tax year', { exact: true }).selectOption('2025');
  await expect(page.locator('.tax-summary h2')).toHaveText('$239.76');
  expect((await report(page)).cashInterest.rows).toHaveLength(1);
  await page.getByLabel('Tax year', { exact: true }).selectOption('2026');
  await expect(page.locator('.tax-summary h2')).toHaveText('$30.00');
  await expect(page.locator('.tax-saved')).toContainText('encrypted');
  await page.reload(); await unlock(page);
  await expect(page.locator('.tax-summary h2')).toHaveText('$30.00');
  expect(broker.requests.filter(url => url.searchParams.get('activity_types') === 'INT,INTNRA,INTTW')).toHaveLength(1);
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('interest import failures remain explicit, with retry and last complete coverage', async ({ page }) => {
  const broker = new BrokerFixture(); broker.activities = activities().slice(0, 2);
  await broker.install(page);
  let fail = true;
  await page.route('**/v2/account/activities?*', route => new URL(route.request().url()).searchParams.get('activity_types') !== 'INT,INTNRA,INTTW' ? route.fallback() : fail
    ? route.fulfill({ status: 403, json: { message: 'Interest endpoint unavailable' } })
    : route.fulfill({ json: [cashInterest('paid', 100)] }));
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Cash interest', exact: true })).toContainText('Interest coverage is unknown');
  const cashPanel = page.getByRole('region', { name: 'Dividends, fees and withholding', exact: true });
  await expect(cashPanel.getByText('Tax withheld, net of refunds', { exact: true }).locator('..').locator('dd')).toHaveText('—');
  await expect(page.locator('.tax-summary h2')).toHaveText('—');
  expect(await report(page)).toMatchObject({ estimate: null, cashInterest: { complete: false, total: null, totalUsd: null } });
  fail = false; await page.getByRole('button', { name: 'Refresh interest', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$54.00');
  await expect(cashPanel.getByText('Tax withheld, net of refunds', { exact: true }).locator('..').locator('dd')).toHaveText('$0.00');
  fail = true; await page.getByRole('button', { name: 'Refresh interest', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Cash interest', exact: true })).toContainText('Showing the last complete import');
  expect(await report(page)).toMatchObject({ cashInterest: { complete: true, total: 100, error: expect.stringContaining('last complete import') }, estimate: { tax: 54 } });
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('a missing interest payment rate stays incomplete until a verified rate is supplied', async ({ page }) => {
  const broker = new BrokerFixture(); broker.interestActivities = [cashInterest('paid', 100)];
  await broker.install(page);
  await page.route('https://api.frankfurter.dev/**', route => route.fulfill({ json: [] }));
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$24.00');
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Load missing ECB rates', exact: true })).toBeEnabled();
  const incomplete = await report(page);
  expect(incomplete).toMatchObject({ estimate: null, cashInterest: { complete: true, total: null, totalUsd: 100 }, missingExchangeRateDates: ['2026-01-30'] });
  expect(incomplete.blockers.join(' ')).toContain('1 interest payments');
  expect(incomplete.cashInterest.rows[0]).toMatchObject({ amount: null, treatment: 'Missing EUR rate' });
  await page.getByLabel('EUR per USD', { exact: true }).fill('.8');
  await page.getByRole('button', { name: 'Set manual rate', exact: true }).click();
  await page.getByLabel('Allowance already used (EUR)').fill('1000');
  await expect(page.locator('.tax-summary h2')).toHaveText('€21.10');
  expect((await report(page)).cashInterest).toMatchObject({ total: 80, rows: [{ fx: { source: 'manual', rate: .8 } }] });
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('interest pagination and refresh count each payment exactly once', async ({ page }) => {
  const broker = new BrokerFixture(); broker.interestActivities = Array.from({ length: 101 }, (_, i) => cashInterest(`payment-${i}`, 1));
  await broker.install(page); await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$24.24');
  expect((await report(page)).cashInterest.rows).toHaveLength(101);
  expect(broker.requests.filter(url => url.searchParams.get('activity_types') === 'INT,INTNRA,INTTW')).toHaveLength(2);
  broker.interestActivities[100].net_amount = '2';
  await page.getByRole('button', { name: 'Refresh interest', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$24.48');
  expect(await report(page)).toMatchObject({ cashInterest: { total: 102 } });
  expect((await report(page)).cashInterest.rows).toHaveLength(101);
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} Taxes estimates, exports and remembers both approaches`, async ({ page }, info) => {
  const broker = new BrokerFixture(); broker.activities = activities();
  await broker.install(page, standalone);
  let requests = 0;
  await page.route('https://api.frankfurter.dev/**', route => {
    requests++;
    expect(route.request().headers()['apca-api-key-id']).toBeUndefined();
    expect(route.request().headers()['apca-api-secret-key']).toBeUndefined();
    expect(route.request().headers().referer).toBeUndefined();
    return route.fulfill({ json: [['2024-01-03', .9], ['2026-03-02', .8], ['2026-03-03', .85], ['2026-03-04', .8]]
      .map(([date, rate]) => ({ date, rate, base: 'USD', quote: 'EUR' })) });
  });
  await broker.connected(page);
  await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Taxes', exact: true })).toBeVisible();
  await expect(page.locator('.history-sync')).toContainText('10 fills saved');
  await expect(page.locator('.tax-summary h2')).toHaveText('$160.80');
  await page.getByLabel('Instrument filter').selectOption('all');
  await page.getByLabel('AAPL tax treatment').selectOption('stock');
  await page.getByLabel('SPY tax treatment').selectOption('exclude');
  await expect(page.locator('.tax-summary h2')).toHaveText('$148.80');
  await expect(page.locator('.tax-context').filter({ hasText: 'Paper account' })).toContainText('Simulated trades');
  const us = await report(page);
  expect(us).toMatchObject({ approach: 'us', year: 2026, currency: 'USD', completeHistory: true,
    includedLots: 4, excludedLots: 1, estimate: { tax: 148.8 }, grossGains: { shortTerm: 120, longTerm: 800 } });
  expect(us.lots).toHaveLength(5); expect(us.unsupportedFills).toHaveLength(1); expect(us.salesWithoutPriorBuy).toHaveLength(1);
  expect(us.account.environment).toBe('paper'); expect(us.assumptions.join(' ')).toContain('Wash-sale');
  expect(requests).toBe(0);
  await page.getByText('Review unmatched sales / open shorts (1)', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Sales without prior buys', exact: true })).toContainText('OPEN');
  await expect(page.getByRole('region', { name: 'Sales without prior buys', exact: true }).locator('tbody td').last()).toHaveText('j');
  const usPdf = await pdfReport(page, info.outputPath('taxes-us.pdf'));
  expect(usPdf).toContain('USD 148.80'); expect(usPdf).toContain('PAPER ACCOUNT: simulated trades');
  expect(usPdf).toContain('Trading totals by instrument'); expect(usPdf).toContain('(manual)');
  expect(usPdf).toContain('closed short'); expect(usPdf.replace(/\s+/g, '')).toContain('AAPL260320C00200000');
  await page.getByLabel('Short-term rate (%)', { exact: true }).fill('37');
  await expect(page.locator('.tax-summary h2')).toHaveText('$164.40');
  await page.getByLabel('Tax year', { exact: true }).selectOption('2025');
  await expect(page.getByLabel('Short-term rate (%)', { exact: true })).toHaveValue('24');
  await page.getByLabel('Short-term rate (%)', { exact: true }).fill('31');
  await page.getByLabel('Tax year', { exact: true }).selectOption('2026');
  await expect(page.getByLabel('Short-term rate (%)', { exact: true })).toHaveValue('37');
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('€0.00');
  await page.getByLabel('Allowance already used (EUR)').fill('1000');
  await expect(page.locator('.tax-summary h2')).toHaveText('€154.56');
  await page.getByLabel('Church tax', { exact: true }).selectOption('9');
  await expect(page.locator('.tax-summary h2')).toHaveText('€164.05');
  const germany = await report(page);
  expect(germany).toMatchObject({ approach: 'germany', currency: 'EUR', estimate: { tax: 164.05, taxable: 586 }, germanBuckets: { stockGain: 570, otherGain: 16 } });
  expect(germany.lots[0]).toMatchObject({ cost: 450, proceeds: 560, gain: 110, entryFx: { date: '2024-01-03', rate: .9, source: 'ECB' } });
  const germanPdf = await pdfReport(page, info.outputPath('taxes-germany.pdf'));
  expect(germanPdf).toContain('EUR 164.05'); expect(germanPdf).toContain('transaction-date rate');
  expect(germanPdf).toContain('Capital-income tax'); expect(germanPdf).toContain('Church tax');
  const germanCover = germanPdf.split('\n')[0];
  expect(germanCover).toContain('Steuerübersicht 2026'); expect(germanCover).toContain('586,00 Euro');
  expect(germanCover).toContain('Anderweitig genutzter Sparer-Pauschbetrag'); expect(germanCover).toContain('Zeile 14');
  expect(germanCover).toContain('Kirchensteuer'); expect(germanCover).toContain('164,05 Euro');
  expect(germanCover).toContain('kein Eintrag als Steuerabzug'); expect(germanCover).toContain('Zeile 16');
  expect(germanCover).toContain('Keine amtliche Steuerbescheinigung');
  await page.getByLabel('Transaction date', { exact: true }).selectOption('2024-01-03');
  await page.getByLabel('EUR per USD', { exact: true }).fill('.8');
  await page.getByRole('button', { name: 'Set manual rate', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh ECB rates' }).click();
  await expect(page.getByRole('button', { name: 'Refresh ECB rates' })).toBeEnabled();
  expect((await report(page)).lots[0].entryFx).toEqual({ date: '2024-01-03', rate: .8, source: 'manual' });
  await expect(page.locator('.tax-saved')).toHaveText('Settings encrypted on this device');
  await page.screenshot({ path: info.outputPath('taxes-germany.png'), fullPage: true });
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(page.getByRole('button', { name: 'Germany', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Church tax', { exact: true })).toHaveValue('9');
  await expect(page.locator('.tax-summary h2')).not.toHaveText('—');
  expect((await report(page)).lots[0].entryFx.source).toBe('manual');
  expect(requests).toBe(2);
  await page.getByRole('button', { name: 'United States', exact: true }).click();
  await expect(page.getByLabel('Short-term rate (%)', { exact: true })).toHaveValue('37');
  await page.getByLabel('Short-term rate (%)', { exact: true }).fill('');
  await expect(page.locator('.tax-summary h2')).toHaveText('—');
  expect((await report(page)).estimate).toBeNull();
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('Taxes handles FX failure, manual rates, small screens and account isolation', async ({ page }, info) => {
  const broker = new BrokerFixture(); broker.activities = activities().slice(0, 2);
  await broker.install(page);
  await page.route('https://api.frankfurter.dev/**', route => route.fulfill({ status: 503, body: 'Unavailable' }));
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await page.getByLabel('AAPL tax treatment').selectOption('stock');
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('503');
  await expect(page.locator('.tax-summary h2')).toHaveText('—');
  for (const date of ['2024-01-03', '2026-03-02']) {
    await page.getByLabel('Transaction date', { exact: true }).selectOption(date);
    await page.getByLabel('EUR per USD', { exact: true }).fill('.9');
    await page.getByRole('button', { name: 'Set manual rate', exact: true }).click();
  }
  await expect(page.locator('.tax-summary h2')).toHaveText('€0.00');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Taxes', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('taxes-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  broker.accountId = 'another-synthetic-account';
  await broker.connected(page);
  await expect(page.getByRole('button', { name: 'United States', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('AAPL tax treatment')).toHaveValue('');
  await expect(page.locator('.tax-summary h2')).toHaveText('$30.00');
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('an unfinished fill import cannot produce a tax estimate', async ({ page }) => {
  const broker = new BrokerFixture();
  broker.activities = Array.from({ length: 102 }, (_, i) => fill(`fill-${i}`, i % 2 ? 'sell' : 'buy', 1, i % 2 ? 110 : 100,
    '2026-03-02', 'AAPL')).map((value, i) => ({ ...value, transaction_time: new Date(Date.UTC(2026, 2, 2, 15, i)).toISOString() }));
  await broker.install(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/v2/account/activities/FILL?*', async route => {
    if (new URL(route.request().url()).searchParams.has('page_token')) await gate;
    await route.fallback();
  });
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.history-sync')).toContainText('100 fills saved');
  await page.getByLabel('AAPL tax treatment').selectOption('stock');
  await expect(page.locator('.tax-summary h2')).toHaveText('—');
  const partial = await report(page);
  expect(partial.completeHistory).toBe(false); expect(partial.estimate).toBeNull();
  const fees = page.getByText('Trading fees in included realized lots', { exact: true }).locator('..').locator('dd');
  await expect(fees).toHaveText('—');
  release();
  await expect(page.locator('.history-sync')).toContainText('102 fills saved');
  await expect(page.locator('.tax-summary h2')).toHaveText('$122.40');
  await expect(fees).toHaveText('$0.00');
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('PDF summary includes all lots beyond the visible table while JSON retains their IDs, offline', async ({ page }, info) => {
  const broker = new BrokerFixture();
  broker.activities = Array.from({ length: 250 }, (_, i) => ({
    ...fill(`record-${String(i).padStart(4, '0')}`, i % 2 ? 'sell' : 'buy', 1, i % 2 ? 110 : 100, '2026-03-02'),
    transaction_time: new Date(Date.UTC(2026, 2, 2, 15, i)).toISOString(),
  }));
  await broker.install(page, true); await broker.connected(page);
  await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.history-sync')).toContainText('250 fills saved');
  await page.getByLabel('AAPL tax treatment').selectOption('stock');
  await expect(page.locator('.tax-lots tbody tr')).toHaveCount(100);
  await page.context().setOffline(true);
  const text = await pdfReport(page, info.outputPath('taxes-all-lots.pdf'));
  expect(text).toContain('125 matched lots: 125 included'); expect(text).toContain('USD 300.00');
  expect(text).not.toContain('record-0248'); expect(text).not.toContain('record-0249');
  expect(text).toContain('12,500.00'); expect(text).toContain('13,750.00'); expect(text).toContain('1,250.00');
  expect(text.split('\n').length).toBeLessThanOrEqual(12);
  const detailed = await report(page); expect(detailed.lots).toHaveLength(125);
  expect(detailed.lots.at(-1)).toMatchObject({ entryId: 'record-0248', exitId: 'record-0249' });
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('large German histories produce a short single PDF and retain full JSON detail', async ({ page }, info) => {
  test.setTimeout(90000);
  const broker = new BrokerFixture();
  broker.activities = Array.from({ length: 5000 }, (_, i) => ({
    ...fill(`record-${String(i).padStart(5, '0')}`, i % 2 ? 'sell' : 'buy', 1, i % 2 ? 110 : 100, '2026-03-02'),
    transaction_time: new Date(Date.UTC(2026, 2, 2, 12, 0, i)).toISOString(),
  }));
  broker.assetCatalog = [{ symbol: 'AAPL', name: 'Example Common Stock', class: 'us_equity' }];
  await broker.install(page, true);
  await page.route('https://api.frankfurter.dev/**', route => route.fulfill({ json: [{ date: '2026-03-02', rate: .9, base: 'USD', quote: 'EUR' }] }));
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.history-sync')).toContainText('5,000 fills saved', { timeout: 30000 });
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.locator('.tax-summary')).toContainText('2500 included · 0 excluded · 0 pending');
  await page.context().setOffline(true);
  const text = await pdfReport(page, info.outputPath('large-german-summary.pdf'));
  expect(text.split('\n').length).toBeLessThanOrEqual(12);
  expect(text).toContain('2500 matched lots: 2500 included');
  expect(text).toContain('225,000.00'); expect(text).toContain('247,500.00'); expect(text).toContain('22,500.00');
  expect(text).not.toContain('record-00000'); expect(text).not.toContain('record-04999');
  const detailed = await report(page); expect(detailed.lots).toHaveLength(2500);
  expect(detailed.lots.at(-1)).toMatchObject({ entryId: 'record-04998', exitId: 'record-04999' });
  await expect(page.getByRole('region', { name: 'PDF report parts', exact: true })).toHaveCount(0);
  await page.getByLabel('Stock-loss carryforward (EUR)', { exact: true }).fill('100');
  const updated = await pdfReport(page, info.outputPath('large-german-summary-updated.pdf'));
  expect(updated).not.toEqual(text); expect(updated).toContain('22,400.00');
  await expect(page.getByRole('button', { name: 'Download PDF', exact: true })).toBeEnabled();
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} automatically classifies a large history and bulk reviews exceptions`, async ({ page }, info) => {
  const broker = new BrokerFixture();
  const stocks = Array.from({ length: 120 }, (_, i) => ({ symbol: `STK${String(i).padStart(3, '0')}`, name: `Example Firm ${i} Common Stock` }));
  const unknown = Array.from({ length: 55 }, (_, i) => ({ symbol: `UNK${String(i).padStart(3, '0')}`, name: `Unspecified Company ${i}` }));
  const others = [{ symbol: 'EXF', name: 'Example Fund Common Stock' }, { symbol: 'EXE', name: 'Example ETF' }, { symbol: 'EXW', name: 'Example Warrants' }];
  broker.assetCatalog = [...stocks, ...unknown, ...others].map(item => ({ ...item, class: 'us_equity', status: 'active' }));
  broker.activities = broker.assetCatalog.flatMap(({ symbol }, i) => [fill(`${i}-buy`, 'buy', 1, 100, '2026-03-02', String(symbol)), fill(`${i}-sell`, 'sell', 1, 110, '2026-03-03', String(symbol))]);
  const requests = () => broker.requests.filter(url => url.pathname === '/v2/assets' && url.searchParams.get('asset_class') === 'us_equity');
  await broker.install(page, standalone); await broker.connected(page);
  expect(requests()).toHaveLength(0);
  await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.tax-classification-counts')).toHaveText('120 shares · 2 funds · 56 other · 0 excluded manually · 0 overrides');
  await expect(page.getByRole('button', { name: 'Refresh classifications', exact: true })).toBeEnabled();
  await expect(page.locator('.tax-instrument-row')).toHaveCount(50);
  expect(requests()).toHaveLength(1); expect(requests()[0].searchParams.has('status')).toBe(false);
  await expect(page.locator('.tax-summary h2')).toHaveText('$427.20');
  await page.getByLabel('Search instruments', { exact: true }).fill('UNK');
  await page.getByLabel('Select all 55 matching instruments', { exact: true }).check();
  await page.getByRole('button', { name: 'Apply to selected', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$427.20');
  await expect(page.locator('.tax-classification-counts')).toHaveText('175 shares · 2 funds · 1 other · 0 excluded manually · 55 overrides');
  await expect(page.locator('.tax-instrument-row')).toHaveCount(0);
  const exported = await report(page);
  expect(exported.classifications.STK000).toMatchObject({ treatment: 'stock', source: 'Alpaca asset catalog', name: 'Example Firm 0 Common Stock' });
  expect(exported.classifications.UNK054).toMatchObject({ treatment: 'stock', source: 'manual' });
  expect(exported.classifications.EXF).toMatchObject({ treatment: 'fund', source: 'Alpaca asset catalog' });
  expect(exported).toMatchObject({ includedLots: 178, excludedLots: 0 });
  await page.getByLabel('Instrument filter', { exact: true }).selectOption('all');
  await page.getByLabel('Search instruments', { exact: true }).fill('Example Firm 0');
  await expect(page.locator('.tax-instrument-row')).toHaveCount(1);
  await page.getByLabel('STK000 tax treatment').selectOption('exclude');
  await page.getByRole('button', { name: 'Refresh classifications', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Refresh classifications', exact: true })).toBeEnabled();
  await expect(page.getByLabel('STK000 tax treatment')).toHaveValue('exclude');
  await expect(page.locator('.tax-summary h2')).toHaveText('$424.80');
  expect(requests()).toHaveLength(2);
  await expect(page.locator('.tax-saved')).toHaveText('Settings encrypted on this device');
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(page.locator('.tax-summary h2')).toHaveText('$424.80');
  expect(requests()).toHaveLength(2);
  await page.getByLabel('Instrument filter', { exact: true }).selectOption('all');
  await page.getByLabel('Search instruments', { exact: true }).fill('STK000');
  await page.getByLabel('Select all 1 matching instruments', { exact: true }).check();
  await page.getByRole('button', { name: 'Use automatic', exact: true }).click();
  await expect(page.getByLabel('STK000 tax treatment')).toHaveValue('');
  await expect(page.locator('.tax-summary h2')).toHaveText('$427.20');
  await page.screenshot({ path: info.outputPath('taxes-auto.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('taxes-auto-mobile.png'), fullPage: true });
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('a failed catalog lookup leaves bulk manual review available and retry preserves choices', async ({ page }) => {
  const broker = new BrokerFixture(); broker.activities = activities().slice(0, 6);
  broker.assetCatalog = [{ symbol: 'AAPL', name: 'Example Common Stock', class: 'us_equity' }, { symbol: 'SPY', name: 'Example ETF', class: 'us_equity' }];
  await broker.install(page);
  let fail = true;
  await page.route('**/v2/assets?asset_class=us_equity', route => fail ? route.fulfill({ status: 403, json: { message: 'Catalog unavailable' } }) : route.fallback());
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Catalog unavailable');
  await expect(page.locator('.tax-summary h2')).toHaveText('$156.00');
  await page.getByLabel('Instrument filter').selectOption('all');
  await page.getByLabel('Select all 2 matching instruments', { exact: true }).check();
  await page.getByLabel('Bulk tax category').selectOption('exclude');
  await page.getByRole('button', { name: 'Apply to selected', exact: true }).click();
  await expect(page.locator('.tax-classification-counts')).toHaveText('0 shares · 0 funds · 0 other · 2 excluded manually · 2 overrides');
  fail = false; await page.getByRole('button', { name: 'Refresh classifications', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Refresh classifications', exact: true })).toBeEnabled();
  await expect(page.locator('.tax-classification-counts')).toHaveText('0 shares · 0 funds · 0 other · 2 excluded manually · 2 overrides');
  await page.getByLabel('Instrument filter', { exact: true }).selectOption('all');
  await page.getByLabel('Select all 2 matching instruments', { exact: true }).check();
  await page.getByRole('button', { name: 'Use automatic', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$156.00');
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} fills 14 new FX dates automatically after classification and preserves in-flight overrides`, async ({ page }, info) => {
  const broker = new BrokerFixture();
  const dates = Array.from({ length: 63 }, (_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10));
  broker.activities = dates.flatMap((date, i) => {
    const symbol = i < 49 ? 'EXM' : 'NEW', id = String(i).padStart(3, '0');
    return [fill(`${id}-buy`, 'buy', 3, 100, date, symbol), ...['a', 'b', 'c'].map(suffix => fill(`${id}-sell-${suffix}`, 'sell', 1, 110, date, symbol))];
  });
  broker.assetCatalog = [{ symbol: 'EXM', name: 'Example Common Stock', class: 'us_equity' }, { symbol: 'NEW', name: 'Example Corporation', class: 'us_equity' }];
  await broker.install(page, standalone);
  const requests: URL[] = []; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('https://api.frankfurter.dev/**', async route => {
    const url = new URL(route.request().url()); requests.push(url);
    if (requests.length === 2) await gate;
    const from = url.searchParams.get('from')!, to = url.searchParams.get('to')!;
    await route.fulfill({ json: dates.filter(date => date >= from && date <= to).map(date => ({ date, rate: .9, base: 'USD', quote: 'EUR' })) });
  });
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.history-sync')).toContainText('252 fills saved');
  await expect(page.getByRole('button', { name: 'Refresh classifications', exact: true })).toBeEnabled();
  await page.getByLabel('Instrument filter', { exact: true }).selectOption('all');
  await page.getByLabel('NEW tax treatment').selectOption('exclude');
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.locator('.tax-fx-status')).toHaveText('49 of 49 transaction-date rates available · 0 missing');
  await expect(page.getByRole('button', { name: 'Refresh ECB rates', exact: true })).toBeEnabled();
  expect(requests).toHaveLength(1);
  await page.getByLabel('NEW tax treatment').selectOption('stock');
  await expect(page.locator('.tax-fx-status')).toContainText('49 of 63 transaction-date rates available · 14 missing');
  await expect(page.getByRole('button', { name: 'Loading rates…', exact: true })).toBeDisabled();
  expect(requests).toHaveLength(2); expect(requests[1].searchParams.get('from')).toBe('2026-02-12');
  await expect(page.getByLabel('Transaction date', { exact: true })).toHaveValue(dates[49]);
  const table = page.getByRole('region', { name: 'Exchange rates table', exact: true });
  await expect(table.locator('tbody tr')).toHaveCount(14);
  await expect(table.locator('tbody tr').first()).toContainText(dates[49]);
  await page.getByLabel('Lot filter', { exact: true }).selectOption('pending');
  await expect(page.locator('.tax-lots tbody tr')).toHaveCount(42);
  const incomplete = await report(page);
  expect(incomplete.estimate).toBeNull(); expect(incomplete.missingExchangeRateDates).toEqual(dates.slice(49));
  expect(incomplete.lots).toHaveLength(189); expect(incomplete.blockers.join(' ')).toContain('14 transaction dates (42 matched lots)');
  const incompletePdf = await pdfReport(page);
  expect(incompletePdf).toContain('Missing EUR rates'); expect(incompletePdf).toContain('Tax estimate unavailable');
  expect(incompletePdf).toContain(dates[62]);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('.tax-fx').screenshot({ path: info.outputPath('missing-rates-mobile.png') });
  await page.getByLabel('EUR per USD', { exact: true }).fill('.8');
  await page.getByRole('button', { name: 'Set manual rate', exact: true }).click();
  await expect(page.locator('.tax-fx-status')).toContainText('50 of 63');
  release();
  await expect(page.locator('.tax-summary h2')).toHaveText('€184.10');
  await expect(page.getByRole('button', { name: 'Refresh ECB rates', exact: true })).toBeEnabled();
  await expect(page.locator('.tax-lots')).toContainText('No lots match this filter.');
  const complete = await report(page);
  expect(complete.missingExchangeRateDates).toEqual([]);
  expect(complete.lots.find((lot: { acquired: string }) => lot.acquired === dates[49]).entryFx.source).toBe('manual');
  await expect(page.locator('.tax-saved')).toHaveText('Settings encrypted on this device');
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(page.locator('.tax-summary h2')).toHaveText('€184.10');
  expect(requests).toHaveLength(2);
  await page.getByText('Review 63 transaction-date rates · 0 missing', { exact: true }).click();
  await page.getByRole('button', { name: `Remove manual rate ${dates[49]}`, exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('€184.89');
  await expect(page.getByRole('button', { name: 'Refresh ECB rates', exact: true })).toBeEnabled();
  expect(requests).toHaveLength(3);
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('partial FX responses show the missing date, keep successful rates, and retry only gaps without loops', async ({ page }) => {
  const broker = new BrokerFixture(); broker.activities = activities().slice(0, 2);
  broker.assetCatalog = [{ symbol: 'AAPL', name: 'Example Common Stock', class: 'us_equity' }];
  await broker.install(page);
  const requests: URL[] = [];
  await page.route('https://api.frankfurter.dev/**', route => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ json: [requests.length === 1 ? { date: '2024-01-03', rate: .9, base: 'USD', quote: 'EUR' } : { date: '2026-03-02', rate: .8, base: 'USD', quote: 'EUR' }] });
  });
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('no recent ECB fixing for 1 requested transaction dates');
  await expect(page.locator('.tax-fx-status')).toHaveText('1 of 2 transaction-date rates available · 1 missing');
  await expect(page.getByLabel('Transaction date', { exact: true })).toHaveValue('2026-03-02');
  await expect(page.getByRole('region', { name: 'Exchange rates table', exact: true }).locator('tbody tr')).toHaveCount(1);
  await page.getByLabel('Allowance already used (EUR)').fill('1000');
  await page.getByLabel('Lot filter', { exact: true }).selectOption('pending');
  const partial = await report(page); expect(partial.estimate).toBeNull(); expect(partial.missingExchangeRateDates).toEqual(['2026-03-02']);
  expect(requests).toHaveLength(1);
  await page.getByRole('button', { name: 'Load missing ECB rates', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('€29.01');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(requests).toHaveLength(2);
  expect(requests[1].searchParams.get('from')).toBe('2026-02-23'); expect(requests[1].searchParams.get('to')).toBe('2026-03-02');
  expect((await report(page)).lots[0].entryFx).toEqual({ date: '2024-01-03', rate: .9, source: 'ECB' });
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('a late FX response cannot update another tax year or the US approach', async ({ page }) => {
  const broker = new BrokerFixture(); broker.activities = activities().slice(0, 2);
  broker.assetCatalog = [{ symbol: 'AAPL', name: 'Example Common Stock', class: 'us_equity' }];
  await broker.install(page);
  let requests = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('https://api.frankfurter.dev/**', async route => {
    if (++requests === 1) await gate;
    await route.fulfill({ json: ['2024-01-03', '2026-03-02'].map(date => ({ date, rate: .9, base: 'USD', quote: 'EUR' })) });
  });
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect.poll(() => requests).toBe(1);
  await page.getByLabel('Tax year', { exact: true }).selectOption('2025');
  await page.getByRole('button', { name: 'United States', exact: true }).click();
  release();
  expect((await report(page)).year).toBe(2025);
  await page.getByLabel('Tax year', { exact: true }).selectOption('2026');
  await expect(page.locator('.tax-summary h2')).toHaveText('$30.00');
  expect(requests).toBe(1);
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('€0.00');
  await expect(page.getByRole('button', { name: 'Refresh ECB rates', exact: true })).toBeEnabled();
  expect(requests).toBe(2);
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} migrates stock-only exclusions to a usable mixed-security estimate`, async ({ page }, info) => {
  const broker = new BrokerFixture();
  broker.activities = [
    fill('share-buy', 'buy', 1, 100, '2026-03-02', 'EXM'), fill('share-sell', 'sell', 1, 80, '2026-03-03', 'EXM'),
    fill('fund-buy', 'buy', 1, 100, '2026-03-02', 'FND'), fill('fund-sell', 'sell', 1, 200, '2026-03-03', 'FND'),
    fill('other-buy', 'buy', 1, 100, '2026-03-02', 'OTH'), fill('other-sell', 'sell', 1, 110, '2026-03-03', 'OTH'),
    fill('short-open', 'sell', 2, 100, '2026-03-02', 'SHR'), fill('short-cover', 'buy', 2, 80, '2026-03-03', 'SHR'),
    fill('unknown-buy', 'buy', 1, 100, '2026-03-02', 'MISS'), fill('unknown-sell', 'sell', 1, 120, '2026-03-03', 'MISS'),
    fill('still-open', 'sell', 3, 50, '2026-03-03', 'OPEN'),
  ];
  broker.assetCatalog = [['EXM', 'Example Common Stock'], ['FND', 'Example Bond ETF'], ['OTH', 'Example Warrants'], ['SHR', 'Example Ordinary Shares']]
    .map(([symbol, name]) => ({ symbol, name, class: 'us_equity' }));
  await broker.install(page, standalone);
  const salt = await page.evaluate(() => JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher = await VaultCipher.derive(PASSWORD, Uint8Array.from(Buffer.from(salt, 'base64')));
  const group = {
    [taxSettingsKey('paper', broker.accountId)]: { approach: 'germany', year: 2026, instruments: { FND: 'exclude', OTH: 'exclude', SHR: 'exclude', MISS: 'stock' }, years: {
      2026: { inputs: { ...defaultInputs(), allowanceUsed: '1000', shortRate: '33' }, rates: { '2026-03-02': { date: '2026-03-02', rate: .8, source: 'manual' } } },
    } },
    [JSON.stringify(['tax-instruments-v1', 'paper', broker.accountId])]: { version: 1, records: { FND: { treatment: 'exclude', name: 'Example Bond ETF', reason: 'Unsupported fund', checkedAt: broker.now } } },
  };
  const sealed = await cipher.seal(group, 'paca.vault.1.taxes');
  await page.evaluate(value => localStorage.setItem('paca.vault.1.taxes', JSON.stringify(value)), sealed);
  await page.reload(); await unlock(page);
  let requests = 0;
  await page.route('https://api.frankfurter.dev/**', route => {
    requests++; expect(new URL(route.request().url()).searchParams.get('to')).toBe('2026-03-03');
    return route.fulfill({ json: [{ date: '2026-03-03', rate: .9, base: 'USD', quote: 'EUR' }] });
  });
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.tax-classification-counts')).toHaveText('2 shares · 1 funds · 2 other · 0 excluded manually · 0 overrides');
  await expect(page.locator('.tax-summary h2')).toHaveText('€40.88');
  await expect(page.locator('.tax-summary')).toContainText('5 included · 0 excluded · 0 pending');
  await expect(page.locator('.tax-coverage')).toContainText('1 closed short lots included');
  await page.getByText('Review unmatched sales / open shorts (1)', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Sales without prior buys', exact: true })).toContainText('OPEN');
  const initial = await report(page);
  expect(initial.salesWithoutPriorBuy).toHaveLength(1); expect(initial.salesWithoutPriorBuy[0].qty).toBe(3);
  expect(initial.classifications.MISS).toMatchObject({ treatment: 'other', source: 'best-effort assumption' });
  expect(initial.lots.find((lot: { symbol: string }) => lot.symbol === 'SHR')).toMatchObject({ cost: 144, proceeds: 160, gain: 16,
    acquired: '2026-03-03', disposed: '2026-03-02', realized: '2026-03-03', direction: 'short' });
  await page.getByLabel('Instrument filter', { exact: true }).selectOption('all');
  await page.getByLabel('FND tax treatment').selectOption('equity-fund');
  await expect(page.locator('.tax-summary h2')).toHaveText('€32.97');
  await page.getByLabel('General investment-loss carryforward (EUR)', { exact: true }).fill('20');
  await page.getByLabel('Stock-loss carryforward (EUR)', { exact: true }).fill('20');
  await expect(page.locator('.tax-summary h2')).toHaveText('€25.58');
  const updated = await report(page);
  expect(updated.estimate).toMatchObject({ stockNet: -12, otherNet: 97, remainingLoss: 12, taxable: 97 });
  expect(updated.germanBuckets).toMatchObject({ stockGain: 8, otherGain: 117, exemptionReduction: 30 });
  const pdf = await pdfReport(page, info.outputPath('best-effort-germany.pdf'));
  expect(pdf).toContain('Schätzung auf Grundlage'); expect(pdf).toContain('EUR 25.58'); expect(pdf).toContain('German investment categories');
  expect(pdf).toContain('30% fund exemption selected'); expect(pdf).not.toContain('still-open');
  expect(pdf).toContain('Unmatched sales / open shorts'); expect(pdf).toContain('OPEN');
  expect(updated.salesWithoutPriorBuy[0].fill.id).toBe('still-open');
  await expect(page.locator('.tax-saved')).toHaveText('Settings encrypted on this device');
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(page.locator('.tax-summary h2')).toHaveText('€25.58');
  expect(requests).toBe(1);
  await page.getByLabel('Instrument filter', { exact: true }).selectOption('all');
  await expect(page.getByLabel('FND tax treatment')).toHaveValue('equity-fund');
  await page.getByLabel('OTH tax treatment').selectOption('exclude');
  await expect(page.locator('.tax-summary h2')).toHaveText('€20.57');
  await page.screenshot({ path: info.outputPath('best-effort-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('.tax-instruments').screenshot({ path: info.outputPath('best-effort-instruments-mobile.png') });
  await page.getByRole('button', { name: 'United States', exact: true }).click();
  await expect(page.getByLabel('Short-term rate (%)', { exact: true })).toHaveValue('33');
  await expect(page.locator('.tax-summary h2')).toHaveText('$46.20');
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});
