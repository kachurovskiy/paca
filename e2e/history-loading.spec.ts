import { expect, test } from '@playwright/test';
import type { IChartApi, CandlestickData } from 'lightweight-charts';
import { BrokerFixture, unlock } from './support/broker';

type Observed=Window&{historyCharts:Record<string,IChartApi>};
test('earlier pages extend beyond 10,000 bars without moving the viewport or dropping live history',async({page})=>{
  test.setTimeout(60_000);
  const broker=new BrokerFixture();await broker.install(page);
  await page.route('**/node_modules/.vite/deps/lightweight-charts.js*',async route=>{
    const response=await route.fetch(),source=await response.text();
    expect(source).toContain('function createChart(container, options) {');
    await route.fulfill({response,body:source.replace('function createChart(container, options) {','function originalCreateChart(container, options) {')+`
      function createChart(container, options) {
        const chart=originalCreateChart(container,options);
        (window.historyCharts??={})[container.closest('[data-chart-id]').dataset.chartId]=chart;
        return chart;
      }`});
  });
  const end=Math.floor(broker.now/300_000)*300_000;
  const bars=Array.from({length:25_000},(_,i)=>({t:new Date(end-(24_999-i)*300_000).toISOString(),o:100,h:102,l:99,c:101,v:1000}));
  let olderRequests=0;
  await page.route('**/v2/stocks/*/bars?*',route=>{
    const query=new URL(route.request().url()).searchParams,start=Date.parse(query.get('start')!),end=Date.parse(query.get('end')??'9999-12-31');
    if(query.has('end'))olderRequests++;
    const available=bars.filter(b=>Date.parse(b.t)>=start&&Date.parse(b.t)<=end).reverse();
    const offset=Number(query.get('page_token')??0),limit=Number(query.get('limit')),page=available.slice(offset,offset+limit);
    return route.fulfill({json:{bars:page,next_page_token:offset+page.length<available.length?String(offset+page.length):null}});
  });
  await page.reload();await unlock(page);await broker.connected(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();await expect(page.locator('.chart-overlay')).toHaveCount(0);
  const state=()=>page.evaluate(()=>{
    const chart=(window as unknown as Observed).historyCharts?.['chart-1'];
    const data=chart?.panes()[0]?.getSeries()[0]?.data(),range=chart?.timeScale().getVisibleLogicalRange();
    if(!data?.length||!range)return null;
    const first=Number(data[0].time);return {count:data.length,first,from:first+range.from*300,to:first+range.to*300,last:data.at(-1) as CandlestickData};
  });
  const first=Date.parse(bars.at(-10_000)!.t)/1000;
  await expect.poll(state).toMatchObject({count:10_000,first});
  await page.locator('.sync-menu summary').click();await page.getByLabel('View range',{exact:true}).uncheck();await page.locator('.sync-menu summary').click();
  const range={from:200,to:300};
  await page.evaluate(range=>(window as unknown as Observed).historyCharts['chart-1'].timeScale().setVisibleLogicalRange(range),range);
  // The chart applies range changes on a later frame. Check the same timestamps after each prepend.
  const viewport={from:expect.closeTo(first+range.from*300,1),to:expect.closeTo(first+range.to*300,1)};
  const earlier=page.getByRole('button',{name:'Load older history for SPY',exact:true});
  await expect.poll(state).toMatchObject({count:10_000,...viewport});
  for(const count of [20_000,25_000]){
    await earlier.click();
    await expect.poll(state).toMatchObject({count,...viewport});
  }
  await earlier.click();
  await expect(earlier).toBeDisabled();
  expect(olderRequests).toBe(2);
  await page.getByRole('button',{name:'Fit loaded history for SPY',exact:true}).click();
  await expect.poll(async()=>{const fitted=await state();return fitted&&fitted.from<=fitted.first&&fitted.to>=Number(fitted.last.time);}).toBe(true);
  broker.tradePrice=105;await broker.advance(page,300_000);
  await expect.poll(state).toMatchObject({count:25_001,first:Date.parse(bars[0].t)/1000,last:{close:105}});
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});
