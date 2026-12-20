import { test, expect } from '@playwright/test';
import { BrokerFixture } from './support/broker';

for(const standalone of [false,true]) test(`${standalone?'standalone':'development'} daily trend line handles follow their hourly wicks through session and interval changes`, async ({page})=>{
  const broker = new BrokerFixture();
  broker.now = Date.parse('2026-09-18T19:31:00Z');
  await broker.install(page,standalone);
  const days = [8,9,10,11,14,15,16,17,18];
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
  const fit=async(count:number)=>{
    await expect(pane.locator('.bar-count')).toHaveText(count+' bars');
    await pane.getByLabel('Fit loaded history for SPY').click();
    await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  };
  await page.getByRole('button',{name:'1D',exact:true}).click();
  await fit(days.length);
  const handles=await page.evaluateHandle(()=>{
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
