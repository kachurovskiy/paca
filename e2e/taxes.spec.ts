import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { BrokerFixture, unlock } from './support/broker';

const fill = (id: string, side: 'buy' | 'sell', qty: number, price: number, date: string, symbol = 'AAPL') => ({
  activity_type: 'FILL', type: 'fill', id, order_id: id, side, qty: String(qty), price: String(price), symbol, transaction_time: date + 'T15:00:00Z',
});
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
  fill('i', 'buy', 1, 2, '2026-03-06', 'AAPL260320C00200000')];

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
  await expect(page.locator('.history-sync')).toContainText('9 fills saved');
  await expect(page.locator('.tax-summary h2')).toHaveText('—');
  await page.getByLabel('AAPL tax treatment').selectOption('stock');
  await page.getByLabel('SPY tax treatment').selectOption('exclude');
  await expect(page.locator('.tax-summary h2')).toHaveText('$144.00');
  await expect(page.locator('.tax-context').filter({ hasText: 'Paper account' })).toContainText('Simulated trades');
  const us = await report(page);
  expect(us).toMatchObject({ approach: 'us', year: 2026, currency: 'USD', completeHistory: true,
    includedLots: 3, excludedLots: 2, estimate: { tax: 144 }, grossGains: { shortTerm: 100, longTerm: 800 } });
  expect(us.lots).toHaveLength(5); expect(us.unsupportedFills).toHaveLength(1); expect(us.salesWithoutPriorBuy).toHaveLength(1);
  expect(us.account.environment).toBe('paper'); expect(us.assumptions.join(' ')).toContain('Wash-sale');
  const usPdf = await pdfReport(page, info.outputPath('taxes-us.pdf'));
  expect(usPdf).toContain('USD 144.00'); expect(usPdf).toContain('PAPER ACCOUNT: simulated trades');
  expect(usPdf).toContain('Instrument classifications'); expect(usPdf).toContain('Manual override.');
  expect(usPdf).toContain('Short sale'); expect(usPdf.replace(/\s+/g, '')).toContain('AAPL260320C00200000');
  await page.getByLabel('Short-term rate (%)', { exact: true }).fill('37');
  await expect(page.locator('.tax-summary h2')).toHaveText('$157.00');
  await page.getByLabel('Tax year', { exact: true }).selectOption('2025');
  await expect(page.getByLabel('Short-term rate (%)', { exact: true })).toHaveValue('24');
  await page.getByLabel('Short-term rate (%)', { exact: true }).fill('31');
  await page.getByLabel('Tax year', { exact: true }).selectOption('2026');
  await expect(page.getByLabel('Short-term rate (%)', { exact: true })).toHaveValue('37');
  await page.getByRole('button', { name: 'Germany', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('—');
  expect((await report(page)).estimate).toBeNull();
  expect(await pdfReport(page)).toContain('Tax estimate unavailable');
  await page.getByRole('button', { name: 'Load ECB rates' }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('€0.00');
  await page.getByLabel('Allowance already used (EUR)').fill('1000');
  await expect(page.locator('.tax-summary h2')).toHaveText('€150.34');
  await page.getByLabel('Church tax', { exact: true }).selectOption('9');
  await expect(page.locator('.tax-summary h2')).toHaveText('€159.57');
  const germany = await report(page);
  expect(germany).toMatchObject({ approach: 'germany', currency: 'EUR', estimate: { tax: 159.57, taxable: 570 } });
  expect(germany.lots[0]).toMatchObject({ cost: 450, proceeds: 560, gain: 110, entryFx: { date: '2024-01-03', rate: .9, source: 'ECB' } });
  const germanPdf = await pdfReport(page, info.outputPath('taxes-germany.pdf'));
  expect(germanPdf).toContain('EUR 159.57'); expect(germanPdf).toContain('0.9 EUR/USD; ECB;');
  expect(germanPdf).toContain('Capital-income tax'); expect(germanPdf).toContain('Church tax');
  await page.getByLabel('Transaction date', { exact: true }).selectOption('2024-01-03');
  await page.getByLabel('EUR per USD', { exact: true }).fill('.8');
  await page.getByRole('button', { name: 'Set manual rate', exact: true }).click();
  await page.getByRole('button', { name: 'Load ECB rates' }).click();
  await expect(page.getByRole('button', { name: 'Load ECB rates' })).toBeEnabled();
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
  await page.getByRole('button', { name: 'Load ECB rates' }).click();
  await expect(page.getByRole('alert')).toContainText('503');
  await expect(page.locator('.tax-summary h2')).toHaveText('—');
  for (const date of ['2024-01-03', '2026-03-02']) {
    await page.getByLabel('Transaction date', { exact: true }).selectOption(date);
    await page.getByLabel('EUR per USD', { exact: true }).fill('.9');
    await page.getByRole('button', { name: 'Set manual rate', exact: true }).click();
  }
  await expect(page.locator('.tax-summary h2')).toHaveText('€0.00');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Taxes', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('taxes-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  broker.accountId = 'another-synthetic-account';
  await broker.connected(page);
  await expect(page.getByRole('button', { name: 'United States', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('AAPL tax treatment')).toHaveValue('');
  await expect(page.locator('.tax-summary h2')).toHaveText('—');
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
  release();
  await expect(page.locator('.history-sync')).toContainText('102 fills saved');
  await expect(page.locator('.tax-summary h2')).toHaveText('$122.40');
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('PDF export includes every lot beyond the visible table and works without network access', async ({ page }, info) => {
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
  expect(text).toContain('record-0248'); expect(text).toContain('record-0249');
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
  await expect(page.locator('.tax-classification-counts')).toHaveText('120 stocks · 3 excluded · 55 need review · 0 manual overrides');
  await expect(page.getByRole('button', { name: 'Refresh classifications', exact: true })).toBeEnabled();
  await expect(page.locator('.tax-instrument-row')).toHaveCount(50);
  expect(requests()).toHaveLength(1); expect(requests()[0].searchParams.has('status')).toBe(false);
  await page.getByLabel('Select all 55 matching instruments', { exact: true }).check();
  await page.getByRole('button', { name: 'Include selected as stocks', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$420.00');
  await expect(page.locator('.tax-classification-counts')).toHaveText('175 stocks · 3 excluded · 0 need review · 55 manual overrides');
  await expect(page.locator('.tax-instrument-row')).toHaveCount(0);
  const exported = await report(page);
  expect(exported.classifications.STK000).toMatchObject({ treatment: 'stock', source: 'Alpaca asset catalog', name: 'Example Firm 0 Common Stock' });
  expect(exported.classifications.UNK054).toMatchObject({ treatment: 'stock', source: 'manual' });
  expect(exported.classifications.EXF).toMatchObject({ treatment: 'exclude', source: 'Alpaca asset catalog' });
  expect(exported).toMatchObject({ includedLots: 175, excludedLots: 3 });
  await page.getByLabel('Instrument filter', { exact: true }).selectOption('all');
  await page.getByLabel('Search instruments', { exact: true }).fill('Example Firm 0');
  await expect(page.locator('.tax-instrument-row')).toHaveCount(1);
  await page.getByLabel('STK000 tax treatment').selectOption('exclude');
  await page.getByRole('button', { name: 'Refresh classifications', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Refresh classifications', exact: true })).toBeEnabled();
  await expect(page.getByLabel('STK000 tax treatment')).toHaveValue('exclude');
  await expect(page.locator('.tax-summary h2')).toHaveText('$417.60');
  expect(requests()).toHaveLength(2);
  await expect(page.locator('.tax-saved')).toHaveText('Settings encrypted on this device');
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(page.locator('.tax-summary h2')).toHaveText('$417.60');
  expect(requests()).toHaveLength(2);
  await page.getByLabel('Instrument filter', { exact: true }).selectOption('all');
  await page.getByLabel('Search instruments', { exact: true }).fill('STK000');
  await page.getByLabel('Select all 1 matching instruments', { exact: true }).check();
  await page.getByRole('button', { name: 'Use automatic', exact: true }).click();
  await expect(page.getByLabel('STK000 tax treatment')).toHaveValue('');
  await expect(page.locator('.tax-summary h2')).toHaveText('$420.00');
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
  await page.getByLabel('Select all 2 matching instruments', { exact: true }).check();
  await page.getByRole('button', { name: 'Exclude selected', exact: true }).click();
  await expect(page.locator('.tax-classification-counts')).toHaveText('0 stocks · 2 excluded · 0 need review · 2 manual overrides');
  fail = false; await page.getByRole('button', { name: 'Refresh classifications', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Refresh classifications', exact: true })).toBeEnabled();
  await expect(page.locator('.tax-classification-counts')).toHaveText('0 stocks · 2 excluded · 0 need review · 2 manual overrides');
  await page.getByLabel('Instrument filter', { exact: true }).selectOption('all');
  await page.getByLabel('Select all 2 matching instruments', { exact: true }).check();
  await page.getByRole('button', { name: 'Use automatic', exact: true }).click();
  await expect(page.locator('.tax-summary h2')).toHaveText('$144.00');
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});
