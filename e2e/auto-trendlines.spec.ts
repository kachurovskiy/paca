import { expect, test, type Page } from '@playwright/test';
import { BrokerFixture, PASSWORD, unlock } from './support/broker';
import { VaultCipher } from '../src/core/vault';
import type { Workspace } from '../src/charting/workspace';
import { chartLabels } from './support/chart-labels';
import { longTrendline } from './support/long-trendline';
import { recentTrendline } from './support/recent-trendline';
import { decliningTrend } from './support/declining-trend';

async function setup(page:Page,standalone=false,long=false,recent=false,declining=false){
  const broker=new BrokerFixture();await broker.install(page,standalone);
  const end=Math.floor(broker.now/3600_000)*3600_000;
  const day=Math.floor(broker.now/86400_000)*86400+4*3600,monthly=recent?recentTrendline(day-86400):[];
  // The last daily candle is still forming; confirmation must use the previous close.
  if(recent)monthly.push({...monthly.at(-1)!,time:day});
  const history=declining?decliningTrend(end/1000):recent?monthly:long?longTrendline(end/1000):undefined;
  const bars=history?history.map(b=>({t:new Date(b.time*1000).toISOString(),o:b.open,h:b.high,l:b.low,c:b.close,v:b.volume})):Array.from({length:140},(_,i)=>{
    const ceiling=120-i*.04,high=ceiling-3*(1-Math.cos((i-12)*Math.PI*2/30));
    const close=i>=112?ceiling+1+(i-112)*.04:high-.4;
    return {t:new Date(end-(139-i)*3600_000).toISOString(),o:close-.1,c:close,h:i>=112?close+.4:high,l:close-.6,v:1000};
  });
  broker.tradePrice=bars.at(-1)!.c;broker.bid=broker.tradePrice-.01;broker.ask=broker.tradePrice+.01;
  await page.route('**/v2/stocks/SPY/bars?*',route=>route.fulfill({json:{bars,next_page_token:null}}));
  await broker.connected(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await page.getByRole('button',{name:recent?'1D':'1h',exact:true}).click();
  const pane=page.locator('.chart-pane.active');
  await expect(pane.locator('.bar-count')).toHaveText(bars.length.toLocaleString('en-US')+' bars');
  if(!long&&!recent)await pane.getByLabel('Fit loaded history for SPY').click();
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  // Rendering can finish before the debounced first save, especially in the standalone build.
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace')),
    {message:'Wait for the first saved workspace before decrypting it'}).not.toBeNull();
  const salt=await page.evaluate(()=>JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher=await VaultCipher.derive(PASSWORD,Uint8Array.from(Buffer.from(salt,'base64')));
  const saved=async()=>{
    const value=await page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'));
    return await cipher.open(JSON.parse(value!),'paca.vault.1.workspace') as Workspace;
  };
  return {broker,bars,pane,saved,button:pane.getByRole('button',{name:'Auto trendlines for SPY'})};
}

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} a small rebound retains the broad falling resistance without rays across future whitespace`,async({page},info)=>{
  const {broker,bars,pane,saved,button}=await setup(page,standalone,false,false,true);
  await page.getByLabel('Price scale',{exact:true}).selectOption('log');
  await button.click();
  await expect.poll(async()=>(await saved()).charts[0].drawings.some(d=>d.autoTrendline==='resistance'&&
    d.points[0].time<=Date.parse(bars[1100].t)/1000&&d.points[1].time>=Date.parse(bars[1800].t)/1000)).toBe(true);
  const drawings=(await saved()).charts[0].drawings.filter(d=>d.autoTrendline);
  expect(drawings.length).toBeLessThanOrEqual(3);
  expect(drawings.filter(d=>['support','downside-break'].includes(d.autoTrendline!)).length).toBeLessThanOrEqual(1);
  const canvas=pane.locator('.chart-canvas'),box=(await canvas.boundingBox())!;
  const lineInk=(from=0)=>canvas.locator('canvas').evaluateAll((elements,from)=>{
    let pixels=0;
    for(const canvas of elements as HTMLCanvasElement[]){
      if(!canvas.width||!canvas.height)continue;
      const {data}=canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height);
      for(let y=0;y<canvas.height*.8;y++)for(let x=Math.floor(canvas.width*from);x<canvas.width*.95;x++){
        const p=(Math.floor(y)*canvas.width+x)*4;
        if(data[p+3]&&((data[p]===41&&data[p+1]===98&&data[p+2]===255)||(data[p]===217&&data[p+1]===119&&data[p+2]===6)))pixels++;
      }
    }
    return pixels;
  },from);
  await expect.poll(()=>lineInk()).toBeGreaterThan(0);
  // Leave substantial future space, as in the reported chart, and inspect actual rendered ink.
  await page.mouse.move(box.x+box.width*.72,box.y+box.height*.45);
  await page.mouse.down();await page.mouse.move(box.x+box.width*.45,box.y+box.height*.45,{steps:10});await page.mouse.up();
  await expect.poll(()=>lineInk(.8)).toBe(0);
  await pane.screenshot({path:info.outputPath('broad-decline-with-rebound.png')});
  // A manually placed ray still extends through the same future space.
  await page.getByLabel('Drawing tool',{exact:true}).selectOption('Ray');
  await page.mouse.click(box.x+box.width*.2,box.y+box.height*.4);
  await page.mouse.click(box.x+box.width*.3,box.y+box.height*.42);
  await expect.poll(()=>lineInk(.8)).toBeGreaterThan(0);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} auto lines retain the past month of daily rebound highs on a log chart`,async({page},info)=>{
  const {broker,bars,pane,saved,button}=await setup(page,standalone,false,true);
  await page.getByLabel('Price scale',{exact:true}).selectOption('log');
  await button.click();
  const cutoff=Date.parse(bars.at(-23)!.t)/1000;
  await expect.poll(async()=>(await saved()).charts[0].drawings.some(d=>d.autoTrendline==='upside-break'&&d.points[0].time>=cutoff)).toBe(true);
  const drawings=(await saved()).charts[0].drawings;
  const recent=drawings.find(d=>d.autoTrendline==='upside-break'&&d.points[0].time>=cutoff)!;
  expect(recent.scale).toBe('log');expect(recent.points[1].price).toBeLessThan(recent.points[0].price);
  expect(recent.points.every(p=>p.time<Date.parse(bars.at(-1)!.t)/1000)).toBe(true);
  expect(drawings.length).toBeLessThanOrEqual(3);
  await page.screenshot({path:info.outputPath('monthly-daily-resistance.png'),fullPage:true});
  await expect(pane.locator('.drawing-edit')).toHaveCount(0);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} auto lines find six-month resistance outside the initial three-month hourly view`,async({page},info)=>{
  const {broker,bars,pane,saved,button}=await setup(page,standalone,true);
  expect(Date.parse(bars.at(-1)!.t)).toBeLessThanOrEqual(broker.now);
  await page.getByLabel('Price scale',{exact:true}).selectOption('log');
  await button.click();
  const older=Date.parse(bars.at(-1)!.t)/1000-100*86400;
  await expect.poll(async()=>(await saved()).charts[0].drawings.some(d=>d.autoTrendline==='upside-break'&&d.points[0].time<older)).toBe(true);
  const first=(await saved()).charts[0].drawings;
  expect(first.length).toBeLessThanOrEqual(3);
  const broad=first.find(d=>d.autoTrendline==='upside-break'&&d.points[0].time<older)!;
  expect(broad.scale).toBe('log');
  await pane.getByLabel('Fit loaded history for SPY').click();
  await page.screenshot({path:info.outputPath('six-month-trendlines.png'),fullPage:true});
  await button.click();
  await expect.poll(async()=>(await saved()).charts[0].drawings.map(d=>d.id)).not.toEqual(first.map(d=>d.id));
  expect((await saved()).charts[0].drawings.length).toBeLessThanOrEqual(3);
  await page.getByRole('button',{name:'Undo drawing',exact:true}).click();
  await expect.poll(async()=>(await saved()).charts[0].drawings).toEqual(first);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} automatic lines prioritize upside breaks, replace cleanly and undo without removing manual drawings`,async({page},info)=>{
  const {broker,pane,button,saved}=await setup(page,standalone);
  await page.getByLabel('Drawing tool',{exact:true}).selectOption('Horizontal');
  const box=(await pane.locator('.chart-canvas').boundingBox())!;
  await page.mouse.click(box.x+box.width*.4,box.y+box.height*.65);
  await expect(page.locator('.object-list>div')).toHaveCount(1);
  const labels=await chartLabels(page);
  await button.click();
  await expect(page.locator('.object-list')).toContainText('Resistance · upside break');
  await expect.poll(()=>labels.evaluate(values=>values.has('R ↑'))).toBe(true);
  await expect.poll(async()=>(await saved()).charts[0].drawings.filter(d=>d.autoTrendline).length).toBeGreaterThan(0);
  const first=(await saved()).charts[0].drawings,automatic=first.filter(d=>d.autoTrendline),manual=first.filter(d=>!d.autoTrendline);
  expect(automatic.length).toBeLessThanOrEqual(3);expect(manual).toHaveLength(1);
  await page.screenshot({path:info.outputPath('automatic-trendlines.png'),fullPage:true});
  await button.click();
  await expect.poll(async()=>(await saved()).charts[0].drawings.filter(d=>d.autoTrendline).map(d=>d.id)).not.toEqual(automatic.map(d=>d.id));
  expect((await saved()).charts[0].drawings).toHaveLength(first.length);
  expect((await saved()).charts[0].drawings.filter(d=>!d.autoTrendline)).toEqual(manual);
  await page.getByRole('button',{name:'Undo drawing',exact:true}).click();
  await expect.poll(async()=>(await saved()).charts[0].drawings).toEqual(first);
  await page.getByRole('button',{name:'Undo drawing',exact:true}).click();
  await expect.poll(async()=>(await saved()).charts[0].drawings).toEqual(manual);
  await page.getByRole('button',{name:'Redo drawing',exact:true}).click();
  await expect.poll(async()=>(await saved()).charts[0].drawings).toEqual(first);
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  await expect(page.locator('.object-list>div')).toHaveCount(first.length);
  await page.getByRole('button',{name:'Auto trendlines for SPY'}).click();
  await expect(page.locator('.object-list>div')).toHaveCount(first.length);
  await page.getByRole('button',{name:'Lock all drawings',exact:true}).click();
  await expect(page.getByRole('button',{name:'Auto trendlines for SPY'})).toBeDisabled();
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('replay only analyzes revealed candles and a new scan honors the selected scale',async({page})=>{
  const {broker,pane,button,saved,bars}=await setup(page);
  await pane.getByRole('button',{name:'Replay',exact:true}).click();
  await page.getByLabel('Replay position').fill('105');
  await pane.locator('.chart-canvas').click({button:'right',position:{x:200,y:100}});
  await page.getByRole('menu').getByText('Fit loaded history',{exact:true}).click();
  await button.click();
  await expect.poll(async()=>(await saved()).charts[0].drawings.filter(d=>d.autoTrendline).length).toBeGreaterThan(0);
  const initial=(await saved()).charts[0].drawings;
  expect(initial.every(d=>!['upside-break','downside-break'].includes(d.autoTrendline!))).toBe(true);
  expect(initial.every(d=>d.points.every(p=>p.time<Date.parse(bars[104].t)/1000))).toBe(true);
  await pane.getByRole('button',{name:'Exit replay',exact:true}).click();
  await pane.getByLabel('Fit loaded history for SPY').click();
  await page.getByLabel('Price scale',{exact:true}).selectOption('log');
  await button.click();
  await expect.poll(async()=>(await saved()).charts[0].drawings.some(d=>d.autoTrendline==='upside-break')).toBe(true);
  expect((await saved()).charts[0].drawings.every(d=>d.scale==='log')).toBe(true);
  expect(broker.errors).toEqual([]);
});
