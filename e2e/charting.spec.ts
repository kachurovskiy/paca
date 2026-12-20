import { chartLabels } from './support/chart-labels';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { INDICATORS } from '../src/charting/indicators';
import { CHART_TYPES } from '../src/charting/workspace';
import { BrokerFixture, MINUTE } from './support/broker';

async function chartFixture(page: Parameters<BrokerFixture['install']>[0]) {
  const broker = new BrokerFixture();
  page.on('console', message => { if (message.type() === 'error' && /(?:^|\n)(?:Error|TypeError):/.test(message.text())) broker.errors.push(message.text()); });
  await broker.install(page);
  await page.route('**/v2/stocks/*/bars?*', route => {
    const values = Array.from({ length: 600 }, (_, i) => {
      const o = 100 + i * .005 + Math.sin(i * .19) * 2, c = o + Math.sin(i * .8) * .8;
      return { t: new Date(broker.now - (600 - i) * 5 * MINUTE).toISOString(), o, c,
        h: Math.max(o, c) + .5, l: Math.min(o, c) - .5, v: 1000 + i * 7 };
    });
    return route.fulfill({ json: { bars: values, next_page_token: null } });
  });
  await broker.connected(page);
  await page.getByRole('button', { name: '1 chart', exact: true }).click();
  await expect(page.locator('.chart-overlay')).toHaveCount(0);
  return broker;
}

const paint = (page: Parameters<BrokerFixture['install']>[0]) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

test('chart ticker and comparison drafts stay independent until switching panes', async ({page}) => {
  const broker = new BrokerFixture();
  await broker.install(page);
  await broker.connected(page);
  await page.getByRole('button', {name:'2 charts', exact:true}).click();
  const ticker = page.getByLabel('Chart ticker'), compare = page.getByLabel('Compare symbol');
  await compare.fill('qqq');
  await compare.press('Enter');
  await expect(compare).toHaveValue('QQQ');

  // Make the edit before removal so it must survive even a delayed form update.
  await ticker.fill('amd');
  await page.getByLabel('Remove comparison').click();
  await expect(compare).toHaveValue('');
  await expect(ticker).toHaveValue('amd');

  await compare.fill('nvda');
  await ticker.press('Enter');
  await expect(page.locator('.chart-pane.active')).toHaveAccessibleName('AMD chart');
  await expect(ticker).toHaveValue('AMD');
  await expect(compare).toHaveValue('nvda');

  await page.locator('[data-chart-id="chart-2"] .chart-canvas').click();
  await expect(ticker).toHaveValue('QQQ');
  await expect(compare).toHaveValue('');
  expect(broker.errors).toEqual([]);
});

test('the time axis shows year boundaries and keeps intraday times when switching intervals', async ({page}, info) => {
  const broker = await chartFixture(page);
  const bars = Array.from({length: 60}, (_, i) => ({
    t: new Date(Date.UTC(2021, 9 + i, 1, 5)).toISOString(), o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 1000
  }));
  await page.route('**/v2/stocks/SPY/bars?*', route => route.fulfill({ json: { bars, next_page_token: null } }));
  const labels = await chartLabels(page);
  const readLabels = () => labels.evaluate(set => [...set]);
  const timeframe = page.getByLabel('Chart timeframe', {exact:true});
  await timeframe.selectOption('1Month');
  await expect(page.locator('.bar-count')).toHaveText('60 bars');
  const fit = page.getByRole('button', {name:'Fit loaded history for SPY'});
  await fit.click();
  await expect.poll(readLabels).toEqual(expect.arrayContaining(['2022', '2023', '2024', '2025', '2026']));
  const canvas = page.locator('.chart-canvas');
  await canvas.hover();
  await expect.poll(readLabels).toContainEqual(expect.stringMatching(/^[A-Z][a-z]+ 1, 2024$/));
  await canvas.screenshot({path:info.outputPath('multi-year.png')});

  await page.unroute('**/v2/stocks/SPY/bars?*');
  await labels.evaluate(set => set.clear());
  await timeframe.selectOption('5Min');
  await expect(page.locator('.bar-count')).toHaveText('601 bars');
  await fit.click();
  await expect.poll(readLabels).toContainEqual(expect.stringMatching(/^\d{2}:\d{2}$/));
  await canvas.hover();
  await expect.poll(readLabels).toContainEqual(expect.stringMatching(/^Sep \d+, 2026, \d{2}:\d{2}/));
  expect(broker.errors).toEqual([]);
});

