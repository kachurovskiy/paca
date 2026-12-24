import { expect, test, type Page } from '@playwright/test';
import { calendarTimeToUtc, nextDate } from '../src/core/exchange-session';
import type { CandlestickData, IChartApi, UTCTimestamp } from 'lightweight-charts';
import { BrokerFixture, unlock } from './support/broker';

type ChartWindow = Window & { __pacaChartTest: Record<string,IChartApi> };

async function setup(page:Page,historyCount?:number){
  const broker=new BrokerFixture();await broker.install(page);
  // Observe actual library ranges without adding test hooks to the shipped application.
  // Interactions below still use real wheel/pointer events and the actual canvas renderer.
  await page.route('**/node_modules/.vite/deps/lightweight-charts.js*',async route=>{
    // The local dev server can reset an idle connection during a page reload.
    const response=await route.fetch({maxRetries:1}),source=await response.text();
    expect(source).toContain('function createChart(container, options) {');
    await route.fulfill({response,body:source.replace('function createChart(container, options) {','function observedCreateChart(container, options) {')+`
      function createChart(container, options) {
        const chart = observedCreateChart(container, options);
        const id = container.closest('[data-chart-id]').dataset.chartId;
        (window.__pacaChartTest ??= {})[id] = chart;
        const remove = chart.remove.bind(chart);
        chart.remove = () => { if (window.__pacaChartTest[id] === chart) delete window.__pacaChartTest[id]; remove(); };
        return chart;
      }`});
  });
  await page.route('**/v2/stocks/*/bars?*',route=>{
    const url=new URL(route.request().url()),tf=url.searchParams.get('timeframe')!,step=parseInt(tf)*(tf.endsWith('Day')?86400:tf.endsWith('Hour')?3600:60);
    const count=historyCount??(url.pathname.includes('/QQQ/')?600:800),end=Math.floor(broker.now/1000/step)*step;
    return route.fulfill({json:{bars:Array.from({length:count},(_,i)=>{
      const t=end-(count-1-i)*step,o=100+Math.sin(t/1800)*2,c=o+Math.sin(t/300)*.5;
      return {t:new Date(t*1000).toISOString(),o,c,h:Math.max(o,c)+.25,l:Math.min(o,c)-.25,v:1000+i};
    }),next_page_token:null}});
  });
  await page.reload();await unlock(page);await broker.connected(page);
  await page.getByRole('button',{name:'6 charts',exact:true}).click();await expect(page.locator('.chart-overlay')).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>Object.keys((window as unknown as ChartWindow).__pacaChartTest??{}).length)).toBe(6);
  return broker;
}
const ranges=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.entries((window as unknown as ChartWindow).__pacaChartTest).map(([id,chart])=>{
  // This fixture has evenly spaced bars. Include whitespace that getVisibleRange intentionally clips.
  const range=chart.timeScale().getVisibleLogicalRange(),data=chart.panes()[0].getSeries()[0].data();
  const first=Number(data[0]?.time),step=Number(data[1]?.time)-first;
  return [id,range&&data.length>1?{from:first+range.from*step,to:first+range.to*step}:null];
})));
async function aligned(page:Page,tolerance=0){
  await expect.poll(async()=>{const values=Object.values(await ranges(page));if(values.length!==6||values.some(v=>!v))return Infinity;
    const first=values[0]!;return Math.max(...values.map(v=>Math.max(Math.abs(v!.from-first.from),Math.abs(v!.to-first.to))));
  }).toBeLessThanOrEqual(tolerance);
}
async function pan(page:Page,id:string){
  const box=(await page.locator(`[data-chart-id="${id}"] .chart-canvas`).boundingBox())!;
  await page.mouse.move(box.x+box.width*.35,box.y+box.height*.4);await page.mouse.down();
  await page.mouse.move(box.x+box.width*.75,box.y+box.height*.4,{steps:8});await page.mouse.up();
}

