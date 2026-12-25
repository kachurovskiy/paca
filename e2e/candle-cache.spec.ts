import { expect, test, type Route } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';

test('regular-hours candles restore with their calendar after reload during a calendar outage',async({page})=>{
  const broker=new BrokerFixture();await broker.install(page);await broker.connected(page);
  const chart=page.locator('[data-chart-id="chart-1"]');
  await page.getByLabel('Ext',{exact:true}).uncheck();
  await expect(chart.locator('.bar-count')).toHaveText(/[1-9][\d,]* bars/);
  await broker.advance(page,2*3600_000);
  await page.route('**/v2/calendar?*',route=>route.fulfill({status:403,json:{message:'Calendar temporarily unavailable'}}));
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByLabel('Ext',{exact:true}).uncheck();
  await expect(chart.locator('.bar-count')).toHaveText(/[1-9][\d,]* bars/);
  await expect(chart.locator('.chart-error')).toContainText('Session calendar unavailable');
  await expect(chart.locator('.chart-ohlc')).toContainText('O ');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('standalone restores earlier candles before a refresh and clears just the requested ticker across intervals', async ({page}, info) => {
  test.setTimeout(60_000);
  const broker = new BrokerFixture();
  await broker.install(page, true);
  const end = broker.now, interval = 300_000;
  const candles = (count: number, step: number) => Array.from({length:count}, (_, i) => ({
    t:new Date(end - (count - i - 1) * step).toISOString(), o:100, h:102, l:99, c:101, v:1000
  }));
  const history = candles(12_050, interval), other = candles(120, interval), daily = candles(40, 86_400_000);
  const calls: {symbol:string; timeframe:string; start:number}[] = [];
  let hold = false, release: (() => Promise<void>) | undefined;
  await page.route('**/v2/stocks/*/bars?*', (route: Route) => {
    const url = new URL(route.request().url()), query = url.searchParams, symbol = url.pathname.split('/').at(-2)!;
    const timeframe = query.get('timeframe')!, start = Date.parse(query.get('start')!);
    const before = Date.parse(query.get('end') ?? '9999-12-31');
    const data = timeframe === '1Day' ? daily : symbol === 'SPY' ? history : other;
    const bars = data.filter(b => Date.parse(b.t) >= start && Date.parse(b.t) <= before)
      .slice(-Number(query.get('limit'))).reverse();
    calls.push({symbol,timeframe,start});
    const respond = () => route.fulfill({json:{bars,next_page_token:null}});
    if (hold && symbol === 'SPY') { release = respond; return; }
    return respond();
  });
  const spy = page.locator('[data-chart-id="chart-1"]'), qqq = page.locator('[data-chart-id="chart-2"]');
  const count = spy.locator('.bar-count'), timeframe = page.getByLabel('Chart timeframe');
  const latest = (symbol = 'SPY', interval = '5Min') => calls.filter(c => c.symbol === symbol && c.timeframe === interval).at(-1)?.start;
  await broker.connected(page);
  await expect(count).toHaveText(/10.000 bars/);
  const full = latest();
  await expect(qqq.locator('.bar-count')).toHaveText('120 bars');
  await timeframe.selectOption('1Day');
  await expect(count).toHaveText('40 bars');
  const fullDay = latest('SPY','1Day');
  await timeframe.selectOption('5Min');
  await expect(count).toHaveText(/10.000 bars/);
  await spy.getByRole('button',{name:'Load older history for SPY'}).click();
  await expect(count).toHaveText(/12.050 bars/);
  calls.length = 0;
  hold = true;
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(spy.getByRole('status')).toHaveText('Cached candles · updating…');
  await expect(count).toHaveText(/12.050 bars/);
  await expect.poll(() => latest()).toBe(end - interval);
  await expect.poll(() => latest('QQQ')).toBe(end - interval);
  await spy.screenshot({path:info.outputPath('cached-chart.png')});
  hold = false;
  await release!();
  await expect(spy.locator('.cached-candles')).toHaveCount(0);
  await expect(count).toHaveText(/12.050 bars/);
  const previous = calls.filter(c => c.symbol !== 'SPY');
  await spy.locator('.chart-canvas').click({button:'right',position:{x:170,y:100}});
  await page.getByRole('menuitem',{name:'Clear candle cache for SPY'}).click();
  await expect(page.locator('.workspace-notice')).toContainText('Cleared SPY candles for all intervals');
  await expect(count).toHaveText(/10.000 bars/);
  expect(latest()).toBe(full);
  expect(calls.filter(c => c.symbol !== 'SPY')).toEqual(previous);
  await timeframe.selectOption('1Day');
  await expect(count).toHaveText('40 bars');
  expect(latest('SPY','1Day')).toBe(fullDay);
  calls.length = 0;
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect.poll(() => latest('QQQ')).toBe(end - interval);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});