test('all 100 indicator definitions render and accept live updates without browser errors', async ({ page }) => {
  test.setTimeout(180_000);
  const broker = await chartFixture(page);
  await page.locator('.indicators-trigger').click();
  while (await page.locator('.active-studies [aria-label^="Remove"]').count()) await page.locator('.active-studies [aria-label^="Remove"]').first().click();
  for (const def of Object.values(INDICATORS)) {
    await page.getByLabel('Search indicators').fill(def.name);
    await page.locator('.indicator-result strong').getByText(def.name, { exact: true }).click();
    await expect(page.locator('.indicator-legend')).toContainText(def.short);
    await paint(page);
    broker.tradePrice = Math.round((broker.tradePrice + .01) * 100) / 100;
    await broker.advance(page, 1000);
    await expect(page.locator('.chart-bottom')).toContainText(`$${broker.tradePrice.toFixed(2)}`);
    await paint(page);
    expect(broker.errors, def.name).toEqual([]);
    await page.locator('.active-studies [aria-label^="Remove"]').click();
  }
});

test('chart styles, filled studies, drawings, comparison and PNG export work together', async ({ page }, info) => {
  const broker = await chartFixture(page);
  await page.locator('.indicators-trigger').click();
  for (const key of ['sma', 'bb', 'ichimoku', 'macd']) {
    await page.getByLabel('Search indicators').fill(INDICATORS[key].name);
    await page.locator('.indicator-result strong').getByText(INDICATORS[key].name, { exact: true }).click();
  }
  await page.getByLabel('Close indicators').click();
  for (const type of CHART_TYPES) {
    await page.getByLabel('Chart type', { exact: true }).selectOption(type);
    await paint(page);
    expect(broker.errors, type).toEqual([]);
  }
  await page.getByLabel('Chart type', { exact: true }).selectOption('Candles');
  await page.getByLabel('Compare symbol').fill('QQQ');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await page.getByLabel('Drawing tool').selectOption('Horizontal');
  const box = (await page.locator('.chart-canvas').boundingBox())!;
  await page.mouse.click(box.x + box.width * .55, box.y + box.height * .25);
  await expect(page.getByRole('button', { name: 'Undo drawing', exact: true })).toBeEnabled();
  await page.getByLabel('Drawing tool').selectOption('Fibonacci');
  await page.mouse.click(box.x + box.width * .3, box.y + box.height * .2);
  await page.mouse.click(box.x + box.width * .7, box.y + box.height * .4);
  await page.getByLabel('Drawing tool').selectOption('Cursor');
  await paint(page);
  const download = page.waitForEvent('download', { timeout: 5000 });
  await page.getByRole('button', { name: 'Save SPY chart', exact: true }).click();
  expect(broker.errors).toEqual([]);
  const png = await download;
  expect(png.suggestedFilename()).toBe('paca-SPY-5Min.png');
  await png.saveAs(info.outputPath('studies.png'));
  await page.screenshot({ path: info.outputPath('chart-workspace.png'), fullPage: true });
  await page.getByRole('button', { name: 'Undo drawing', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo drawing', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Undo drawing', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo drawing', exact: true })).toBeDisabled();
  expect(broker.errors).toEqual([]);
});

test('API activity and bundled license details remain accessible', async ({ page }) => {
  const broker = await chartFixture(page);
  await page.locator('.api-activity-trigger').click();
  const details = page.getByRole('dialog', { name: 'Alpaca API requests' });
  await expect(details).toContainText('/v2/account');
  await expect(details).toContainText('Market Data');
  await page.getByLabel('Close API request details').click();
  await page.getByRole('button', { name: 'Licenses', exact: true }).click();
  const notices = page.getByRole('dialog', { name: 'Third-party licenses' }).locator('pre');
  await expect(notices).toHaveText(await readFile('THIRD_PARTY_NOTICES.md', 'utf8'));
  expect(broker.errors).toEqual([]);
});