for(const {label,months,step} of [{label:'1D',months:12,step:86400},{label:'1h',months:3,step:3600}])
test(`${label} defaults to ${months} calendar months on selection and reload`,async({page})=>{
  const broker=await setup(page,10_000);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await page.getByRole('button',{name:label,exact:true}).click();
  const span=()=>page.evaluate(()=>{
    const chart=(window as unknown as ChartWindow).__pacaChartTest['chart-1'];
    const range=chart?.timeScale().getVisibleRange();
    return range?{from:Number(range.from),to:Number(range.to)}:null;
  });
  const check=async()=>{
    await expect.poll(async()=>{
      const range=await span();if(!range)return Infinity;
      const start=new Date(range.to*1000);start.setUTCMonth(start.getUTCMonth()-months);
      return Math.abs(range.from-start.getTime()/1000);
    }).toBeLessThanOrEqual(step);
  };
  await check();
  if(step===3600){
    await page.getByLabel('Ext',{exact:true}).uncheck();await check();
    await page.getByLabel('Ext',{exact:true}).check();await check();
  }
  await page.waitForTimeout(500);await page.reload();await unlock(page);await broker.ready(page);
  await expect(page.getByRole('button',{name:label,exact:true})).toHaveAttribute('aria-pressed','true');
  await check();
  await pan(page,'chart-1');await page.waitForTimeout(600);
  const panned=await span();broker.tradePrice=103;await broker.advance(page,1000);
  await expect(page.locator('.watchlist-items button[title="SPY"] > span').first()).toHaveText('103');
  // Stock daily bars refresh from history; hourly candles also consume live trades.
  if(step<86400)await expect.poll(()=>page.evaluate(()=>{
    const data=(window as unknown as ChartWindow).__pacaChartTest['chart-1'].panes()[0].getSeries()[0].data();
    return (data.at(-1) as CandlestickData).close;
  })).toBe(103);
  expect(await span()).toEqual(panned);
  expect(broker.errors).toEqual([]);
});

for(const sync of [true,false])test(`switching from hourly to minute intervals refits both axes with view sync ${sync?'on':'off'}`,async({page})=>{
  const broker=await setup(page);
  if(!sync){
    await page.locator('.sync-menu summary').click();await page.getByLabel('View range',{exact:true}).uncheck();await page.locator('.sync-menu summary').click();
  }
  const chart=page.locator('[data-chart-id="chart-2"]');
  await chart.locator('.chart-symbol').click();
  await page.getByLabel('Price scale',{exact:true}).selectOption('log');
  await page.getByRole('button',{name:'1h',exact:true}).click();
  const view=()=>page.evaluate(()=>{
    const chart=(window as unknown as ChartWindow).__pacaChartTest['chart-2'];
    const data=chart.panes()[0].getSeries()[0].data(),range=chart.timeScale().getVisibleLogicalRange();
    return {step:Number(data[1]?.time)-Number(data[0]?.time),bars:range?range.to-range.from:0,
      offset:chart.timeScale().scrollPosition(),auto:chart.priceScale('right').options().autoScale};
  });
  await expect.poll(view).toMatchObject({step:3600});
  await expect.poll(async()=>(await view()).bars).toBeGreaterThan(500);
  if(sync)await aligned(page,.01);
  const other=(await ranges(page))['chart-1'];
  // Returning to 5m also exercises cached candles followed by a fresh response.
  for(const [label,step] of [['15m',900],['5m',300],['1m',60]] as const){
    // Both a manually panned price scale and a wide time window should reset.
    const box=(await chart.locator('.chart-canvas').boundingBox())!;
    const x=box.x+box.width*.4,y=box.y+box.height*.5;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+30,y-50,{steps:10});await page.mouse.up();
    await expect.poll(view).toMatchObject({auto:false});
    await page.getByRole('button',{name:label,exact:true}).click();
    await expect.poll(view).toMatchObject({step,auto:true});
    // About 100 recent candles, with a small right margin, on every minute interval.
    await expect.poll(async()=>(await view()).bars).toBeCloseTo(104,1);
    await expect.poll(async()=>(await view()).offset).toBeCloseTo(5,1);
    if(sync)await aligned(page,.01);else expect((await ranges(page))['chart-1']).toEqual(other);
  }
  expect(broker.errors).toEqual([]);
});

