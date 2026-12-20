import { expect, test, type Page } from '@playwright/test';
import type { IChartApi, CandlestickData } from 'lightweight-charts';
import type { Bar } from '../src/core/types';
import { BrokerFixture, unlock } from './support/broker';

type Observed=Window&{historyCharts:Record<string,IChartApi>};
async function setup(page:Page){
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
  return broker;
}

test('earlier pages extend beyond 10,000 bars without moving the viewport or dropping live history',async({page})=>{
  test.setTimeout(60_000);
  const broker=await setup(page);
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

test('a dense hourly chart retains all 20,000 candles and loads earlier sessions on pan and zoom',async({page},info)=>{
  test.setTimeout(60_000);
  const broker=await setup(page);
  const end=Math.floor(broker.now/3600000)*3600000;
  // 16 hourly bars on each weekday, with real gaps between sessions.
  const bars:Bar[]=[];
  for(let t=end;bars.length<35000;t-=3600000){
    const d=new Date(t);
    if(d.getUTCDay()%6===0 || d.getUTCHours()<8)continue;
    const i=bars.length,o=100+Math.cos(i/123)*2+Math.sin(i/50),c=o+Math.sin(i/5)*.4;
    bars.push({t:d.toISOString(),o,c,h:Math.max(o,c)+.2,l:Math.min(o,c)-.2,v:1000+i%51});
  }
  let requests=0, release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/v2/stocks/SPY/bars?*',async route=>{
    const params=new URL(route.request().url()).searchParams;
    if(params.get('timeframe')!=='1Hour')return route.fallback();
    const before=params.get('end')??'9999',after=params.get('start')!;
    if(params.has('end') && ++requests===2)await pending;
    return route.fulfill({json:{bars:bars.filter(b=>b.t<=before&&b.t>=after).slice(0,Number(params.get('limit'))),next_page_token:null}});
  });
  await page.reload();await unlock(page);await broker.connected(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await page.getByRole('button',{name:'1h',exact:true}).click();
  await expect(page.getByLabel('Ext',{exact:true})).toBeChecked();
  const count=page.locator('.bar-count');
  await expect(count).toHaveText(/10.000 bars/);
  const earlier=page.getByRole('button',{name:'Load older history for SPY'});
  await earlier.click();
  await expect(count).toHaveText(/20.000 bars/);
  await page.getByRole('button',{name:'Fit loaded history for SPY'}).click();
  const view=()=>page.evaluate(()=>{
    const api=(window as unknown as Observed).historyCharts['chart-1'];
    return api.timeScale().getVisibleLogicalRange();
  });
  await expect.poll(async()=> (await view())?.from).toBeLessThan(1);
  const box=(await page.locator('.chart-canvas').boundingBox())!;
  const y=box.y+box.height*.52;
  await page.mouse.move(box.x+box.width*.72,y);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.69,y,{steps:4});
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const cpu=async()=>(await cdp.send('Performance.getMetrics')).metrics.find(m=>m.name==='TaskDuration')!.value;
  const before=await cpu(),start=performance.now();
  await page.mouse.move(box.x+box.width*.56,y,{steps:48});await page.mouse.up();
  console.log({dragMs:performance.now()-start,cpuMs:1000*(await cpu()-before)});
  await expect.poll(async()=> (await view())?.from).toBeGreaterThan(1000);
  await expect(count).toHaveText(/20.000 bars/);
  expect(requests).toBe(1);
  await page.locator('.chart-canvas').screenshot({path:info.outputPath('20k.png')});
  // Check rendering work, not machine-dependent timing. Dense charts should redraw
  // roughly one group per pixel while retaining the original hourly prices.
  const paints=await page.evaluate(async()=>{
    const api=(window as unknown as Observed).historyCharts['chart-1'];
    const target=CanvasRenderingContext2D.prototype,fill=target.fillRect;
    let draws=0;
    target.fillRect=function(...args){draws++;return fill.call(this,...args);};
    api.timeScale().setVisibleLogicalRange({from:0,to:19999});
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    target.fillRect=fill;
    const series=api.panes()[0].getSeries()[0];
    return {draws,count:series.data().length,candle:series.dataByIndex(5001)};
  });
  expect(paints.draws).toBeGreaterThan(0);
  expect(paints.draws).toBeLessThan(40000);
  expect(paints.count).toBe(20000);
  const sample=bars[19999-5001];
  expect(paints.candle).toMatchObject({time:Date.parse(sample.t)/1000,high:sample.h,low:sample.l,close:sample.c});

  // Drag beyond the first visible session. A pending page must not interrupt
  // navigation or shift the plotted candles when it fills in overnight gaps.
  const position=async(from:number,to:number)=>{
    await page.evaluate(range=>(window as unknown as Observed).historyCharts['chart-1'].timeScale().setVisibleLogicalRange(range),{from,to});
    await expect.poll(view).toMatchObject({from:expect.closeTo(from,1),to:expect.closeTo(to,1)});
  };
  await position(35,235);
  await page.mouse.move(box.x+box.width*.3,y);await page.mouse.down();
  await page.mouse.move(box.x+box.width*.72,y,{steps:12});await page.mouse.up();
  await expect(earlier).toBeDisabled();
  await expect.poll(()=>requests).toBe(2);
  // Keep dragging while the response is pending. Preserve the final view.
  await page.mouse.move(box.x+box.width*.72,y);await page.mouse.down();
  await page.mouse.move(box.x+box.width*.78,y,{steps:5});await page.mouse.up();
  const dragged=(await view())!;
  expect(dragged.from).toBeLessThan(-25);
  release();
  await expect(count).toHaveText(/30.000 bars/);
  await expect.poll(view).toMatchObject({from:expect.closeTo(dragged.from+10000,1),to:expect.closeTo(dragged.to+10000,1)});
  await expect(earlier).toBeEnabled();

  // Zooming toward the start should load another page before the edge.
  await position(24,124);
  await page.mouse.move(box.x+box.width*.78,y);await page.mouse.wheel(0,120);
  await expect(count).toHaveText(/35.000 bars/);
  await expect(earlier).toBeEnabled();
  await position(24,124);
  await page.mouse.wheel(0,120);
  await expect(earlier).toHaveText('All available');
  await expect(earlier).toBeDisabled();
  expect(requests).toBe(3);
  expect(broker.errors).toEqual([]);
});
