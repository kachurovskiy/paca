import { expect, test } from '@playwright/test';
import type { IChartApi, UTCTimestamp } from 'lightweight-charts';
import { BrokerFixture, mockWeekdayCalendar, PASSWORD, unlock } from './support/broker';
import { VaultCipher } from '../src/core/vault';
import { initialWorkspace, type TrendlineAlert } from '../src/charting/workspace';

type Observed = Window & {alertChart: IChartApi; alertDashed: number; alertBell?: {x:number;y:number}; alertAnchor?: number[]; alertCaption?: {text: string; x: number; y: number}};

test('a dense hourly log alert shows a bell at its saved level without a duplicate trendline', async ({page}, info) => {
  const broker = new BrokerFixture(); broker.tradePrice = 450; broker.bid = 449.9; broker.ask = 450.1;
  await broker.install(page);
  await mockWeekdayCalendar(page);
  // Observe the real chart API and canvas geometry; do not replace their coordinate conversions.
  await page.route('**/node_modules/.vite/deps/lightweight-charts.js*', async route => {
    const response = await route.fetch(), source = await response.text();
    expect(source).toContain('function createChart(container, options) {');
    await route.fulfill({response, body: source.replace('function createChart(container, options) {', 'function originalCreateChart(container, options) {') + `
      function createChart(container, options) {
        const chart = originalCreateChart(container, options);
        if (container.closest('[data-chart-id="chart-1"]')) window.alertChart = chart;
        return chart;
      }`});
  });
  await page.addInitScript(() => {
    const target = window as unknown as Observed, proto = CanvasRenderingContext2D.prototype;
    const begin = proto.beginPath, move = proto.moveTo, line = proto.lineTo, stroke = proto.stroke, text = proto.fillText, rect=proto.roundRect;
    target.alertDashed=0;
    const paths = new WeakMap<CanvasRenderingContext2D, number[][]>();
    const chart = (ctx: CanvasRenderingContext2D) => !!ctx.canvas.closest('[data-chart-id="chart-1"] .chart-canvas');
    proto.beginPath = function() { paths.set(this, []); begin.call(this); };
    proto.moveTo = function(x, y) { paths.get(this)?.push([x, y]); move.call(this, x, y); };
    proto.stroke = function(path?: Path2D) {
      if (chart(this) && this.strokeStyle === '#7950c7' && this.getLineDash().join(',') === '6,4') target.alertDashed++;
      Reflect.apply(stroke, this, path ? [path] : []);
    };
    proto.roundRect=function(x,y,w,h,r){
      if(chart(this)&&this.strokeStyle==='#7950c7'&&w===20&&h===20)target.alertBell={x:x+10,y:y+10};
      rect.call(this,x,y,w,h,r);
    };
    proto.lineTo=function(x,y){
      const points=paths.get(this);
      if(chart(this)&&this.strokeStyle==='#7950c7'&&this.lineWidth===1&&points?.length===1)target.alertAnchor=points[0];
      points?.push([x,y]);line.call(this,x,y);
    };
    proto.fillText = function(value, x, y, maxWidth?) {
      if (chart(this) && value.startsWith('Alert 1h Log')) target.alertCaption = {text: value, x, y};
      text.call(this, value, x, y, maxWidth);
    };
  });
  const end = Math.floor(broker.now / 3600_000) * 3600_000;
  const bars = Array.from({length: 20_000}, (_, i) => {
    const o = 450 + 220 * Math.sin(i / 9000 * Math.PI) ** 2;
    return {t: new Date(end - (19_999 - i) * 3600_000).toISOString(), o, c: o + 1, h: o + 3, l: o - 3, v: 1000};
  });
  await page.route('**/v2/stocks/SMH/bars?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const selected = bars.filter(b => b.t >= params.get('start')! && b.t <= (params.get('end') ?? '9999'));
    return route.fulfill({json: {bars: selected.reverse().slice(0, Number(params.get('limit') ?? 10_000)), next_page_token: null}});
  });
  await broker.connected(page);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('paca.vault.1.workspace'))).not.toBeNull();
  const salt = await page.evaluate(() => JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher = await VaultCipher.derive(PASSWORD, Uint8Array.from(Buffer.from(salt, 'base64')));
  const workspace = initialWorkspace(['SMH']); workspace.count = 1;
  workspace.charts[0] = {...workspace.charts[0], timeframe: '1Hour', extended: false, scale: 'normal', indicators: []};
  const alert: TrendlineAlert = {id: 'dense-line', kind: 'trendline', symbol: 'SMH', direction: 'up', createdAt: new Date(broker.now).toISOString(), line: {
    timeframe: '1Hour', scale: 'log', extended: true, compare: '', future: [],
    points: [{time: Date.parse(bars[15_000].t) / 1000, price: 650}, {time: end / 1000, price: 429.18}],
  }};
  workspace.alerts = [alert];
  const sealed = await cipher.seal(workspace, 'paca.vault.1.workspace');
  await page.evaluate(value => localStorage.setItem('paca.vault.1.workspace', JSON.stringify(value)), sealed);
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(page.locator('.bar-count')).toHaveText(/10.000 bars/);
  await page.getByRole('button', {name: 'Load older history for SMH'}).click();
  await expect(page.locator('.bar-count')).toHaveText(/20.000 bars/);
  await page.getByLabel('Fit loaded history for SMH').click();
  for (const mode of ['normal', 'log']) {
    await page.getByLabel('Price scale', {exact: true}).selectOption(mode);
    const geometry = () => page.evaluate(async end => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const observed = window as unknown as Observed;
      const chart = observed.alertChart, series = chart.panes()[0].getSeries()[0];
      return {bell:observed.alertBell,anchor:observed.alertAnchor,dashed:observed.alertDashed,caption:observed.alertCaption,
        expectedX: chart.timeScale().timeToCoordinate(end as UTCTimestamp), expectedY: series.priceToCoordinate(429.18),width:chart.paneSize().width};
    }, end / 1000);
    await expect.poll(async () => (await geometry()).bell).toBeDefined();
    const result = await geometry();
    expect(result.dashed).toBe(0);
    expect(result.anchor![0]).toBeCloseTo(result.expectedX!, 3);expect(result.anchor![1]).toBeCloseTo(result.expectedY!, 3);
    expect(result.bell!.x).toBeCloseTo(Math.min(result.width-14,result.expectedX!+14),3);expect(result.bell!.y).toBeCloseTo(result.expectedY!,3);
    const box=(await page.locator('.chart-canvas').boundingBox())!;
    await page.mouse.move(box.x+2,box.y+2);
    await page.evaluate(()=>{(window as unknown as Observed).alertCaption=undefined;});
    await page.screenshot({path: info.outputPath(`hourly-log-alert-${mode}.png`)});
    expect((await geometry()).caption).toBeUndefined();
    await page.mouse.move(box.x+result.bell!.x,box.y+result.bell!.y);
    await expect.poll(async () => (await geometry()).caption?.text).toBe('Alert 1h Log ↑ $429.18 · Ext on');
    await page.screenshot({path: info.outputPath(`hourly-log-alert-${mode}-hover.png`)});
  }
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});