for(const {sync,historyCount} of [{sync:true},{sync:true,historyCount:10_000},{sync:false,historyCount:10_000}])test(`dragged right margin survives live candles with ${sync?'linked charts':'sync off'}${historyCount?' at the history limit':''}`,async({page})=>{
  const broker=await setup(page,historyCount);await aligned(page,.01);
  if(!sync){
    await page.locator('.sync-menu summary').click();await page.getByLabel('View range',{exact:true}).uncheck();await page.locator('.sync-menu summary').click();
  }
  const state=()=>page.evaluate(()=>{
    const chart=(window as unknown as ChartWindow).__pacaChartTest['chart-2'],data=chart.panes()[0].getSeries()[0].data();
    return {offset:chart.timeScale().scrollPosition(),count:data.length,last:data.at(-1) as CandlestickData};
  });
  const fixed=(await ranges(page))['chart-1'];
  const box=(await page.locator('[data-chart-id="chart-2"] .chart-canvas').boundingBox())!;
  await page.mouse.move(box.x+box.width*.65,box.y+box.height*.4);await page.mouse.down();
  await page.mouse.move(box.x+box.width*.35,box.y+box.height*.4,{steps:8});await page.mouse.up();
  await page.waitForTimeout(600);
  const dragged=await state();expect(dragged.offset).toBeGreaterThan(10);
  if(sync)await aligned(page,.01);else expect((await ranges(page))['chart-1']).toEqual(fixed);

  broker.tradePrice=102;await broker.advance(page,1000);
  await expect.poll(async()=>(await state()).last.close).toBe(102);
  // Allow any unwanted scroll-to-real-time animation to finish before checking the margin.
  await page.waitForTimeout(600);
  expect((await state()).offset).toBeCloseTo(dragged.offset,2);
  expect((await state()).last.time).toBe(dragged.last.time);
  if(sync)await aligned(page,.01);

  broker.tradePrice=103;await broker.advance(page,300_000);
  await expect.poll(async()=>(await state()).last.close).toBe(103);
  await page.waitForTimeout(600);
  const appended=await state();
  expect(appended.offset).toBeCloseTo(dragged.offset,2);
  expect(appended.last.time).toBe(Number(dragged.last.time)+300);
  expect(appended.count).toBe(dragged.count+1);
  if(sync)await aligned(page,.01);

  await page.locator('[data-chart-id="chart-2"]').getByRole('button',{name:'Latest',exact:true}).click();
  await page.waitForTimeout(100);broker.tradePrice=104;await broker.advance(page,1000);
  await expect.poll(async()=>(await state()).last.close).toBe(104);
  await expect.poll(async()=>(await state()).offset).toBeCloseTo(5,2);
  if(sync)await aligned(page,.01);
  expect(broker.errors).toEqual([]);
});

test('zoom, pan and Latest link all six timelines by default, including different history lengths',async({page},info)=>{
  const broker=await setup(page);await aligned(page,.01);
  await page.locator('.sync-menu summary').click();await expect(page.getByLabel('View range',{exact:true})).toBeChecked();await page.locator('.sync-menu summary').click();
  const before=(await ranges(page))['chart-1']!;
  const box=(await page.locator('[data-chart-id="chart-1"] .chart-canvas').boundingBox())!;
  await page.mouse.move(box.x+box.width*.5,box.y+box.height*.4);await page.mouse.wheel(0,-240);
  await expect.poll(async()=>{const r=(await ranges(page))['chart-1']!;return r.to-r.from;}).toBeLessThan(before.to-before.from);
  await aligned(page,.01);
  const zoomed=(await ranges(page))['chart-2']!;await pan(page,'chart-2');
  await expect.poll(async()=>(await ranges(page))['chart-2']!.to).toBeLessThan(zoomed.to);
  await aligned(page,.01);
  await page.screenshot({path:info.outputPath('linked-views.png'),fullPage:true});
  broker.tradePrice=102;await broker.advance(page,1000);await aligned(page,.01);
  const panned=(await ranges(page))['chart-2']!;
  await page.locator('[data-chart-id="chart-4"]').getByRole('button',{name:'Latest',exact:true}).click();
  await expect.poll(async()=>(await ranges(page))['chart-4']!.to).toBeGreaterThan(panned.to);await aligned(page,.01);
  expect(broker.errors).toEqual([]);
});

