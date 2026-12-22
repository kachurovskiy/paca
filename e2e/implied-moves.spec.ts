import { test, expect } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';

test('the implied-move control leaves Sync accessible at laptop widths', async ({page}) => {
  await page.setViewportSize({width:1280, height:900});
  const broker = new BrokerFixture();
  await broker.install(page);
  await broker.connected(page);
  await page.locator('.sync-menu summary').click();
  const sync = page.getByLabel('View range', {exact:true});
  await expect(sync).toBeInViewport({ratio:1});
  await sync.uncheck();
  await expect(sync).not.toBeChecked();
  expect(broker.errors).toEqual([]);
});

for (const standalone of [false, true]) test((standalone ? 'standalone' : 'development') + ' option-implied ranges render per chart, survive reload and pause in replay', async ({page}, info) => {
  const broker = new BrokerFixture();
  await broker.install(page, standalone);
  let requests = 0;
  await page.route('https://data.alpaca.markets/v1beta1/options/snapshots/*?*', route => {
    requests++;
    const symbol = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const snapshots = Object.fromEntries(['260918','260925','261023','261218'].flatMap(expiry => ['C','P'].map(type => [
      `${symbol}${expiry}${type}00100000`, {impliedVolatility:.2, latestQuote:{bp:1, ap:1.1, t:new Date(broker.now).toISOString()}},
    ])));
    return route.fulfill({json:{snapshots}});
  });
  await broker.connected(page);
  const select = page.getByLabel('Implied moves', {exact:true});
  const chart = page.locator('[data-chart-id="chart-1"]');
  const legend = chart.locator('.implied-legend');
  const ink = () => chart.locator('.chart-canvas canvas').evaluateAll(canvases => canvases.some(canvas => {
    const c = canvas as HTMLCanvasElement, data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    for (let i=0; i<data.length; i+=4) if (data[i]===178 && data[i+1]===68 && data[i+2]===117 && data[i+3]===255) return true;
    return false;
  }));
  await expect(select).toHaveValue('');
  expect(requests).toBe(0);
  await select.selectOption('all');
  await expect(legend).toContainText('1D ±1.05%');
  await expect(legend).toContainText('3M ±9.93%');
  await expect.poll(ink).toBe(true);
  await expect(page.locator('.implied-legend')).toHaveCount(1);
  await page.getByLabel('Chart type', {exact:true}).selectOption('Line');
  await page.getByLabel('Price scale', {exact:true}).selectOption('log');
  await expect.poll(ink).toBe(true);
  await chart.getByRole('button', {name:'Implied move details', exact:true}).click();
  const details = chart.getByRole('region', {name:'Implied move details'});
  await expect(details).toContainText('Reference $101.20');
  await expect(details).toContainText('20.00%');
  await expect(details).toContainText('2026-12-18');
  await page.screenshot({path:info.outputPath('implied-moves.png')});
  await chart.getByRole('button', {name:'Close implied move details'}).click();
  await chart.getByRole('button', {name:'Replay', exact:true}).click();
  await expect(legend).toContainText('Paused during replay');
  await expect.poll(ink).toBe(false);
  await chart.getByRole('button', {name:'Exit replay'}).click();
  await expect.poll(ink).toBe(true);
  await page.locator('[data-chart-id="chart-2"] .chart-symbol').click();
  await expect(select).toHaveValue('');
  await chart.locator('.chart-symbol').click();
  await select.selectOption('1W');
  await expect(legend).toContainText('1W ±2.77%');
  await page.waitForTimeout(400); // workspace save debounce
  await page.reload();
  await unlock(page);
  await broker.ready(page);
  await expect(select).toHaveValue('1W');
  await expect(legend).toContainText('1W ±2.77%');
  await chart.getByRole('button', {name:'Hide implied moves'}).click();
  await expect(legend).toHaveCount(0);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

test('unavailable options clear ranges and unsupported symbols do not request options', async ({page}) => {
  const broker = new BrokerFixture();
  await broker.install(page);
  await page.route('https://data.alpaca.markets/v1beta3/crypto/us/*', route => route.fulfill({json:
    new URL(route.request().url()).pathname.endsWith('/bars') ? {bars:{}} : {snapshots:{}}}));
  let requests = 0;
  await page.route('https://data.alpaca.markets/v1beta1/options/snapshots/*?*', route => {
    requests++;
    const symbol = new URL(route.request().url()).pathname.split('/').at(-1);
    if (symbol === 'SPY') return route.fulfill({json:{snapshots:Object.fromEntries(['C','P'].map(type => [
      `SPY260918${type}00100000`, {impliedVolatility:.2, latestQuote:{bp:1, ap:1.1, t:new Date(broker.now).toISOString()}},
    ]))}});
    return route.fulfill({status:403, json:{message:'No OPRA access'}});
  });
  await broker.connected(page);
  const select = page.getByLabel('Implied moves', {exact:true});
  await select.selectOption('1D');
  await expect(page.locator('.implied-legend')).toContainText('1D ±1.05%');
  const ticker = page.getByLabel('Chart ticker', {exact:true});
  await ticker.fill('QQQ'); await ticker.press('Enter');
  await expect(page.locator('.implied-legend')).toContainText('OPRA options data access');
  await expect(page.locator('.implied-legend')).not.toContainText('1.05%');
  await ticker.fill('ETH/USD'); await ticker.press('Enter');
  await expect(select).toBeDisabled();
  await expect(page.locator('.implied-legend')).toHaveCount(0);
  expect(requests).toBe(2);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});
