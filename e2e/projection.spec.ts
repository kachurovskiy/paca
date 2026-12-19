import { expect, test, type Page } from '@playwright/test';
import { BrokerFixture, PASSWORD, unlock } from './support/broker';
import { VaultCipher } from '../src/core/vault';
import type { Workspace } from '../src/charting/workspace';

const day = 86_400_000;
async function chartWithHistory(page: Page, standalone = false, intradayCount = 160) {
  const broker = new BrokerFixture();
  const dates: string[] = [];
  let daily = 0, calendars = 0;
  await broker.install(page, standalone);
  await page.route('**/v2/calendar?*', route => {
    calendars++;
    const start = Date.parse(new URL(route.request().url()).searchParams.get('start')!);
    dates.length = 0;
    for (let t = start; dates.length < 130; t += day) {
      const d = new Date(t);
      if (d.getUTCDay() % 6 !== 0) dates.push(d.toISOString().slice(0,10));
    }
    return route.fulfill({ json: dates.map(date => ({ date, open:'09:30', close:'16:00' })) });
  });
  await page.route('**/v2/stocks/*/bars?*', route => {
    const url = new URL(route.request().url());
    const dailyBars = url.searchParams.get('timeframe') === '1Day';
    if (dailyBars) daily++;
    const step = dailyBars ? day : 300_000;
    const count = dailyBars ? url.pathname.includes('/QQQ/') ? 60 : 2200 : intradayCount;
    const end = dailyBars ? Date.parse('2026-09-17T04:00:00Z') : Math.floor(broker.now / step) * step;
    const bars = Array.from({length: count}, (_, i) => {
      const k = i - count + 1;
      const c = 101.2 + Math.sin(k / 5) * 2 + Math.sin(k / 17) * 3 + Math.sin(k / 1.65) * .5 + Math.sin(k / 46) * 4;
      const o = c + Math.cos(k / 3) * .5;
      return { t:new Date(end + k * step).toISOString(), o,c,h:Math.max(o,c)+.3,l:Math.min(o,c)-.25,v:100+i%31 };
    });
    return route.fulfill({json:{ bars, next_page_token:null }});
  });
  await broker.connected(page);
  const chart = page.locator('[data-chart-id="chart-1"]');
  await expect(chart.locator('.bar-count')).toHaveText(intradayCount.toLocaleString('en-US') + ' bars');
  const toggle = page.getByRole('button', {name:'Projection', exact:true});
  const horizon = page.getByLabel('Projection horizon');
  const legend = chart.getByTitle('Projection details');
  const ink = () => chart.locator('.chart-canvas canvas').evaluateAll(elements => {
    let count = 0;
    for (const canvas of elements as HTMLCanvasElement[]) {
      if (!canvas.width || !canvas.height) continue;
      const {data} = canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height);
      for (let i=0;i<data.length;i+=4) if (data[i] === 112 && data[i+1] === 67 && data[i+2] === 202) count++;
    }
    return count > 10;
  });
  return {broker, chart, toggle, horizon, legend, ink, dates, requests:()=>({daily,calendars})};
}