test('different timeframes, maximize/restore and opting out retain predictable views',async({page})=>{
  const broker=await setup(page);await aligned(page,.01);
  await page.locator('[data-chart-id="chart-2"] .chart-symbol').click();await page.getByRole('button',{name:'1m',exact:true}).click();
  await expect(page.locator('.chart-overlay')).toHaveCount(0);await aligned(page,.01);
  await pan(page,'chart-2');await aligned(page,.01);
  await page.locator('[data-chart-id="chart-2"]').getByRole('button',{name:'Maximize QQQ',exact:true}).click();
  await pan(page,'chart-2');await page.getByRole('button',{name:'Restore charts',exact:true}).click();
  await expect(page.locator('.chart-overlay')).toHaveCount(0);await aligned(page,.01);
  await page.locator('.sync-menu summary').click();await page.getByLabel('View range',{exact:true}).uncheck();await page.locator('.sync-menu summary').click();
  const fixed=(await ranges(page))['chart-1'];await pan(page,'chart-2');
  await expect.poll(async()=>(await ranges(page))['chart-2']!.to).toBeLessThan(fixed!.to-300);
  expect((await ranges(page))['chart-1']).toEqual(fixed);
  await page.waitForTimeout(400);await page.reload();await unlock(page);await broker.ready(page);
  await page.locator('.sync-menu summary').click();await expect(page.getByLabel('View range',{exact:true})).not.toBeChecked();
  await page.getByLabel('View range',{exact:true}).check();await page.locator('.sync-menu summary').click();await aligned(page,.01);
  expect(broker.errors).toEqual([]);
});

test('a wide hourly window can also be shown on a minute chart',async({page})=>{
  const broker=await setup(page);
  await page.locator('.sync-menu summary').click();await page.getByLabel('View range',{exact:true}).uncheck();await page.locator('.sync-menu summary').click();
  await page.locator('[data-chart-id="chart-2"] .chart-symbol').click();await page.getByRole('button',{name:'1m',exact:true}).click();
  await page.locator('[data-chart-id="chart-3"] .chart-symbol').click();await page.getByRole('button',{name:'1h',exact:true}).click();
  await expect.poll(async()=>{const r=(await ranges(page))['chart-3'];return r?r.to-r.from:0;}).toBeGreaterThan(90*3600);
  await page.locator('.sync-menu summary').click();await page.getByLabel('View range',{exact:true}).check();await page.locator('.sync-menu summary').click();
  await aligned(page,.01);expect(broker.errors).toEqual([]);
});

test('standalone charts visibly follow a zoom with view sync enabled by default',async({page})=>{
  const broker=new BrokerFixture();await broker.install(page,true);await broker.connected(page);
  await page.getByRole('button',{name:'2 charts',exact:true}).click();await expect(page.locator('.chart-overlay')).toHaveCount(0);
  await page.locator('.sync-menu summary').click();await expect(page.getByLabel('View range',{exact:true})).toBeChecked();await page.locator('.sync-menu summary').click();
  const follower=page.locator('[data-chart-id="chart-2"] .chart-canvas canvas').first(),before=await follower.screenshot();
  const box=(await page.locator('[data-chart-id="chart-1"] .chart-canvas').boundingBox())!;
  await page.mouse.move(box.x+box.width*.5,box.y+box.height*.4);await page.mouse.wheel(0,-240);
  await expect.poll(async()=>(await follower.screenshot()).equals(before)).toBe(false);
  expect(broker.errors).toEqual([]);
});

