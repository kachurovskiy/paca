import { test, expect, type Page } from '@playwright/test';
import { BrokerFixture, PASSWORD, unlock } from './support/broker';
import { chartLabels } from './support/chart-labels';
import { VaultCipher } from '../src/core/vault';
import type { Workspace } from '../src/charting/workspace';
import { DRAWING_TOOLS, freehand, pointsNeeded, pathTool, textTool } from '../src/charting/tools';

async function setup(page:Page, wideRange=false, standalone=false){
  const broker=new BrokerFixture();
  await broker.install(page,standalone);
  await page.route('**/v2/stocks/*/bars?*',route=>route.fulfill({json:{
    bars:Array.from({length:200},(_,i)=>{
      const t=new Date(broker.now-(200-i)*300_000).toISOString();
      if(wideRange&&i<180)return {t,o:10,c:11,h:12,l:9,v:10000};
      const o=100+Math.sin(i/6),c=o+Math.sin(i)*.45;
      return {t,o,c,h:Math.max(o,c)+.2,l:Math.min(o,c)-.2,v:10000};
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

test('a raised log bars pattern keeps its wick height and moving a wick leaves the source intact',async({page},info)=>{
  const {broker,x,y,tool}=await setup(page,true);
  await page.getByLabel('Price scale',{exact:true}).selectOption('log');
  await tool.selectOption('Bars pattern');
  await page.mouse.click(x(.15),y(.78));
  await page.mouse.click(x(.34),y(.78));
  await page.mouse.click(x(.53),y(.3));
  await expect(tool).toHaveValue('Cursor');
  const salt=await page.evaluate(()=>JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher=await VaultCipher.derive(PASSWORD,Uint8Array.from(Buffer.from(salt,'base64')));
  const points=async()=>{
    const saved=await page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'));
    if(!saved)return;
    return (await cipher.open(JSON.parse(saved),'paca.vault.1.workspace') as Workspace).charts[0].drawings[0]?.points;
  };
  await expect.poll(points).toHaveLength(3);
  const initial=(await points())!;
  await page.locator('.chart-canvas').screenshot({path:info.outputPath('log-pattern.png')});
  // Grab the upper half of a copied wick, far enough above the open to miss a flattened copy.
  await page.mouse.move(x(.61),y(.27));await page.mouse.down();
  await page.mouse.move(x(.68),y(.59),{steps:10});await page.mouse.up();
  await expect.poll(points).not.toEqual(initial);
  const moved=(await points())!;
  expect(moved.slice(0,2)).toEqual(initial.slice(0,2));
  expect(moved[2].time).toBeGreaterThan(initial[2].time);
  expect(moved[2].price).toBeLessThan(initial[2].price*.5);
  await page.keyboard.press('Control+z');
  await expect.poll(points).toEqual(initial);
  expect(broker.errors).toEqual([]);
});

test('future whitespace shows a time-axis estimate when placing and moving a bars pattern',async({page},info)=>{
  const {broker,x,y,tool}=await setup(page);
  const canvas=page.locator('.chart-canvas'),date=canvas.locator('.chart-future-date');
  await page.mouse.move(x(.68),y(.5));await page.mouse.down();
  await page.mouse.move(x(.3),y(.5),{steps:18});await page.mouse.up();
  await tool.selectOption('Bars pattern');
  await page.mouse.click(x(.2),y(.4));await page.mouse.click(x(.32),y(.4));
  await page.mouse.move(x(.75),y(.42));
  await expect(date).toBeVisible();
  await expect(date).toHaveText(/^Est\. Sep 17, 2026, \d+:\d+ [AP]M$/);
  const first=await date.innerText();
  await canvas.screenshot({path:info.outputPath('bars-future-date.png')});
  await page.mouse.click(x(.75),y(.42));
  await expect(tool).toHaveValue('Cursor');
  await page.mouse.move(x(.75),y(.42));await page.mouse.down();
  await page.mouse.move(x(.85),y(.4),{steps:10});
  await expect(date).toBeVisible();
  await expect(date).not.toHaveText(first);
  await page.mouse.up();
  await page.mouse.move(x(.22),y(.5));
  await expect(date).toBeHidden();
  await expect(page.locator('.object-list small')).toHaveCount(1);
  expect(broker.errors).toEqual([]);
});

test('the object tree hides one drawing across undo, global visibility and reload',async({page},info)=>{
  const {broker,x,y,tool}=await setup(page);
  const items=page.locator('.object-list>div');
  const first=items.first(), editor=page.locator('.drawing-edit');
  const hide=first.getByRole('button',{name:'Hide Horizontal drawing'});
  const show=first.getByRole('button',{name:'Show Horizontal drawing'});
  const before=await chartLabels(page);
  for(const height of [.35,.65]){
    await tool.selectOption('Horizontal');
    await page.mouse.click(x(.3),y(height));
  }
  await expect(items).toHaveCount(2);
  const prices=await items.locator('small').allTextContents();
  const labels=prices.map(p=>p.replace('$',''));
  await expect.poll(()=>before.evaluate(set=>[...set])).toEqual(expect.arrayContaining(labels));
  await page.mouse.click(x(.6),y(.35));
  await expect(editor).toBeVisible();
  await hide.click();
  await expect(show).toBeVisible();
  await expect(editor).toHaveCount(0);
  await expect(items.last().getByRole('button',{name:'Hide Horizontal drawing'})).toBeVisible();
  await page.screenshot({path:info.outputPath('object-visibility.png')});
  await page.mouse.click(x(.6),y(.35));
  await expect(editor).toHaveCount(0);
  await page.mouse.click(x(.6),y(.65));
  await expect(editor).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(hide).toBeVisible();
  await expect(items.locator('small')).toHaveText(prices);
  await page.keyboard.press('Control+Shift+z');
  await expect(show).toBeVisible();
  await page.getByRole('button',{name:'Hide drawings',exact:true}).click();
  await page.getByRole('button',{name:'Restore visibility'}).click();
  await expect(show).toBeVisible();
  await tool.selectOption('Eraser');
  await page.mouse.click(x(.6),y(.35));
  await expect(items).toHaveCount(2);
  const salt=await page.evaluate(()=>JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher=await VaultCipher.derive(PASSWORD,Uint8Array.from(Buffer.from(salt,'base64')));
  await expect.poll(async()=>{
    const saved=await page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'));
    return saved&&(await cipher.open(JSON.parse(saved),'paca.vault.1.workspace') as Workspace).charts[0].drawings.map(d=>!!d.hidden);
  }).toEqual([true,false]);
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  await expect(show).toBeVisible();
  const after=await chartLabels(page);
  await show.click();
  await expect(items.locator('small')).toHaveText(prices);
  // Hit testing uses the painted paths. The tree text updates before the next canvas frame.
  await expect.poll(()=>after.evaluate(set=>[...set])).toEqual(expect.arrayContaining(labels));
  await page.mouse.click(x(.6),y(.35));
  await expect(editor).toBeVisible();
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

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

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} Delete and Backspace remove only selected drawings and support undo`,async({page})=>{
  const {broker,x,y,tool}=await setup(page,false,standalone),items=page.locator('.object-list>div'),editor=page.locator('.drawing-edit');
  await tool.selectOption('Horizontal');await page.mouse.click(x(.3),y(.7));
  await tool.selectOption('Trend line');await page.mouse.click(x(.2),y(.3));await page.mouse.click(x(.55),y(.45));
  await expect(items).toHaveCount(2);
  // A line must be selected, not merely present on the chart.
  await page.keyboard.press('Delete');await page.keyboard.press('Backspace');await expect(items).toHaveCount(2);
  await page.mouse.click(x(.2),y(.3));await expect(editor).toBeVisible();
  const ticker=page.getByLabel('Chart ticker',{exact:true});
  await ticker.fill('AAPL');await ticker.press('Backspace');await expect(ticker).toHaveValue('AAP');
  await ticker.press('Home');await ticker.press('Delete');await expect(ticker).toHaveValue('AP');
  await expect(items).toHaveCount(2);await expect(editor).toBeVisible();
  await page.mouse.click(x(.2),y(.3));
  await page.getByRole('button',{name:'Indicators',exact:true}).click();
  const dialog=page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  // Also protect a dialog when focus is on one of its buttons rather than an input.
  await dialog.getByRole('button',{name:'Close indicators',exact:true}).focus();
  await page.keyboard.press('Delete');await page.keyboard.press('Backspace');await expect(items).toHaveCount(2);
  await dialog.getByRole('button',{name:'Close indicators',exact:true}).click();
  for(const key of ['Delete','Backspace']){
    // Undo updates the object tree before the canvas repaints its hit regions.
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await page.mouse.click(x(.2),y(.3));await expect(editor).toBeVisible();
    await page.keyboard.press(key);await expect(items).toHaveCount(1);await expect(editor).toHaveCount(0);
    await expect(items.getByRole('button',{name:'Delete Horizontal drawing'})).toBeVisible();
    await page.keyboard.press(key);await expect(items).toHaveCount(1);
    await page.keyboard.press('Control+z');await expect(items).toHaveCount(2);
    await page.keyboard.press('Control+Shift+z');await expect(items).toHaveCount(1);
    await page.keyboard.press('Control+z');await expect(items).toHaveCount(2);
  }
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('Ctrl+Z immediately after deletion restores exactly one drawing before the next paint',async({page})=>{
  const {broker,x,y,tool}=await setup(page);
  await tool.selectOption('Horizontal');
  await page.mouse.click(x(.3),y(.35));
  const list=page.locator('.object-list'),price=list.locator('small');
  const initial=await price.innerText();
  // Deliver the shortcut as soon as the deletion is visible, before a passive effect can run.
  await list.evaluate(element=>{
    const observer=new MutationObserver(()=>{
      if(element.querySelector('small'))return;
      observer.disconnect();
      window.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,cancelable:true}));
    });
    observer.observe(element,{childList:true});
  });
  await list.getByRole('button',{name:'Delete Horizontal drawing'}).click();
  await expect(page.getByRole('button',{name:'Redo drawing'})).toBeEnabled();
  await expect(price).toHaveText(initial);
  await page.keyboard.press('Control+Shift+z');
  await expect(price).toHaveCount(0);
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
  await button('Hide Horizontal drawing').first().click();
  await page.locator('[data-chart-id="chart-1"] .chart-symbol').click();
  await expect(button('Show Horizontal drawing')).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await page.locator('[data-chart-id="chart-2"] .chart-symbol').click();
  await expect(button('Hide Horizontal drawing')).toHaveCount(2);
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
  const ratio=page.getByLabel('Reward per unit of risk');
  await expect(ratio).toHaveValue('1');
  const price=page.locator('.object-list small'),initial=await price.innerText();
  await grip(.35,.66,'price');
  await drag(.35,.66,.42,.59);
  await grip(.35,.59,'price');
  await grip(.35,.32,'price');
  await expect(ratio).not.toHaveValue('1');
  await page.screenshot({path:info.outputPath('position-edit.png')});
  await page.keyboard.press('Control+z');
  await expect(ratio).toHaveValue('1');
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

test('position editor sets a short target by ratio and saves one undoable edit',async({page},info)=>{
  const {broker,x,y,tool}=await setup(page);
  await tool.selectOption('Short position');
  await page.mouse.click(x(.25),y(.5));
  await page.mouse.click(x(.65),y(.35));
  const editor=page.getByRole('form',{name:'Edit Short position'});
  const entry=editor.getByLabel('Entry price'),target=editor.getByLabel('Target price'),stop=editor.getByLabel('Stop price');
  const ratio=editor.getByLabel('Reward per unit of risk'),apply=editor.getByRole('button',{name:'Apply'});
  await expect(editor).toBeVisible();
  const original=await entry.inputValue();
  await entry.fill('100');
  await stop.fill('99');
  await expect(editor.getByRole('alert')).toContainText('stop above entry');
  await expect(apply).toBeDisabled();
  await stop.fill('100.5');
  await target.fill('99');
  await expect(ratio).toHaveValue('2');
  await ratio.fill('0');
  await expect(apply).toBeDisabled();
  await expect(editor.getByRole('alert')).toContainText('greater than zero');
  await ratio.fill('2.5');
  await expect(target).toHaveValue('98.75');
  await ratio.press('Enter');
  await expect(apply).toBeDisabled();
  await page.keyboard.press('Control+z');
  await expect(entry).toHaveValue(original);
  await expect(ratio).toHaveValue('1');
  await page.keyboard.press('Control+Shift+z');
  await expect(ratio).toHaveValue('2.5');
  await stop.fill('101');
  await expect(ratio).toHaveValue('1.25');
  await stop.press('Escape');
  await expect(editor).toHaveCount(0);
  await page.mouse.click(x(.35),y(.6),{button:'right'});
  await page.getByRole('menuitem',{name:'Edit Short position'}).click();
  await expect(ratio).toHaveValue('2.5');
  const salt=await page.evaluate(()=>JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher=await VaultCipher.derive(PASSWORD,Uint8Array.from(Buffer.from(salt,'base64')));
  await expect.poll(async()=>{
    const saved=await page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'));
    return saved&&(await cipher.open(JSON.parse(saved),'paca.vault.1.workspace') as Workspace).charts[0].drawings[0]?.points.map(p=>p.price);
  }).toEqual([100,98.75,100.5]);
  const savedDrawing=async()=>{
    const saved=await page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'));
    return saved&&(await cipher.open(JSON.parse(saved),'paca.vault.1.workspace') as Workspace).charts[0].drawings[0];
  };
  const before=await savedDrawing();
  const visibility=editor.getByLabel('Short position session visibility');
  await visibility.selectOption('extended');
  await apply.click();
  await expect.poll(savedDrawing).toEqual({...before,session:'extended'});
  await page.keyboard.press('Control+z');
  await expect(visibility).toHaveValue('both');
  await page.keyboard.press('Control+Shift+z');
  await expect(visibility).toHaveValue('extended');
  await expect.poll(savedDrawing).toEqual({...before,session:'extended'});
  const scaleVisibility=editor.getByLabel('Short position scale visibility');
  await expect(scaleVisibility).toHaveValue('both');
  await scaleVisibility.selectOption('linear');
  await apply.click();
  await expect.poll(savedDrawing).toEqual({...before,session:'extended',scale:'linear'});
  await page.keyboard.press('Control+z');
  await expect(scaleVisibility).toHaveValue('both');
  await page.keyboard.press('Control+Shift+z');
  await expect(scaleVisibility).toHaveValue('linear');
  await page.reload();await unlock(page);await broker.ready(page);
  await expect(page.locator('.chart-overlay')).toHaveCount(0);
  await expect(async()=>{
    await page.mouse.click(x(.35),y(.6));
    await expect(ratio).toHaveValue('2.5',{timeout:250});
  }).toPass({timeout:4000});
  await expect(visibility).toHaveValue('extended');
  await expect(scaleVisibility).toHaveValue('linear');
  await page.setViewportSize({width:390,height:844});
  await expect(editor).toBeInViewport();
  await page.locator('.chart-pane').screenshot({path:info.outputPath('position-mobile.png')});
  await target.fill('99.25');
  await apply.click();
  await expect(ratio).toHaveValue('1.5');
  await editor.getByRole('button',{name:'Delete'}).click();
  await expect(editor).toHaveCount(0);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});
