import { expect, test } from '@playwright/test';
import { chartLabels } from './support/chart-labels';
import { BrokerFixture, unlock } from './support/broker';

for (const standalone of [false,true]) test(`${standalone?'standalone':'development'} reference charts preserve stock settings and isolate data sources`,async({page},info)=>{
  test.setTimeout(60_000);
  const broker = new BrokerFixture();
  await broker.install(page,standalone);
  const days = Array.from({length:400},(_,i)=>new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10));
  let rateRequests = 0;
  await page.route('https://api.frankfurter.dev/**', route=>{
    const headers=route.request().headers();
    expect(headers['apca-api-key-id'] || headers['apca-api-secret-key'] || headers['authorization']).toBeUndefined();
    rateRequests++;
    const rows=days.flatMap((date,i)=>['CAD','CHF','EUR','GBP','JPY','SEK'].map((quote,j)=>({
      base:'USD',quote,date,rate:1+j+i/400+Math.sin(i/17)/10+Math.cos(i/3)/50,
    })));
    return route.fulfill({json:rows});
  });
  await page.route('https://data.financialresearch.gov/**',route=>route.fulfill({json:days.map((date,i)=>[date,1+i/100])}));
  await page.route('https://api.db.nomics.world/**',route=>route.fulfill({status:500,json:{}}));
  await page.route('**/v1beta1/indices/bars?*',route=>{
    const id = new URL(route.request().url()).searchParams.get('symbols');
    if(id==='VIX')return route.fulfill({status:403,json:{message:'subscription required'}});
    return route.fulfill({json:{bars:{SPX:days.map((_,i)=>({t:new Date(broker.now-i*300000).toISOString(),o:31,h:34,l:30,c:33}))}}});
  });
  await broker.connected(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  const add=page.getByLabel('Add ticker'), pane=page.locator('.chart-pane.active');
  const ticker=page.getByLabel('Chart ticker'), interval=page.getByLabel('Chart timeframe');
  const choose=async(symbol:string)=>{await ticker.fill(symbol);await ticker.press('Enter');};
  const side=page.getByRole('region',{name:'Reference data'});
  await add.fill('DXY, EURUSD, EUR/USD, US10Y, SPX, VIX');
  await add.press('Enter');
  const list=page.locator('.watchlist-items');
  await expect(list.getByRole('button',{name:/^EUR\/USD/})).toHaveCount(1);
  await expect(list.getByRole('button',{name:/^US10Y/})).toContainText('4.99%');
  const labels=await chartLabels(page);
  await list.getByRole('button',{name:/^DXY/}).click();
  await expect(pane.locator('.bar-count')).toHaveText('400 points');
  await expect(pane.locator('.chart-source')).toContainText('ESTIMATE');
  await expect(side).toContainText('six exchange rates');
  await expect(page.getByLabel('Chart type')).toHaveValue('Line');
  await expect(interval).toHaveValue('1Day');
  await expect(page.getByRole('region',{name:'Quick trade'})).toHaveCount(0);
  await page.keyboard.press('Alt+l');
  const compare=page.getByLabel('Compare symbol');
  await compare.fill('US10Y');await compare.press('Enter');
  await expect(page.getByLabel('Remove comparison')).toBeVisible();
  // A five-minute stock viewport must not leave the daily chart zoomed to one or two points.
  await expect.poll(()=>labels.evaluate(set=>[...set])).toEqual(expect.arrayContaining(['US10Y','Dec','2026']));
  await page.screenshot({path:info.outputPath('dxy.png')});
  await page.getByLabel('Remove comparison').click();
  await choose('eurusd');
  await expect(ticker).toHaveValue('EUR/USD');
  await expect(side).toContainText('Euro / US dollar');
  await expect(pane.locator('.bar-count')).toHaveText('400 points');
  await choose('VIX');
  await expect(pane.getByRole('alert')).toContainText('separate index data subscription for VIX');
  await choose('SPX');
  await expect(pane.locator('.bar-count')).toHaveText('400 bars');
  await expect(pane.locator('.chart-ohlc')).toContainText('33.00');
  await expect(interval).toHaveValue('5Min');
  await choose('M2');
  await expect(pane.getByRole('alert')).toContainText('Import the FRED M2SL CSV');
  await expect(interval).toHaveValue('1Month');
  await page.getByLabel('Import M2SL CSV').setInputFiles({
    name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('observation_date,M2SL\n2025-01-01,3\n2025-02-01,6\n'),
  });
  await expect(pane.locator('.chart-ohlc')).toContainText('6.0 bn USD');
  await expect(pane.getByRole('alert')).toHaveCount(0);
  await expect(side).toContainText('saved in this browser');
  await choose('SPY');
  await expect(page.getByLabel('Chart type')).toHaveValue('Candles');
  await expect(interval).toHaveValue('5Min');
  await expect(page.getByRole('region',{name:'Quick trade'})).toBeVisible();
  for (const symbol of ['M2','SPX','VIX','EUR/USD','DXY','US10Y']) expect(broker.subscribed(page,'trades')).not.toContain(symbol);
  expect(broker.requests.filter(url=>url.pathname.includes('/stocks/')).some(url=>/M2|SPX|VIX|EUR|DXY|US10Y/.test(decodeURIComponent(url.href)))).toBe(false);
  const before=rateRequests;
  await page.reload();await unlock(page);await broker.ready(page);
  await choose('M2');
  await expect(pane.locator('.chart-ohlc')).toContainText('6.0 bn USD');
  await choose('DXY');
  await expect(pane.locator('.bar-count')).toHaveText('400 points');
  expect(rateRequests).toBe(before);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});