test('vertical panning releases auto scale only in the dragged pane and resets on the price axis',async({page})=>{
  const broker=await setup(page);
  await page.getByLabel('Price scale',{exact:true}).selectOption('log');
  const canvas=page.locator('[data-chart-id="chart-1"] .chart-canvas');
  const box=(await canvas.boundingBox())!;
  const price=()=>page.evaluate(()=>{
    const charts=(window as unknown as ChartWindow).__pacaChartTest;
    const chart=charts['chart-1'],scale=chart.priceScale('right');
    return {auto:scale.options().autoScale,other:charts['chart-2'].priceScale('right').options().autoScale,
      y:chart.panes()[0].getSeries()[0].priceToCoordinate(100)!};
  });
  const drag=async(dx:number,dy:number)=>{
    const x=box.x+box.width*.36,y=box.y+box.height*.52;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:18});await page.mouse.up();
  };
  await drag(90,1);
  await expect.poll(price).toMatchObject({auto:true,other:true});
  const initial=await price();
  await drag(0,-90);
  await expect.poll(price).toMatchObject({auto:false,other:true});
  const moved=await price();
  expect(moved.y).toBeLessThan(initial.y-60);
  broker.tradePrice=101.2;await broker.advance(page,1000);
  expect((await price()).y).toBeCloseTo(moved.y,0);
  await drag(0,90);
  expect((await price()).y).toBeGreaterThan(moved.y+60);
  await page.mouse.dblclick(box.x+box.width-22,box.y+box.height*.45);
  await expect.poll(price).toMatchObject({auto:true});
  await page.getByLabel('Price scale',{exact:true}).selectOption('normal');
  await drag(0,70);
  await expect.poll(price).toMatchObject({auto:false});
  await page.getByLabel('Chart timeframe',{exact:true}).selectOption('15Min');
  await expect.poll(price).toMatchObject({auto:true});
  expect(broker.errors).toEqual([]);
});

