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

test('group shortcuts, repeat, lock, visibility, sync and bulk removal work together',async({page},info)=>{
  const {broker,x,y,tool}=await setup(page);
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const price=page.locator('.object-list small');
  await button('Stay in drawing mode').click();
  await button('Trend tools').click();
  await page.screenshot({path:info.outputPath('rail-menu.png')});
  await page.getByRole('menuitemcheckbox',{name:'Horizontal line',exact:true}).click();
  await page.mouse.click(x(.3),y(.5));
  await page.mouse.click(x(.5),y(.25));
  await expect(price).toHaveCount(2);
  await expect(tool).toHaveValue('Horizontal');
  await page.keyboard.press('Escape');
  await expect(button('Horizontal tool')).toBeVisible();
  await button('Lock all drawings').click();
  await page.mouse.click(x(.3),y(.5));
  await expect(page.locator('.drawing-edit')).toHaveCount(0);
  await button('Lock all drawings').click();
  await button('Hide options').click();
  await page.getByRole('menuitemcheckbox',{name:'Hide indicators',exact:true}).click();
  await expect(page.locator('.indicator-legend>span')).toHaveCount(0);
  await button('Hide options').click();
  await page.getByRole('menuitemcheckbox',{name:'Hide indicators',exact:true}).click();
  await expect(page.locator('.indicator-legend>span')).toHaveCount(2);
  await button('2 charts').click();
  await page.locator('[data-chart-id="chart-2"] .chart-symbol').click();
  await page.getByLabel('Chart ticker').fill('SPY');
  await page.getByLabel('Chart ticker').press('Enter');
  await expect(price).toHaveCount(0);
  await button('Sync drawings in layout').click();
  await expect(price).toHaveCount(2);
  await button('Remove options').click();
  await page.getByRole('menuitem',{name:'Remove drawings (2)'}).click();
  await expect(price).toHaveCount(0);
  await page.locator('[data-chart-id="chart-1"] .chart-symbol').click();
  await expect(price).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(price).toHaveCount(2);
  await expect(page.locator('.indicator-legend>span')).toHaveCount(4);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('a drag places both anchors and the context menu targets just the clicked drawing',async({page})=>{
  const {broker,x,y,tool}=await setup(page);
  const items=page.locator('.object-list>div');
  await tool.selectOption('Horizontal');
  await page.mouse.click(x(.3),y(.7));
  await tool.selectOption('Trend line');
  await page.mouse.move(x(.25),y(.25));await page.mouse.down();
  await page.mouse.move(x(.55),y(.45),{steps:8});await page.mouse.up();
  await expect(items).toHaveCount(2);
  await page.mouse.click(x(.4),y(.35),{button:'right'});
  await expect(page.getByRole('menuitem',{name:'Edit Trend line'})).toBeVisible();
  await page.getByRole('menuitem',{name:'Remove drawing',exact:true}).click();
  await expect(items).toHaveCount(1);await expect(items).toContainText('Horizontal');
  await page.keyboard.press('Control+z');
  await expect(items).toHaveCount(2);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('position grips edit individual prices, resize time and move both zones with undo',async({page},info)=>{
  const {broker,x,y,tool}=await setup(page);
  const canvas=page.locator('.chart-canvas');
  const drag=async(a:number,b:number,c:number,d:number)=>{
    await page.mouse.move(x(a),y(b));
    await page.mouse.down();
    await page.mouse.move(x(c),y(d),{steps:8});
    await page.mouse.up();
  };
  const grip=async(a:number,b:number,type:string)=>{
    await expect(async()=>{
      await page.mouse.move(x(a),y(b));
      await expect(canvas).toHaveAttribute('data-position-grip',type,{timeout:250});
    }).toPass({timeout:3000});
  };
  await tool.selectOption('Long position');
  await drag(.25,.49,.64,.32);
  await expect(page.locator('.drawing-edit')).toBeVisible();
  const price=page.locator('.object-list small'),initial=await price.innerText();
  await grip(.35,.66,'price');
  await drag(.35,.66,.42,.59);
  await grip(.35,.59,'price');
  await grip(.35,.32,'price');
  await page.screenshot({path:info.outputPath('position-edit.png')});
  await page.keyboard.press('Control+z');
  await grip(.35,.66,'price');
  await drag(.35,.32,.37,.24);
  await grip(.35,.24,'price');
  await grip(.35,.66,'price');
  await drag(.35,.49,.35,.45);
  await expect(price).not.toHaveText(initial);
  await grip(.35,.24,'price');
  await grip(.35,.66,'price');
  await grip(.64,.45,'time');
  await drag(.64,.45,.75,.50);
  await grip(.75,.45,'time');
  await grip(.7,.57,'move');
  await drag(.7,.57,.72,.62);
  await grip(.7,.5,'price');
  await grip(.7,.71,'price');
  await grip(.7,.29,'price');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});
