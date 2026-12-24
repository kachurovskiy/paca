import { test, expect, type Page } from '@playwright/test';
import { BrokerFixture, PASSWORD, unlock } from './support/broker';
import { VaultCipher } from '../src/core/vault';
import type { Workspace } from '../src/charting/workspace';

const trackHandles=(page:Page)=>page.evaluateHandle(()=>{
  const points:{x:number;y:number}[]=[];
  const original=CanvasRenderingContext2D.prototype.arc;
  CanvasRenderingContext2D.prototype.arc=function(x,y,r,...args){
    if(r===3&&this.fillStyle==='#2962ff'&&this.canvas.closest('.chart-canvas')){
      points.push({x,y});if(points.length>2)points.shift();
    }
    return original.call(this,x,y,r,...args);
  };
  return points;
});

async function setup(page:Page, standalone:boolean, lastDay:number) {
  const broker = new BrokerFixture();
  broker.now = Date.UTC(2026,8,lastDay,19,31);
  await broker.install(page,standalone);
  const days = [8,9,10,11,14,15,16,17,18].filter(day=>day<=lastDay);
  await page.route('**/v2/stocks/SPY/bars?*', route=>{
    const params = new URL(route.request().url()).searchParams;
    const daily = params.get('timeframe')==='1Day';
    const bars = days.flatMap((day,i)=>(daily?[0]:[0,8,10,11,12,13,14,15]).map(hour=>({
      t:new Date(Date.UTC(2026,8,day,4+hour)).toISOString(),o:100+i,
      h:daily||hour===13?120+i:111, l:daily||hour===14?80-i:90, c:100+i+hour/100, v:100,
    })));
    return route.fulfill({json:{bars}});
  });
  await broker.connected(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  const pane=page.locator('.chart-pane.active'), canvas=pane.locator('.chart-canvas');
  const painted=()=>page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const fit=async(count:number)=>{
    await expect(pane.locator('.bar-count')).toHaveText(count+' bars');
    await pane.getByLabel('Fit loaded history for SPY').click();
    await painted();
  };
  const handles=await trackHandles(page);
  return {broker,days,pane,canvas,fit,handles,painted};
}

for(const standalone of [false,true])for(const mode of ['normal','log'])test(`${standalone?'standalone':'development'} ${mode} regular-session trendline survives its second click, dragging and reload in future whitespace`,async({page},info)=>{
  const {broker,days,pane,canvas,fit,painted,handles}=await setup(page,standalone,17);
  await page.getByRole('button',{name:'1h',exact:true}).click();
  await page.getByLabel('Ext',{exact:true}).uncheck();
  await page.getByLabel('Price scale',{exact:true}).selectOption(mode);
  await fit(days.length*8);
  const box=(await canvas.boundingBox())!;
  const x=(fraction:number)=>box.x+box.width*fraction,y=(fraction:number)=>box.y+box.height*fraction;
  await page.mouse.move(x(.65),y(.5));await page.mouse.down();
  await page.mouse.move(x(.35),y(.5),{steps:12});await page.mouse.up();await painted();
  const tool=page.getByLabel('Drawing tool',{exact:true});
  await tool.selectOption('Trend line');
  await page.mouse.click(x(.32),y(.6));await page.mouse.move(x(.82),y(.3));
  await expect(canvas.locator('.chart-future-date')).toHaveText(/^Est\./);
  await page.mouse.click(x(.82),y(.3));await expect(tool).toHaveValue('Cursor');
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  await expect(page.locator('.object-list>div')).toHaveCount(1);
  // Clear preview strokes: the committed object must paint again and be selectable.
  await painted();await handles.evaluate(p=>{p.length=0;});
  await pane.getByLabel('Fit loaded history for SPY').click();await painted();
  await expect.poll(()=>handles.evaluate(p=>p.length)).toBe(2);
  const [start]=await handles.evaluate(p=>p.slice());
  await page.mouse.click(box.x+start.x,box.y+start.y);
  await expect(pane.locator('.drawing-edit')).toBeVisible();

  const salt=await page.evaluate(()=>JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher=await VaultCipher.derive(PASSWORD,Uint8Array.from(Buffer.from(salt,'base64')));
  const saved=async()=>{
    const value=await page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'));
    return (await cipher.open(JSON.parse(value!),'paca.vault.1.workspace') as Workspace).charts[0].drawings;
  };
  await expect.poll(async()=>(await saved())[0]?.points[1].regularSpace).toBe(true);
  const before=await saved();
  // Bring the future handle back on screen, then move it within empty space.
  await page.mouse.move(x(.65),y(.5));await page.mouse.down();
  await page.mouse.move(x(.35),y(.5),{steps:12});await page.mouse.up();await painted();
  const end=(await handles.evaluate(p=>p.slice()))[1];
  await page.mouse.move(box.x+end.x,box.y+end.y);await page.mouse.down();
  await page.mouse.move(box.x+end.x-24,box.y+end.y+20,{steps:10});await page.mouse.up();
  await expect.poll(saved).not.toEqual(before);
  const moved=await saved();expect(moved[0].points[1].regularSpace).toBe(true);
  await page.keyboard.press('Control+z');await expect.poll(saved).toEqual(before);
  await page.keyboard.press('Control+Shift+z');await expect.poll(saved).toEqual(moved);
  await page.screenshot({path:info.outputPath('completed-trendline.png')});
  await page.reload();await unlock(page);await broker.ready(page);
  const reloaded=await trackHandles(page);
  await fit(days.length*8);await expect.poll(()=>reloaded.evaluate(p=>p.length)).toBe(2);
  expect(await saved()).toEqual(moved);
  await expect(page.getByLabel('Ext',{exact:true})).not.toBeChecked();
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const timezoneId of ['UTC','Europe/Berlin','America/Los_Angeles','Pacific/Kiritimati']) test.describe(timezoneId,()=>{
  test.use({timezoneId});
for(const standalone of [false,true]) test(`${standalone?'standalone':'development'} a future 1h Ext trend line endpoint stays in future space on 1D`, async ({page})=>{
  const {broker,days,canvas,fit,handles,painted}=await setup(page,standalone,17);
  const hourly=page.getByRole('button',{name:'1h',exact:true});
  await hourly.click();
  await expect(page.getByLabel('Ext',{exact:true})).toBeChecked();
  await fit(days.length*8);
  const box=(await canvas.boundingBox())!;
  const x=(fraction:number)=>box.x+box.width*fraction, y=(fraction:number)=>box.y+box.height*fraction;
  const pan=async()=>{
    await page.mouse.move(x(.65),y(.5));
    await page.mouse.down();
    await page.mouse.move(x(.35),y(.5),{steps:12});
    await page.mouse.up();
    await painted();
  };
  await pan();
  const tool=page.getByLabel('Drawing tool',{exact:true}), date=canvas.locator('.chart-future-date');
  await tool.selectOption('Trend line');
  await page.mouse.click(x(.32),y(.6));
  await page.mouse.move(x(.82),y(.3));
  // This fixture's cursor position selects 10:00 UTC. Its local date can differ
  // from the exchange date retained by the daily candle after switching intervals.
  const expected=await page.evaluate(time=>'Est. '+new Intl.DateTimeFormat('en-US',{
    month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit',
  }).format(time),Date.parse('2026-09-18T10:00:00Z'));
  await expect(date).toHaveText(expected);
  const original=await date.innerText();
  await page.mouse.click(x(.82),y(.3));
  await expect(tool).toHaveValue('Cursor');
  const hoverEnd=async()=>{
    await expect.poll(()=>handles.evaluate(p=>p.length)).toBe(2);
    const [left,right]=await handles.evaluate(p=>p.slice());
    expect(right.x).toBeGreaterThan(left.x);
    await page.mouse.move(box.x+right.x,y(.45));
    await expect(date).toBeVisible();
  };
  await page.getByRole('button',{name:'1D',exact:true}).click();
  await fit(days.length);
  await hoverEnd();
  await expect(date).toHaveText('Est. Sep 18, 2026');
  await hourly.click();
  await fit(days.length*8);
  await pan();
  await hoverEnd();
  await expect(date).toHaveText(original);
  expect(broker.errors).toEqual([]);
});
});

for(const standalone of [false,true]) test(`${standalone?'standalone':'development'} daily trend line handles follow their hourly wicks through session and interval changes`, async ({page})=>{
  const {broker,days,pane,canvas,fit,handles}=await setup(page,standalone,18);
  await page.getByRole('button',{name:'1D',exact:true}).click();
  await fit(days.length);
  await page.getByRole('button',{name:'Magnet',exact:true}).click();
  await page.getByLabel('Drawing tool',{exact:true}).selectOption('Trend line');
  const box=(await canvas.boundingBox())!;
  const close=pane.locator('.chart-ohlc b').last();
  const place=async(fraction:number,height:number)=>{
    const x=box.x+box.width*fraction,y=box.y+box.height*height;
    await page.mouse.move(x,y);
    await expect(close).toHaveText(/^10\d\.00$/);
    const value=Number(await close.textContent());
    await page.mouse.click(x,y);
    return value;
  };
  const first=await place(.19,.12), second=await place(.43,.80);
  expect(second).toBeGreaterThan(first);
  expect(second).toBeLessThan(108);
  await expect(page.getByLabel('Drawing tool',{exact:true})).toHaveValue('Cursor');
  await expect.poll(()=>handles.evaluate(p=>p.length)).toBe(2);
  const check=async(index:number,expected:number)=>{
    const {x}=await handles.evaluate((p,i)=>p[i],index);
    const bounds=(await canvas.boundingBox())!;
    await page.mouse.move(bounds.x+x,bounds.y+bounds.height*.45);
    await expect(close).toHaveText(expected.toFixed(2));
  };
  await check(0,first);
  await check(1,second);
  // A free placement near the wick should keep its own price while still following that hour.
  await page.getByRole('button',{name:'Magnet',exact:true}).click();
  const wick=await handles.evaluate(p=>p[0]);
  await page.mouse.move(box.x+wick.x,box.y+wick.y);
  await page.mouse.down();
  await page.mouse.move(box.x+wick.x,box.y+wick.y+3,{steps:2});
  await page.mouse.up();
  await expect.poll(()=>handles.evaluate(p=>p[0].y)).toBeGreaterThan(wick.y+1);
  const placedY=await handles.evaluate(p=>p[0].y);
  await page.getByRole('button',{name:'1h',exact:true}).click();
  await fit(days.length*8);
  await check(0,first+.13);
  await check(1,second+.14);
  // Move the entire line by one visible candle. Undo must restore the daily anchors.
  const [a,b]=await handles.evaluate(p=>p.slice());
  const hourly=(await canvas.boundingBox())!;
  const distance=(second-first)*8+1, offset=Math.floor(distance/2);
  const spacing=(b.x-a.x)/distance;
  const middleX=hourly.x+a.x+offset*spacing, middleY=hourly.y+a.y+(b.y-a.y)*offset/distance;
  await page.mouse.move(middleX,middleY);
  await page.mouse.down();
  await page.mouse.move(middleX+spacing,middleY,{steps:5});
  await page.mouse.up();
  await expect.poll(()=>handles.evaluate(p=>p[0].x)).toBeCloseTo(a.x+spacing,0);
  await check(0,first+.14);
  await check(1,second+.15);
  await page.keyboard.press('Control+z');
  await expect.poll(()=>handles.evaluate(p=>p[0].x)).toBeCloseTo(a.x,0);
  await check(0,first+.13);
  await check(1,second+.14);
  await page.getByLabel('Ext',{exact:true}).uncheck();
  await fit(days.length*8);
  await check(0,first+.13);
  await check(1,second+.14);
  await page.getByRole('button',{name:'1D',exact:true}).click();
  await fit(days.length);
  await check(0,first);
  await check(1,second);
  await expect.poll(()=>handles.evaluate(p=>p[0].y)).toBeCloseTo(placedY,0);
  expect(broker.errors).toEqual([]);
});
