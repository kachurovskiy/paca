import { expect, test } from '@playwright/test';
import type { CandlestickData, IChartApi } from 'lightweight-charts';
import { BrokerFixture, unlock } from './support/broker';

type ObservedWindow = Window & {
  liveCharts: IChartApi[];
  chartWrites: { setData: number; update: number; milliseconds: number };
};

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} a later chart shares the live wick already observed for its ticker`, async ({page}) => {
  const broker = new BrokerFixture(); await broker.install(page, standalone); await broker.connected(page);
  await page.getByRole('button', {name: '1 chart', exact: true}).click();
  const first = page.locator('[data-chart-id="chart-1"]');
  await expect(first.locator('.chart-overlay')).toHaveCount(0);
  for (const price of [105, 100, 101]) {
    broker.tradePrice = price; await broker.advance(page, 1000);
    await expect(first.locator('.chart-ohlc')).toContainText(`C ${price.toFixed(2)}`);
  }
  await expect(first.locator('.chart-ohlc')).toContainText('H 105.00');
  await expect(first.locator('.chart-ohlc')).toContainText('L 100.00');
  const reads = () => broker.requests.filter(url => url.pathname === '/v2/stocks/SPY/bars').length;
  const before = reads();
  await page.getByRole('button', {name: '2 charts', exact: true}).click();
  const second = page.locator('[data-chart-id="chart-2"]');
  await second.locator('.chart-symbol').click();
  const ticker = page.getByLabel('Chart ticker'); await ticker.fill('SPY'); await ticker.press('Enter');
  await expect(second).toHaveAccessibleName('SPY chart');
  await expect(second.locator('.chart-ohlc')).toContainText('H 105.00');
  await expect(second.locator('.chart-ohlc')).toContainText('L 100.00');
  await expect(second.locator('.chart-ohlc')).toContainText('C 101.00');
  expect(reads()).toBe(before);
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('six charts stream long histories without replacing every series', async ({ page }) => {
  test.setTimeout(60_000);
  const broker = new BrokerFixture(); await broker.install(page);
  // Wrap the real library in the test server, keeping instrumentation out of the app.
  await page.route('**/node_modules/.vite/deps/lightweight-charts.js*', async route => {
    const response = await route.fetch(), source = await response.text();
    expect(source).toContain('function createChart(container, options) {');
    await route.fulfill({ response, body: source.replace('function createChart(container, options) {', 'function observedCreateChart(container, options) {') + `
      function createChart(container, options) {
        const chart = observedCreateChart(container, options);
        (window.liveCharts ??= []).push(chart);
        window.chartWrites ??= { setData: 0, update: 0, milliseconds: 0 };
        const addSeries = chart.addSeries.bind(chart);
        chart.addSeries = (...args) => {
          const series = addSeries(...args);
          for (const method of ['setData', 'update']) {
            const original = series[method].bind(series);
            series[method] = (...args) => {
              const start = performance.now();
              try { return original(...args); }
              finally { window.chartWrites[method]++; window.chartWrites.milliseconds += performance.now() - start; }
            };
          }
          return series;
        };
        return chart;
      }` });
  });
  await page.route('**/v2/stocks/*/bars?*', route => {
    const end = Math.floor(broker.now / 300_000) * 300;
    return route.fulfill({ json: { bars: Array.from({ length: 10_000 }, (_, i) => {
      const time = end - (9_999 - i) * 300, open = 100 + Math.sin(i / 20);
      return { t: new Date(time * 1000).toISOString(), o: open, c: open + .1, h: open + .3, l: open - .3, v: 1000 + i };
    }), next_page_token: null } });
  });
  await page.reload(); await unlock(page); await broker.connected(page);
  await page.getByRole('button', { name: '6 charts', exact: true }).click();
  await expect(page.locator('.chart-overlay')).toHaveCount(0);
  const closes = () => page.evaluate(() => (window as unknown as ObservedWindow).liveCharts.map(chart => (chart.panes()[0].getSeries()[0].dataByIndex(9_999) as CandlestickData)?.close));
  await expect.poll(closes).toEqual(Array(6).fill(101.2));
  await page.waitForTimeout(500);
  const cdp = await page.context().newCDPSession(page); await cdp.send('Performance.enable');
  const cpu = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration')!.value;
  await page.evaluate(() => { (window as unknown as ObservedWindow).chartWrites = { setData: 0, update: 0, milliseconds: 0 }; });
  const before = await cpu(), start = performance.now();
  for (let i = 0; i < 20; i++) {
    broker.tradePrice = 102 + Math.sin(i) * 2;
    await broker.advance(page, 1000);
    await expect.poll(closes).toEqual(Array(6).fill(broker.tradePrice));
    await page.waitForTimeout(250);
  }
  const writes = await page.evaluate(() => (window as unknown as ObservedWindow).chartWrites);
  console.log(JSON.stringify({ liveChartBenchmark: { ...writes, cpuMilliseconds: (await cpu() - before) * 1000, elapsedMilliseconds: performance.now() - start } }));
  expect(writes.setData).toBe(0);
  expect(writes.update).toBeGreaterThanOrEqual(20 * 6);
  expect(writes.update).toBeLessThanOrEqual(20 * 6 * 3);
  // Fresh quotes at an unchanged trade price must not recalculate or rewrite chart data.
  broker.bid += .01; broker.ask += .01; await broker.advance(page, 1000);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as ObservedWindow).chartWrites)).toEqual(writes);
  const live = await page.evaluate(() => (window as unknown as ObservedWindow).liveCharts.map(chart => chart.panes()[0].getSeries()[0].data().at(-1)));
  for (const candle of live) expect(candle).toMatchObject({ close: broker.tradePrice, high: 102 + Math.sin(14) * 2 });
  // Live candles extend the history without discarding the oldest loaded bar.
  broker.tradePrice = 105; await broker.advance(page, 300_000);
  await expect.poll(()=>page.evaluate(()=>(window as unknown as ObservedWindow).liveCharts.map(chart=>(chart.panes()[0].getSeries()[0].data().at(-1) as CandlestickData)?.close))).toEqual(Array(6).fill(105));
  const rolled = await page.evaluate(() => (window as unknown as ObservedWindow).liveCharts.map(chart => {
    const data = chart.panes()[0].getSeries()[0].data(); return { length: data.length, first: data[0].time, last: data.at(-1) };
  }));
  for (const chart of rolled) {
    expect(chart.length).toBe(10_001);
    expect(chart.first).toBe(Number(live[0]!.time) - 9_999 * 300);
    expect(chart.last).toMatchObject({ time: Number(live[0]!.time) + 300, open: 105, high: 105, low: 105, close: 105 });
  }
  expect(broker.errors).toEqual([]);
});
