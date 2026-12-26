import { openPortfolio, openTerminal } from './support/portfolio';
import { test, expect, type Page } from '@playwright/test';
import { BrokerFixture, OPEN, PASSWORD, unlock } from './support/broker';
import { VaultCipher } from '../src/core/vault';
import { initialWorkspace, type Drawing, type Workspace } from '../src/charting/workspace';
import { alertBells } from './support/alert-bells';

async function setup(page:Page,standalone=false,log=false) {
  const broker=new BrokerFixture();
  if(log)broker.tradePrice=260;
  await broker.install(page,standalone);
  await page.route('**/v2/stocks/SPY/bars?*',route=>route.fulfill({json:{bars:Array.from({length:61},(_,i)=>({
    t:new Date(OPEN+i*60_000).toISOString(),o:log?260:101,h:log?450:110,l:log?80:95,c:log?260:101,v:100,
  })),next_page_token:null}}));
  await broker.connected(page);
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'))).not.toBeNull();
  const salt=await page.evaluate(()=>JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher=await VaultCipher.derive(PASSWORD,Uint8Array.from(Buffer.from(salt,'base64')));
  const drawing:Drawing={id:'break-line',symbol:'SPY',tool:'Trend line',color:'#123456',scale:log?'log':'linear',points:[
    {time:OPEN/1000+56*60,price:100,interval:60},{time:OPEN/1000+(log?64:58)*60,price:log?400:101,interval:60},
  ]};
  const workspace=initialWorkspace(['SPY']);workspace.count=1;
  workspace.charts[0]={...workspace.charts[0],timeframe:'1Min',scale:log?'log':'normal',indicators:[],drawings:[drawing]};
  const sealed=await cipher.seal(workspace,'paca.vault.1.workspace');
  await page.evaluate(value=>localStorage.setItem('paca.vault.1.workspace',JSON.stringify(value)),sealed);
  await page.reload();await unlock(page);await broker.ready(page);
  await expect(page.locator('.chart-overlay')).toHaveCount(0);
  const handles=await page.evaluateHandle(()=>{
    const points:{x:number;y:number}[]=[],arc=CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc=function(x,y,r,...args){
      if(r===3&&this.fillStyle==='#123456'&&this.canvas.closest('.chart-canvas')){
        points.push({x,y});if(points.length>2)points.shift();
      }
      return arc.call(this,x,y,r,...args);
    };
    return points;
  });
  await page.getByLabel('Fit loaded history for SPY').click();
  await expect.poll(()=>handles.evaluate(p=>p.length)).toBe(2);
  const open=async(editor=false)=>{
    // Fit and candle updates paint asynchronously; use the last painted position when clicking.
    const start=await handles.evaluate(points=>new Promise<{x:number;y:number}>(resolve=>
      requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(points[0])))));
    const box=(await page.locator('.chart-canvas').boundingBox())!;
    await page.mouse.click(box.x+start.x,box.y+start.y,{button:editor?'left':'right'});
    await page.getByRole(editor?'button':'menuitem',{name:'Add trendline alert',exact:true}).click();
    return page.getByRole('dialog',{name:'Create trendline alert'});
  };
  const saved=async()=>{
    const value=await page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'));
    return await cipher.open(JSON.parse(value!),'paca.vault.1.workspace') as Workspace;
  };
  const send=async(price:number)=>{
    broker.tradePrice=price;await broker.advance(page,1000);
    // Market publishes display quotes in batches. Observe each sample before sending the next.
    const displayed=await page.locator('.alert-price').count()?page.locator('.alert-price').first():page.locator('.chart-live-price').first();
    await expect(displayed).toContainText(price.toFixed(2));
    await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  };
  return {broker,drawing,open,saved,send};
}

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} trendline breaks watch a saved line after deleting the drawing, changing charts, reload and rearm`,async({page},info)=>{
  const {broker,drawing,open,saved,send}=await setup(page,standalone);
  const bell=await alertBells(page);
  const dialog=await open();
  await expect(dialog).toContainText('saved copy');
  await dialog.getByLabel('Alert condition').selectOption('up');
  await dialog.getByRole('button',{name:'Create alert',exact:true}).click();
  await bell('Alert 1m ↑ $102.00');
  await openPortfolio(page,'Alerts');
  const row=page.locator('#portfolio-alerts .portfolio-table tbody tr').filter({hasText:'Crossing up trend line'});
  await expect(row).toContainText('Watching');
  await expect.poll(async()=>(await saved()).alerts[0]).toMatchObject({kind:'trendline',symbol:'SPY',direction:'up',line:{
    timeframe:'1Min',scale:'linear',points:drawing.points.map(({time,price})=>({time,price})),
  }});
  await send(101.5);await expect(row).toContainText('Watching');
  await openTerminal(page);
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  await page.getByRole('button',{name:'Delete Trend line drawing',exact:true}).click();
  await page.getByLabel('Fit loaded history for SPY').click();
  await bell('Alert 1m ↑ $102.00');
  await page.screenshot({path:info.outputPath('saved-alert-on-chart.png')});
  await page.getByLabel('Chart timeframe',{exact:true}).selectOption('5Min');
  await bell('Alert 1m ↑ $102.00');
  await page.getByLabel('Chart ticker',{exact:true}).fill('QQQ');await page.getByLabel('Chart ticker',{exact:true}).press('Enter');
  await expect(page.locator('.chart-heading')).toContainText('QQQ');
  await openPortfolio(page,'Alerts');
  await send(102.5);
  await expect(row).toContainText('Triggered');
  await expect(page.locator('.workspace-notice')).toContainText('Trendline alert: SPY');
  await expect.poll(async()=>(await saved()).alerts[0].triggeredAt).toBeTruthy();
  const fired=(await saved()).alerts[0];
  await send(101);await send(103);
  expect((await saved()).alerts[0].triggeredAt).toBe(fired.triggeredAt);
  await page.screenshot({path:info.outputPath('trendline-alert.png')});

  await page.reload();await unlock(page);await broker.ready(page);
  await openPortfolio(page,'Alerts');
  await expect(row).toContainText('Triggered');
  await row.getByRole('button',{name:'Rearm',exact:true}).click();
  await expect(row).toContainText('Watching');
  await send(104);await expect(row).toContainText('Watching');
  await send(101);await expect(row).toContainText('Watching');
  await send(103);await expect(row).toContainText('Triggered');
  await row.getByRole('button',{name:'Remove',exact:true}).click();
  await expect.poll(async()=>(await saved()).alerts).toEqual([]);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} alert bells open their own menu and remove only the clicked alert`,async({page},info)=>{
  const {broker,drawing,open,saved}=await setup(page,standalone);
  const selector='[data-chart-id="chart-1"] .chart-canvas',bell=await alertBells(page,selector);
  for(const direction of ['up','down']){
    const dialog=await open();
    await dialog.getByLabel('Alert condition').selectOption(direction);
    await dialog.getByRole('button',{name:'Create alert',exact:true}).click();
  }
  await expect.poll(async()=>(await saved()).alerts.length).toBe(2);
  const alerts=(await saved()).alerts;
  // The left comparison scale shifts pane coordinates; another chart starts active.
  await page.getByLabel('Compare symbol',{exact:true}).fill('QQQ');
  await page.getByLabel('Compare symbol',{exact:true}).press('Enter');
  await page.getByRole('button',{name:'2 charts',exact:true}).click();
  await page.locator('[data-chart-id="chart-2"] .chart-symbol').click();
  const menu=page.getByRole('menu');
  const openMenu=async()=>{
    const point=await bell('Alert 1m ↓ $102.00');
    await page.mouse.click(point.x,point.y,{button:'right'});
    await expect(menu).toHaveAccessibleName('SPY · Alert 1m ↓ $102.00 · Ext on');
    await expect(menu.getByRole('menuitem')).toHaveText(['Manage alerts','Remove alert']);
  };
  await openMenu();
  await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('SPY');
  await page.screenshot({path:info.outputPath('alert-context-menu.png')});
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await openMenu();
  await menu.getByRole('menuitem',{name:'Manage alerts',exact:true}).click();
  await expect(page.getByLabel('Portfolio symbol',{exact:true})).toHaveValue('SPY');
  await expect(page.locator('#portfolio-alerts-heading')).toBeFocused();
  await expect(page.locator('#portfolio-alerts tbody tr')).toHaveCount(2);
  await openTerminal(page);
  await openMenu();
  await menu.getByRole('menuitem',{name:'Remove alert',exact:true}).click();
  await expect(menu).toHaveCount(0);
  await expect.poll(async()=>(await saved()).alerts).toEqual([alerts[0]]);
  expect((await saved()).charts[0].drawings).toEqual([drawing]);
  await expect(page.getByRole('button',{name:'Alerts for SPY',exact:true})).toHaveText('Alerts 1');
  await bell('Alert 1m ↑ $102.00');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('a log trendline alert uses the saved scale and only the requested break direction',async({page},info)=>{
  const {broker,open,send,saved}=await setup(page,false,true);
  const dialog=await open(true);
  await expect(dialog).toContainText('Log');
  await page.setViewportSize({width:390,height:844});
  await expect(dialog).toBeInViewport({ratio:1});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({path:info.outputPath('trendline-dialog-mobile.png')});
  await page.setViewportSize({width:1440,height:1100});
  await dialog.getByLabel('Alert condition').selectOption('down');
  await dialog.getByRole('button',{name:'Create alert',exact:true}).click();
  await openPortfolio(page,'Alerts');
  const row=page.locator('#portfolio-alerts .portfolio-table tbody tr').filter({hasText:'Crossing down trend line'});
  await expect(row).toContainText('Watching');
  // At this candle the log line is 200; linear would be 250.
  await openTerminal(page);
  const bell=await alertBells(page);
  await page.getByLabel('Price scale',{exact:true}).selectOption('normal');
  await bell('Alert 1m Log ↓ $200.00');
  await openPortfolio(page,'Alerts');
  await send(230);await expect(row).toContainText('Watching');
  await send(190);await expect(row).toContainText('Triggered');
  await expect(page.locator('.workspace-notice')).toContainText('log trend line at $200.00');
  await expect.poll(async()=>(await saved()).alerts[0]).toMatchObject({kind:'trendline',line:{scale:'log'}});
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('a new candle can cross a sloped line even when the live price stays unchanged',async({page})=>{
  const {broker,open,send}=await setup(page);
  await send(102.2);
  const dialog=await open();
  await dialog.getByLabel('Alert condition').selectOption('down');
  await dialog.getByRole('button',{name:'Create alert',exact:true}).click();
  await openPortfolio(page,'Alerts');
  const row=page.locator('#portfolio-alerts .portfolio-table tbody tr').filter({hasText:'Crossing down trend line'});
  await expect(row).toContainText('Watching');
  // The line rises from 102 to 102.50 between these two live candle centers.
  await broker.advance(page,60_000);
  await expect(row).toContainText('Triggered');
  await expect(page.locator('.workspace-notice')).toContainText('trend line at $102.50');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('armed trendline bells survive reload and remain visible without a fresh quote',async({page})=>{
  const {broker,open,saved}=await setup(page);
  const dialog=await open();
  await dialog.getByRole('button',{name:'Create alert',exact:true}).click();
  await expect.poll(async()=>(await saved()).alerts.length).toBe(1);
  broker.quoteTimestamp=new Date(broker.now-120_000).toISOString();
  await page.reload();await unlock(page);await broker.ready(page);
  const bell=await alertBells(page);
  await page.getByLabel('Fit loaded history for SPY').click();
  await bell('Alert 1m ↕ $102.00');
  await openPortfolio(page,'Alerts');
  await expect(page.locator('#portfolio-alerts .portfolio-table tbody tr')).toContainText('Waiting for live price');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});
