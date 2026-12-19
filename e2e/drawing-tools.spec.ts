import { test, expect, type Page } from '@playwright/test';
import { BrokerFixture } from './support/broker';
import { DRAWING_TOOLS, freehand, pointsNeeded, pathTool, textTool } from '../src/charting/tools';

async function setup(page:Page){
  const broker=new BrokerFixture();
  await broker.install(page);
  await page.route('**/v2/stocks/*/bars?*',route=>route.fulfill({json:{
    bars:Array.from({length:200},(_,i)=>{
      const o=100+Math.sin(i/6),c=o+Math.sin(i)*.45;
      return {t:new Date(broker.now-(200-i)*300_000).toISOString(),o,c,h:Math.max(o,c)+.2,l:Math.min(o,c)-.2,v:10000};
    }),next_page_token:null
  }}));
  await broker.connected(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await expect(page.locator('.chart-overlay')).toHaveCount(0);
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  const box=(await page.locator('.chart-canvas').boundingBox())!;
  const x=(t:number)=>box.x+box.width*t, y=(t:number)=>box.y+box.height*t;
  const tool=page.getByLabel('Drawing tool',{exact:true});
  return {broker,x,y,tool};
}

test('drawing gestures create selectable, undoable objects and the eraser uses the painted line',async({page})=>{
  const {broker,x,y,tool}=await setup(page);
  const list=page.locator('.object-list'),price=list.locator('small');
  await tool.selectOption('Horizontal');
  await page.mouse.click(x(.3),y(.35));
  await expect(price).toBeVisible();
  const initial=await price.innerText();
  await page.mouse.move(x(.6),y(.35));await page.mouse.down();
  await page.mouse.move(x(.6),y(.55),{steps:12});await page.mouse.up();
  await expect(price).not.toHaveText(initial);
  await page.keyboard.press('Control+z');
  await expect(price).toHaveText(initial);
  await tool.selectOption('Eraser');
  await page.mouse.click(x(.45),y(.35));
  await expect(price).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(price).toHaveText(initial);
  await tool.selectOption('Triangle');
  await page.mouse.click(x(.3),y(.3));
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Escape');
  await expect(price).toHaveText(initial);
  expect(broker.errors).toEqual([]);
});

test('each drawing instrument completes its gesture and renders in the chart',async({page})=>{
  test.setTimeout(120_000);
  const {broker,x,y,tool}=await setup(page);
  let count=0;
  for(const name of DRAWING_TOOLS.filter(t=>pointsNeeded(t)>0)){
    await tool.selectOption(name);
    if(freehand(name)){
      await page.mouse.move(x(.2),y(.3));await page.mouse.down();
      await page.mouse.move(x(.6),y(.5),{steps:10});await page.mouse.up();
    }else{
      const n=pathTool(name)?4:pointsNeeded(name);
      for(let i=0;i<n;i++)await page.mouse.click(x(.18+.09*i),y([.6,.33,.52,.24,.45,.28,.46][i]));
      if(pathTool(name))await page.keyboard.press('Enter');
      if(textTool(name)){
        await page.getByLabel('Chart note').fill(name);
        await page.getByRole('button',{name:'Add note'}).click();
      }
    }
    await expect(page.locator('.object-list>div'),name).toHaveCount(++count);
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    expect(broker.errors,name).toEqual([]);
  }
  expect(broker.writes).toEqual([]);
});