test('projection extends only the chosen chart and is independent of candles, orders and replay', async ({page},info) => {
  const {broker, chart, toggle, horizon, legend, ink, requests} = await chartWithHistory(page, true);
  await expect(toggle).toHaveAttribute('aria-pressed','false');
  expect(requests()).toEqual({daily:0,calendars:0});
  await toggle.click();
  await expect(legend).toContainText('daily · 12 patterns');
  await expect.poll(ink).toBe(true);
  await page.screenshot({path:info.outputPath('projection-grid.png')});
  await expect(page.locator('.projection-legend')).toHaveCount(1);
  await expect(chart.locator('.bar-count')).toHaveText('160 bars');
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await horizon.selectOption('3M');
  await legend.click();
  const details = chart.getByRole('region',{name:'Projection details'});
  await expect(details).toContainText('63 daily steps');
  await expect(details).toContainText('Middle 50%');
  await page.screenshot({path:info.outputPath('projection-wide.png')});
  await chart.getByRole('button',{name:'Close projection details'}).click();
  const rect = (await chart.locator('.chart-canvas').boundingBox())!;
  await page.mouse.move(rect.x+(rect.width-70)*.85, rect.y+rect.height*.5);
  await expect(chart.locator('.chart-ohlc')).toContainText('Projection');
  const download=page.waitForEvent('download');
  await chart.getByRole('button',{name:'Save SPY chart'}).click();
  await (await download).saveAs(info.outputPath('projection-export.png'));
  broker.tradePrice=101.75;
  await broker.advance(page,300_000);
  await expect(chart.locator('.bar-count')).toHaveText('161 bars');
  await expect.poll(ink).toBe(true);
  expect(requests()).toEqual({daily:1,calendars:1});
  await chart.getByRole('button',{name:'Replay',exact:true}).click();
  await expect(legend).toContainText('Paused during replay');
  await expect.poll(ink).toBe(false);
  await chart.getByRole('button',{name:'Exit replay'}).click();
  await expect.poll(ink).toBe(true);
  await chart.getByRole('button',{name:'Hide projection'}).click();
  await expect(legend).toHaveCount(0);
  await expect.poll(ink).toBe(false);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

test('daily projection uses the chart history, remembers the horizon and handles short histories',async({page},info)=>{
  const {broker, chart, toggle, horizon, legend, ink, requests} = await chartWithHistory(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await page.getByRole('button',{name:'1D',exact:true}).click();
  await expect(chart.locator('.bar-count')).toHaveText('2,200 bars');
  await toggle.click();
  await expect.poll(ink).toBe(true);
  await horizon.selectOption('5D');
  await legend.click();
  await expect(chart.getByRole('region',{name:'Projection details'})).toContainText('Sep 24, 2026 · 5 daily steps');
  expect(requests()).toEqual({daily:1,calendars:1});
  await horizon.selectOption('6M');
  await expect(chart.getByRole('region',{name:'Projection details'})).toContainText('126 daily steps');
  await expect.poll(ink).toBe(true);
  const salt = await page.evaluate(() => JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher = await VaultCipher.derive(PASSWORD, Uint8Array.from(Buffer.from(salt, 'base64')));
  await expect.poll(async () => {
    const saved = await page.evaluate(() => localStorage.getItem('paca.vault.1.workspace'));
    return saved && (await cipher.open(JSON.parse(saved),'paca.vault.1.workspace') as Workspace).charts[0].projection;
  }).toBe('6M');
  await page.reload();await unlock(page);await broker.ready(page);
  await expect(horizon).toHaveValue('6M');
  await expect.poll(ink).toBe(true);
  await chart.screenshot({path:info.outputPath('projection-daily.png')});
  await page.setViewportSize({width:390,height:844});
  await chart.screenshot({path:info.outputPath('projection-mobile.png')});
  await page.getByLabel('Chart ticker',{exact:true}).fill('QQQ');
  await page.getByLabel('Chart ticker',{exact:true}).press('Enter');
  await expect(legend).toContainText('Need 462 daily bars');
  await expect.poll(ink).toBe(false);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

test('a calendar outage uses labeled weekday estimates and switching charts keeps projections local',async({page})=>{
  const {broker, chart, toggle, horizon, legend, ink} = await chartWithHistory(page);
  await page.route('**/v2/calendar?*',route => route.fulfill({json:[]}));
  await toggle.click();
  await expect(legend).toContainText('Est. dates');
  await horizon.selectOption('6M');
  await expect.poll(ink).toBe(true);
  await page.locator('[data-chart-id="chart-2"] .chart-symbol').click();
  await expect(toggle).toHaveAttribute('aria-pressed','false');
  await expect(horizon).toHaveCount(0);
  await chart.locator('.chart-symbol').click();
  await expect(horizon).toHaveValue('6M');
  await page.getByLabel('Chart type', {exact:true}).selectOption('Line');
  await expect.poll(ink).toBe(true);
  await toggle.click();
  await expect.poll(ink).toBe(false);
  await expect(chart.locator('.bar-count')).toHaveText('160 bars');
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

test('project from a past candle, compare outcomes, repick a start and return to the latest bar', async ({page},info) => {
  const {broker, chart, toggle, horizon, legend, ink, requests} = await chartWithHistory(page, true);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await page.getByRole('button',{name:'1D',exact:true}).click();
  const count = chart.locator('.bar-count');
  await expect(count).toHaveText('2,200 bars');
  const canvas = chart.locator('.chart-canvas');
  const box = (await canvas.boundingBox())!;
  await chart.getByRole('button',{name:'Fit loaded history for SPY'}).click();
  const position = {x:box.width*.42, y:box.height*.38};
  await canvas.click({button:'right',position:{x:box.width*.91,y:position.y}});
  await page.getByRole('menuitem',{name:'Project from here'}).click();
  await expect(toggle).toHaveAttribute('aria-pressed','true');
  await expect(legend).toContainText(/From .+21\/21 steps.+Actual/);
  const initial = await legend.innerText();
  await expect.poll(ink).toBe(true);
  await expect(count).toHaveText('2,200 bars');
  expect(requests().calendars).toBe(0);
  await chart.screenshot({path:info.outputPath('projection-from-history.png')});
  await legend.click();
  const details = chart.getByRole('region',{name:'Projection details'});
  await expect(details).toContainText('21 of 21 daily steps observed');
  await expect(details).toContainText('Inside middle 50%');
  await expect(details).toContainText(/Mean absolute error[\d.]+ pp/);
  await chart.screenshot({path:info.outputPath('projection-outcomes.png')});
  await details.getByRole('button',{name:'Previous start candle'}).click();
  await expect(legend).not.toHaveText(initial);
  await details.getByRole('button',{name:'Next start candle'}).click();
  await expect(legend).toHaveText(initial);
  await chart.getByRole('button',{name:'Close projection details'}).click();
  const pick = chart.getByRole('button',{name:'Pick candle'});
  await pick.click();
  await expect(chart.getByText('Select a past candle')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(legend).toHaveText(initial);
  await pick.click();
  await canvas.click({position});
  await expect(legend).toContainText(/From .+21\/21 steps/);
  await expect(legend).not.toHaveText(initial);
  await horizon.selectOption('6M');
  await expect(legend).toContainText(/From .+\d+\/126 steps/);
  await expect(legend).not.toContainText('126/126');
  await expect.poll(ink).toBe(true);
  await expect(count).toHaveText('2,200 bars');
  await chart.getByRole('button',{name:'From latest'}).click();
  await expect(legend).toContainText('Projection · daily');
  await expect(legend).not.toContainText('Actual');
  await expect.poll(ink).toBe(true);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

test('historical intraday projections align daily closes to existing candles and reset on timeframe changes', async ({page}, info) => {
  const {broker, chart, toggle, horizon, legend, ink} = await chartWithHistory(page, false, 4800);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await toggle.click();
  await horizon.selectOption('5D');
  await expect(legend).toContainText('daily');
  await chart.getByRole('button',{name:'Fit loaded history for SPY'}).click();
  await chart.getByRole('button',{name:'Pick candle'}).click();
  const canvas = chart.locator('.chart-canvas');
  const box = (await canvas.boundingBox())!;
  await canvas.click({position:{x:box.width*.35,y:box.height*.45}});
  await expect(legend).toContainText(/From .+5\/5 steps.+Actual/);
  await expect.poll(ink).toBe(true);
  await expect(chart.locator('.bar-count')).toHaveText('4,800 bars');
  await chart.screenshot({path:info.outputPath('projection-intraday-history.png')});
  await page.getByRole('button',{name:'1D',exact:true}).click();
  await expect(legend).toContainText('Projection · daily');
  await expect(chart.getByRole('button',{name:'From latest'})).toHaveCount(0);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});