test('hourly projections use the same session width as historical bars with Ext on and off',async({page},info)=>{
  const broker=await setup(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  const day='2026-09-17';
  const weekdays=(offset:number,n:number)=>Array.from({length:n},(_,i)=>nextDate(day,i+offset))
    .filter(date=>![0,6].includes(new Date(date).getUTCDay()));
  const dates=weekdays(1,200);
  const hourly=weekdays(-210,211).flatMap(date=>Array.from({length:date===day?7:16},(_,i)=>
    calendarTimeToUtc(date,String(i+4).padStart(2,'0')+':00')));
  const daily=weekdays(-1650,1651).map(date=>calendarTimeToUtc(date,'00:00'));
  await page.route('**/v2/calendar?*',route=>route.fulfill({json:dates.map(date=>({date,open:'09:30',close:'16:00'}))}));
  await page.route('**/v2/stocks/SPY/bars?*',route=>{
    const times=new URL(route.request().url()).searchParams.get('timeframe')==='1Day'?daily:hourly;
    return route.fulfill({json:{bars:times.map((time,i)=>{
      const c=101+Math.sin(i/7)*3+Math.sin(i/15);
      return {t:new Date(time).toISOString(),o:c,c,h:c+1,l:c-1,v:100};
    }),next_page_token:null}});
  });
  const chart=page.locator('[data-chart-id="chart-1"]');
  await page.getByRole('button',{name:'1h',exact:true}).click();
  await expect(chart.locator('.bar-count')).toHaveText(hourly.length.toLocaleString('en-US')+' bars');
  await page.getByRole('button',{name:'Projection',exact:true}).click();
  await expect(chart.getByTitle('Projection details')).toContainText('daily · 6M');
  const scale=()=>page.evaluate(()=>{
    const api=(window as unknown as ChartWindow).__pacaChartTest['chart-1'];
    const bars=api.panes()[0].getSeries()[0].data(),axis=api.timeScale();
    return {real:bars.length,history:bars.length-axis.getVisibleLogicalRange()!.from,extra:axis.getVisibleLogicalRange()!.to-bars.length+1,
      end:axis.getVisibleRange()!.to as UTCTimestamp};
  });
  await chart.screenshot({path:info.outputPath('hourly-extended.png')});
  await expect.poll(scale).toMatchObject({real:hourly.length,history:expect.closeTo(126*16,1),extra:expect.closeTo(126*16+5,1),end:calendarTimeToUtc(dates[125],'19:00')/1000});
  await page.getByLabel('Ext',{exact:true}).uncheck();
  await expect.poll(scale).toMatchObject({real:(hourly.length-7)/16*6+1,history:expect.closeTo(126*6,1),extra:expect.closeTo(126*6+5,1),end:calendarTimeToUtc(dates[125],'15:00')/1000});
  await chart.screenshot({path:info.outputPath('hourly-regular.png')});
  expect(broker.errors).toEqual([]);
});

async function mockProjectionHistory(page:Page,broker:BrokerFixture){
  await page.route('**/v2/stocks/SPY/bars?*',route=>{
    if(new URL(route.request().url()).searchParams.get('timeframe')!=='1Day')return route.fallback();
    return route.fulfill({json:{bars:Array.from({length:1100},(_,i)=>{
      const c=101+Math.sin(i/7)*3+Math.sin(i/15);
      return {t:new Date(broker.now-(1100-i)*86_400_000).toISOString(),o:c,c,h:c+1,l:c-1,v:100};
    }),next_page_token:null}});
  });
}

test('a minute chart fits a six-month projection and restores the original zoom when disabled',async({page},info)=>{
  const broker=await setup(page,5000);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await page.getByRole('button',{name:'1m',exact:true}).click();
  const view=()=>page.evaluate(()=>{
    const api=(window as unknown as ChartWindow).__pacaChartTest['chart-1'];
    const bars=api.panes()[0].getSeries()[0].data();
    const range=api.timeScale().getVisibleLogicalRange();
    return {step:Number(bars[1]?.time)-Number(bars[0]?.time),length:bars.length,from:range?.from,to:range?.to};
  });
  await expect.poll(view).toMatchObject({step:60,length:5000,from:expect.any(Number)});
  const prior=await view();
  await mockProjectionHistory(page,broker);
  const control=page.getByRole('button',{name:'Projection',exact:true});
  await control.click();
  await expect.poll(view).toMatchObject({length:5000,from:expect.closeTo(0,1),to:expect.closeTo(5000+126*1440+4,1)});
  await page.locator('.chart-canvas').screenshot({path:info.outputPath('minute.png')});
  await control.click();
  await expect.poll(view).toMatchObject({from:expect.closeTo(prior.from!,1),to:expect.closeTo(prior.to!,1)});
  expect(broker.errors).toEqual([]);
});

test('a daily projection extends one pane without adding prices or stretching linked histories',async({page})=>{
  const broker=await setup(page,800);
  await aligned(page,.01);
  const original=(await ranges(page))['chart-1']!;
  await mockProjectionHistory(page,broker);
  const control=page.getByRole('button',{name:'Projection',exact:true});
  await control.click();
  await page.getByLabel('Projection horizon').selectOption('6M');
  const state=()=>page.evaluate(()=>{
    const chart=(window as unknown as ChartWindow).__pacaChartTest['chart-1'];
    const candles=chart.panes()[0].getSeries()[0].data();
    const range=chart.timeScale().getVisibleLogicalRange()!;
    return {real:candles.length, last:Number(candles.at(-1)?.time), margin:range.to-candles.length+1};
  });
  // This fixture has continuous five-minute bars, including the overnight session.
  const margin=126*24*12+5;
  await expect.poll(state).toMatchObject({real:800, margin:expect.closeTo(margin,2)});
  const views=await ranges(page);
  expect(views['chart-1']!.from).toBeCloseTo((await state()).last-799*300,1);
  for(const [id,view] of Object.entries(views)){
    if(id==='chart-1')continue;
    expect(view!.from).toBeCloseTo(original.from,1);
    expect(view!.to).toBeCloseTo(original.to,1);
  }
  const last=(await state()).last;
  broker.tradePrice=104;
  await broker.advance(page,300_000);
  await expect.poll(state).toMatchObject({real:801,last:last+300,margin:expect.closeTo(margin,2)});
  await control.click();
  await aligned(page,.01);
  await expect.poll(state).toMatchObject({real:801,margin:expect.closeTo(5,2)});
  expect((await ranges(page))['chart-1']!.from).toBeCloseTo(original.from+300,1);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});
