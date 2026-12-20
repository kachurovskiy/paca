import { expect, test } from '@playwright/test';
import { BrokerFixture } from './support/broker';

test.use({ timezoneId: 'America/New_York' });

function fill(id: string, date: string, side: 'buy' | 'sell', price: number, qty = 1, symbol = 'SPY', time = '14:00') {
  return { activity_type: 'FILL', type: 'fill', id, order_id: id, symbol, side, qty: String(qty),
    price: String(price), transaction_time: date + 'T' + time + ':00Z' };
}

for (const standalone of [false, true]) test((standalone ? 'standalone' : 'development') +
  ' History groups closed trades and partial exits locally without refetching fills', async ({ page }) => {
  const broker = new BrokerFixture();
  broker.activities = [
    fill('open', '2026-03-27', 'buy', 100, 2),
    fill('partial', '2026-03-30', 'sell', 120),
    fill('close', '2026-03-31', 'sell', 90),
    fill('short', '2026-03-31', 'sell', 100, 1, 'AMD'),
    fill('cover', '2026-04-01', 'buy', 104, 1, 'AMD'),
    fill('flat-open', '2026-04-01', 'buy', 110),
    fill('flat-close', '2026-04-01', 'sell', 110, 1, 'SPY', '15:00'),
    fill('second-short', '2026-04-02', 'sell', 105, 2, 'AMD'),
    fill('partial-cover', '2026-04-06', 'buy', 95, 1, 'AMD'),
  ];
  await broker.install(page, standalone);
  await broker.connected(page);
  await page.getByRole('link', { name: 'history', exact: true }).click();
  const total = page.locator('.outcome-stats dd');
  await expect(total).toHaveText(['33.33%', '3', '+$16.00', '+$2.00', '2.50', '+$20.00', '-$10.00']);
  const chart = page.getByRole('slider', { name: 'Inspect period' });
  const detail = page.getByRole('group', { name: 'Period details' });
  const period = (name: string) => page.getByRole('group', { name: 'History aggregation' }).getByRole('button', { name });
  const bars = page.locator('.outcome-bar');
  await expect(period('Daily')).toHaveAttribute('aria-pressed', 'true');
  await expect(bars).toHaveCount(4);
  await expect(chart).toHaveAttribute('aria-valuetext', /Apr 6, 2026, win rate —, 0 closed/);
  await chart.press('ArrowLeft');
  await expect(detail).toContainText('Win rate 0%');
  await expect(detail).toContainText('2 closed · 0W / 1L / 1 flat');
  await expect(detail).toContainText('Realized -$4.00');
  await chart.press('Home');
  await expect(detail).toContainText('Mar 30, 2026');
  await expect(detail).toContainText('Win rate —');
  await page.getByRole('button', { name: 'Next period' }).click();
  await expect(detail).toContainText('Win rate 100%');
  await expect(detail).toContainText('Realized -$10.00');
  await expect(detail).toContainText('Avg. trade +$10.00');
  await period('Weekly').click();
  await expect(bars).toHaveCount(2);
  await page.getByRole('button', { name: 'Previous period' }).click();
  await expect(detail).toContainText('Week of Mar 30, 2026');
  await expect(detail).toContainText('Win rate 33.33%');
  await expect(detail).toContainText('Realized +$6.00');
  const metric = page.getByLabel('Comparison statistic');
  await metric.selectOption('profitFactor');
  await expect(bars).toHaveCount(1);
  await expect(detail).toContainText('Profit factor 2.50');
  await period('Monthly').click();
  await expect(detail).toContainText('Apr 2026');
  await expect(detail).toContainText('Profit factor 0.00');
  await metric.selectOption('averageTrade');
  await expect(bars).toHaveCount(2);
  await period('Quarterly').click();
  await expect(detail).toContainText('Q2 2026');
  await metric.selectOption('closedTrades');
  await period('Yearly').click();
  await expect(bars).toHaveCount(1);
  await expect(detail).toContainText('3 closed · 1W / 1L / 1 flat');
  await expect(page.getByRole('region', {name:'Ticker results table'}).getByRole('row').filter({hasText:'SPY'})).toContainText('50%');
  const requests = () => broker.requests.filter(url => url.pathname.endsWith('/activities/FILL'));
  expect(requests()).toHaveLength(1);
  await page.getByRole('button', { name: 'Refresh history' }).click();
  await expect(page.locator('.history-sync')).toContainText('0 new · 1 page');
  await expect(chart).toBeVisible();
  await expect(detail).toContainText('3 closed · 1W / 1L / 1 flat');
  expect(requests()).toHaveLength(2);
  expect(requests()[1].searchParams.get('direction')).toBe('asc');
  expect(requests()[1].searchParams.get('page_token')).toBe('partial-cover');
  broker.badHistory = true;
  await page.getByRole('button', { name: 'Refresh history' }).click();
  await expect(page.getByRole('alert')).toContainText('incomplete');
  await expect(chart).toBeVisible();
  await expect(total).toHaveText(['33.33%', '3', '+$16.00', '+$2.00', '2.50', '+$20.00', '-$10.00']);
  await expect(page.locator('.history-sync')).toContainText('9 fills saved');
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

for (const standalone of [false,true]) test((standalone ? 'standalone' : 'development') +
  ' trade analysis scores the full import, filters trades locally and refreshes with new closes', async ({page},info) => {
  const broker = new BrokerFixture();
  const addDay = (i:number) => {
    const date = new Date(Date.UTC(2026,5,1+i+Math.floor(i/5)*2)).toISOString().slice(0,10);
    for(const [j,hour] of ['12','14','19'].entries()){
      const id = date+'-'+j, symbol = ['SPY','QQQ','SPY'][j];
      const result = i===0 ? 50 : (i+j)%4<=j ? 10 : -8;
      broker.activities.push(fill(id+'a',date,'buy',100,10,symbol,hour+':00'),
        fill(id+'b',date,'sell',100+result,10,symbol,hour+':20'));
    }
  };
  for(let i=0;i<35;i++)addDay(i);
  await broker.install(page, standalone);
  await broker.connected(page);
  await page.getByRole('link',{name:'history',exact:true}).click();
  const panel = page.getByRole('region',{name:'Trade analysis',exact:true});
  const rows = page.getByRole('region',{name:'Trades table',exact:true});
  const stats = panel.locator('.review-stats dd').first();
  const sample = panel.getByLabel('Trade sample',{exact:true});
  const property = panel.getByLabel('Trade property');
  const reads = ()=>broker.requests.filter(url=>url.pathname.endsWith('/activities/FILL')).length;
  await expect(stats).toContainText('/ 105');
  await expect(panel).toContainText('84 tested trades');
  await expect(panel.getByRole('region',{name:'Win prediction scores'}).locator('tbody tr')).toHaveCount(8);
  expect(reads()).toBe(3);
  await panel.screenshot({path:info.outputPath('entry-analysis.png')});
  await panel.getByRole('button',{name:'14:00–20:00 vs rest'}).click();
  await expect(property).toHaveValue('afternoon');
  await panel.getByRole('button',{name:'14:00–20:00',exact:true}).click();
  await expect(rows.locator('tbody tr')).toHaveCount(35);
  await rows.getByRole('button',{name:/14:00–20:00/}).first().click();
  await expect(rows.locator('.trade-traits')).toContainText('Previous exit');
  await expect(rows.locator('.trade-traits')).toContainText('Holding time');
  await page.getByRole('button',{name:'Clear group'}).click();
  await sample.selectOption('recent');
  await expect(stats).toContainText('/ 100');
  await sample.selectOption('before');
  await panel.getByLabel('Sample split date').fill('2026-06-15');
  await expect(stats).toContainText('/ 30');
  await panel.getByRole('checkbox',{name:/Exclude best exit day/}).check();
  await expect(stats).toContainText('/ 27');
  await sample.selectOption('since');
  await expect(stats).toContainText('/ 72');
  await panel.getByRole('checkbox',{name:/Exclude best exit day/}).uncheck();
  await expect(stats).toContainText('/ 75');
  await property.selectOption('duration');
  await expect(panel).toContainText('Descriptive only');
  await page.getByRole('button',{name:'Show all trades'}).click();
  await expect(stats).toContainText('/ 105');
  expect(reads()).toBe(3);
  addDay(35);
  await page.getByRole('button',{name:'Refresh history'}).click();
  await expect(stats).toContainText('/ 108');
  await expect(property).toHaveValue('duration');
  expect(reads()).toBe(4);
  await property.selectOption('window');
  await page.setViewportSize({width:390,height:900});
  await panel.screenshot({path:info.outputPath('entry-analysis-mobile.png')});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

test('History plots and period inspection fit a phone and desktop', async ({ page }, info) => {
  const broker = new BrokerFixture();
  const results = [[12,-7],[6,9,-2],[18,-9,-11],[-3,14,9],[22,14],[1,8,-17],[-12,-7],
    [-13,12],[23,14,-4],[11,4,0],[22,5],[-5,6,-3],[9,-4,5],[21,12],[10,-3],[13,15,-9]];
  let day = Date.UTC(2026, 7, 17);
  for (const trades of results) {
    const date = new Date(day).toISOString().slice(0, 10);
    for (const [i, pl] of trades.entries()) {
      const symbol = ['SPY', 'AMD', 'MSFT'][i];
      broker.activities.push(fill(date+symbol+'entry', date, 'buy', 100, 10, symbol),
        fill(date+symbol+'exit', date, 'sell', 100+pl, 10, symbol, '18:30'));
    }
    day += (new Date(day).getUTCDay() === 5 ? 3 : 1) * 86_400_000;
  }
  await broker.install(page, true);
  await broker.connected(page);
  await page.getByRole('link', {name:'history',exact:true}).click();
  const chart = page.getByRole('slider', {name:'Inspect period'});
  await expect(chart).toHaveAttribute('aria-valuemax', '16');
  const plots = page.locator('.outcome-plot svg');
  const comparison = page.getByLabel('Comparison statistic');
  const checkLayout = async () => {
    await expect(plots).toHaveCount(2);
    const [top, selector, bottom] = await Promise.all([plots.first(), comparison, plots.last()].map(item => item.boundingBox()));
    expect(top!.y + top!.height).toBeLessThan(selector!.y);
    expect(selector!.y + selector!.height).toBeLessThan(bottom!.y);
    expect(top!.x).toBeCloseTo(bottom!.x);
    expect(top!.width).toBeCloseTo(bottom!.width);
  };
  await checkLayout();
  const box = (await chart.boundingBox())!;
  await page.mouse.move(box.x + 80, box.y + 55);
  await expect(chart).toHaveAttribute('aria-valuenow','1');
  await page.screenshot({path:info.outputPath('history-desktop.png')});
  await page.locator('.outcome-bar').last().hover();
  await expect(chart).toHaveAttribute('aria-valuenow','16');
  await expect(plots).toHaveText([/Sep 7, 2026/, /Sep 7, 2026/]);
  await page.setViewportSize({width:390,height:900});
  await chart.press('Home');
  await chart.press('End');
  await page.locator('.outcome-plot').scrollIntoViewIfNeeded();
  await checkLayout();
  await expect(chart).toHaveAttribute('aria-valuenow','16');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({path:info.outputPath('history-mobile.png')});
  expect(broker.errors).toEqual([]);
});

test('a partial import shows matched exits without inventing closed outcomes or shorts', async ({page}) => {
  const broker = new BrokerFixture();
  await broker.install(page);
  const firstPage = [
    fill('open', '2026-03-27', 'buy', 100, 2),
    fill('partial', '2026-03-30', 'sell', 120),
    fill('unmatched', '2026-03-27', 'sell', 100, 2, 'AMD'),
    fill('cover', '2026-03-30', 'buy', 50, 2, 'AMD'),
    ...Array.from({ length: 96 }, (_, i) => fill('opt' + i, '2026-03-27', 'buy', 1, 1, 'SPY260918C00600000')),
  ];
  await page.route('**/v2/account/activities/FILL?*', route => {
    const next = new URL(route.request().url()).searchParams.has('page_token');
    return route.fulfill({ json: next ? [{ id: 'invalid' }] : firstPage });
  });
  await broker.connected(page);
  await page.getByRole('link', {name:'history',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('incomplete');
  await expect(page.locator('.history-note')).toContainText('Matched long fills only');
  await expect(page.getByRole('region',{name:'Trade analysis',exact:true})).toHaveCount(0);
  await expect(page.locator('.history-note')).toContainText('1 unmatched sell and 96 option fills');
  await expect(page.locator('.outcome-stats dd')).toHaveText(['—', '0', '+$20.00', '—', '—', '+$20.00', '+$20.00']);
  await expect(page.locator('.win-rate-series')).toHaveAttribute('d','');
  await expect(page.locator('.outcome-bar')).toHaveCount(1);
  await page.getByLabel('Comparison statistic').selectOption('profitFactor');
  await expect(page.locator('.outcome-bar')).toHaveCount(0);
  await expect(page.locator('.outcome-plot')).toContainText('No losing trades');
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

test('a completed empty History waits for the first matched exit', async ({ page }) => {
  const broker = new BrokerFixture();
  await broker.install(page);
  await broker.connected(page);
  await page.getByRole('link', { name: 'history', exact: true }).click();
  await expect(page.locator('.history-sync')).toContainText('0 fills saved');
  await expect(page.getByText(/Win rate and realized results will appear/)).toBeVisible();
  await expect(page.getByRole('slider', { name: 'Inspect period' })).toHaveCount(0);
});

test('Minimum trades filters only ticker results and counts open and closed trades once', async ({ page }, info) => {
  const broker = new BrokerFixture();
  const symbols = ['AAPL', 'MSFT', 'AMD', 'SPY'];
  for (let day = 0; day < symbols.length; day++) {
    const date = '2026-03-0' + (day + 2);
    for (const symbol of symbols.slice(day)) {
      broker.activities.push(fill(symbol + day + 'entry', date, 'buy', 100, 1, symbol));
      if (day < 3) broker.activities.push(fill(symbol + day + 'exit', date, 'sell', 102, 1, symbol, '15:00'));
    }
  }
  await broker.install(page, true);
  await broker.connected(page);
  await page.getByRole('link', { name: 'history', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Ticker results', exact: true });
  const minimum = panel.getByRole('spinbutton', { name: 'Minimum trades' });
  const tickers = panel.locator('tbody strong');
  const all = panel.getByRole('button', { name: 'Show all' });
  await expect(tickers).toHaveText(['AMD', 'SPY', 'MSFT', 'AAPL']);
  const totals = page.locator('.outcome-stats dd');
  const original = await totals.allTextContents();
  await minimum.fill('4');
  await expect(tickers).toHaveText(['SPY']);
  await expect(panel.getByRole('status')).toHaveText('1 of 4 tickers');
  await expect(panel.locator('tbody td').nth(1)).toHaveText('4');
  await expect(panel.locator('tbody td').nth(2)).toHaveText('3 / 1');
  await expect(page.getByRole('region', { name: 'Trades table' }).locator('tbody tr')).toHaveCount(10);
  await expect(totals).toHaveText(original);
  await panel.screenshot({ path: info.outputPath('ticker-filter.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.screenshot({ path: info.outputPath('ticker-filter-mobile.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await minimum.fill('5');
  await expect(panel.getByText(/No tickers meet this minimum/)).toBeVisible();
  await minimum.fill('3');
  await expect(tickers).toHaveText(['AMD', 'SPY']);
  await minimum.clear();
  await expect(tickers).toHaveCount(4);
  await minimum.fill('4');
  expect(broker.requests.filter(url => url.pathname.endsWith('/activities/FILL'))).toHaveLength(1);

  broker.activities.push(fill('fourth-entry', '2026-03-06', 'buy', 100, 1, 'AMD'));
  await page.getByRole('button', { name: 'Refresh history' }).click();
  await expect(tickers).toHaveText(['AMD', 'SPY']);
  await expect(minimum).toHaveValue('4');
  await all.click();
  await expect(minimum).toHaveValue('');
  await expect(tickers).toHaveCount(4);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});
