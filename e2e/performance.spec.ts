import { test, expect } from '@playwright/test';
import { BrokerFixture, DATES } from './support/broker';

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} monthly performance renders every intraday observation with cash transfers excluded`, async ({ page }) => {
  const broker = new BrokerFixture(); await broker.install(page, standalone);
  const timestamps = DATES.flatMap(date => Array.from({ length: 64 }, (_, index) => Date.parse(`${date}T08:00:00Z`) / 1000 + index * 900));
  const pnl = timestamps.map((_, index) => Math.round((Math.sin(index / 13) * 30 + index / 8) * 100) / 100);
  const equity = pnl.map((value, index) => 100000 + value + (index >= 640 ? 25000 : 0) - (index >= 960 ? 10000 : 0));
  const requests: URL[] = [];
  await page.route('**/v2/account/portfolio/history?*', route => {
    const url = new URL(route.request().url()); requests.push(url);
    // A daily request gets just daily observations, as it did before this fix.
    const indexes = timestamps.map((_, index) => index).filter(index => url.searchParams.get('timeframe') !== '1D' || index % 64 === 63);
    return route.fulfill({ json: {
      timestamp: indexes.map(index => timestamps[index]), equity: indexes.map(index => equity[index]),
      profit_loss: indexes.map(index => equity[index] - 100000), base_value: 100000, base_value_asof: '2026-08-18',
      cashflow: { CSD: indexes.map(index => index === 640 ? 25000 : 0), CSW: indexes.map(index => index === 960 ? -10000 : 0) },
    } });
  });
  await broker.connected(page); await page.getByRole('link', { name: 'performance', exact: true }).click();
  const chart = page.getByRole('img', { name: 'Portfolio P/L excluding cash transfers', exact: true });
  await expect(chart).toBeVisible();
  await expect(page.locator('.performance-return')).toContainText('last 30 days');
  await expect(page.locator('.performance-panel .chart-caption')).toContainText('1,280 observations');
  expect((await chart.locator('.performance-series').getAttribute('points'))!.split(' ')).toHaveLength(timestamps.length);
  const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  await expect(page.locator('.performance-heading h2')).toHaveText(`+${money(pnl.at(-1)!)}`);
  expect(requests).toHaveLength(1);
  expect(Object.fromEntries(requests[0].searchParams)).toMatchObject({ period: '30D', timeframe: '15Min', intraday_reporting: 'extended_hours', pnl_reset: 'no_reset' });
  await page.getByRole('group', { name: 'Performance metric' }).getByRole('button', { name: 'Equity', exact: true }).click();
  await expect(page.locator('.performance-heading h2')).toHaveText(money(equity.at(-1)!));
  expect((await page.locator('.performance-series').getAttribute('points'))!.split(' ')).toHaveLength(timestamps.length);
  expect(requests).toHaveLength(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} P/L chart excludes transfers, preserves losses, and switches to equity without more requests`, async ({ page }, testInfo) => {
  const broker = new BrokerFixture(); await broker.install(page, standalone);
  const requests: URL[] = [];
  await page.route('**/v2/account/portfolio/history?*', route => {
    const url = new URL(route.request().url());
    requests.push(url);
    // Each period needs its own result so a stale chart cannot satisfy the next assertion.
    const period = url.searchParams.get('period');
    const loss = url.searchParams.has('start') ? 400 : period === '1W' ? 200 : period === '1D' ? 100 : 250;
    return route.fulfill({ json: {
      timestamp: [4, 3, 2, 1, 0].map(hours => Math.floor(broker.now / 1000) - hours * 3600),
      equity: [100000, 150000, 150500, 130500, 130000 - loss], profit_loss: [0, 50000, 50500, 30500, 30000 - loss],
      base_value: 100000, base_value_asof: '2026-09-16',
      cashflow: { CSD: [0, 50000, 0, 0, 0], CSW: [0, 0, 0, -20000, 0] },
    } });
  });
  await broker.connected(page);
  await page.getByRole('link', { name: 'performance', exact: true }).click();
  const pnl = page.getByRole('img', { name: 'Portfolio P/L excluding cash transfers', exact: true });
  const metrics = page.getByRole('group', { name: 'Performance metric' });
  await expect(metrics.getByRole('button', { name: 'P/L', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.performance-heading h2')).toHaveText('-$250.00');
  await expect(pnl.locator('circle title')).toHaveText(/^-\$250\.00/);
  const plottedY = (await pnl.locator('.performance-series').getAttribute('points'))!.split(' ').map(point => Number(point.split(',')[1]));
  const zero = Number(await pnl.locator('.chart-zero-line').getAttribute('y1'));
  expect(plottedY).toHaveLength(5);
  expect(plottedY[0]).toBe(zero); expect(plottedY[1]).toBe(plottedY[0]); // Deposit is not a gain.
  expect(plottedY[2]).toBeLessThan(zero); expect(plottedY[3]).toBe(plottedY[2]); // Withdrawal is not a loss.
  expect(plottedY[4]).toBeGreaterThan(zero);
  await expect(pnl.locator('.performance-series')).toHaveAttribute('stroke', 'var(--negative)');
  if (standalone) await page.screenshot({ path: testInfo.outputPath('pnl-desktop.png') });
  expect(requests).toHaveLength(1);
  await metrics.getByRole('button', { name: 'Equity', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Portfolio equity', exact: true })).toBeVisible();
  await expect(page.locator('.performance-heading h2')).toHaveText('$129,750.00');
  expect(requests).toHaveLength(1);
  await metrics.getByRole('button', { name: 'P/L', exact: true }).click();
  await expect(pnl).toBeVisible(); expect(requests).toHaveLength(1);
  for (const [label, expected] of [['1D', '-$100.00'], ['1W', '-$200.00'], ['All time', '-$400.00']]) {
    await page.getByRole('group', { name: 'Performance period' }).getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('.performance-heading h2')).toHaveText(expected);
    await expect(page.locator('.performance-panel')).toHaveAttribute('aria-busy', 'false');
    await expect(pnl).toBeVisible();
  }
  expect(requests.map(url => url.searchParams.get('period'))).toEqual(['30D', '1D', '1W', null]);
  expect(requests.every(url => url.searchParams.get('cashflow_types') === 'CSD,CSW,JNLC,ACATC' && url.searchParams.get('pnl_reset') === 'no_reset')).toBe(true);
  expect(requests.at(-1)!.searchParams.has('start')).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(pnl).toBeVisible();
  if (standalone) await page.screenshot({ path: testInfo.outputPath('pnl-mobile.png'), fullPage: true });
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});

test('P/L stays flat for transfers alone and becomes unavailable if transfer history is incomplete', async ({ page }) => {
  const broker = new BrokerFixture(); await broker.install(page);
  let incomplete = false;
  await page.route('**/v2/account/portfolio/history?*', route => route.fulfill({ json: {
    timestamp: [0, 1, 2].map(hours => Math.floor(broker.now / 1000) - (2 - hours) * 3600),
    equity: [100000, 150000, 130000], profit_loss: [0, 50000, 30000], base_value: 100000, base_value_asof: '2026-09-16',
    cashflow: { CSD: incomplete ? [0, null, 0] : [0, 50000, 0], CSW: [0, 0, -20000] },
  } }));
  await broker.connected(page); await page.getByRole('link', { name: 'performance', exact: true }).click();
  const pnl = page.getByRole('img', { name: 'Portfolio P/L excluding cash transfers', exact: true });
  await expect(page.locator('.performance-heading h2')).toHaveText('$0.00');
  const line = (await pnl.locator('.performance-series').getAttribute('points'))!.split(' ').map(point => Number(point.split(',')[1]));
  expect(new Set(line).size).toBe(1); expect(line[0]).toBe(Number(await pnl.locator('.chart-zero-line').getAttribute('y1')));
  incomplete = true;
  await page.getByRole('group', { name: 'Performance period' }).getByRole('button', { name: '1W', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('incomplete cash transfer history');
  await expect(pnl).toHaveCount(0); await expect(page.locator('.performance-heading h2')).toHaveText('—');
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});
