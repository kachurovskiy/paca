import { test, expect, type Page } from '@playwright/test';
import { BrokerFixture, PASSWORD, unlock } from './support/broker';
import { VaultCipher } from '../src/core/vault';
import { initialWorkspace, type Drawing, type Workspace } from '../src/charting/workspace';

const time=(day:number,hour:number)=>Date.UTC(2026,8,day,hour)/1000;
const point=(day:number,hour:number,price:number)=>({time:time(day,hour),price,interval:3600});
const drawings:Drawing[]=[
  {id:'regular',symbol:'SPY',tool:'Trend line',color:'#123456',points:[point(16,14,104),point(17,18,96)]},
  {id:'overnight',symbol:'SPY',tool:'Trend line',color:'#654321',points:[point(16,12,106),point(17,18,98)]},
  {id:'level',symbol:'SPY',tool:'Horizontal',color:'#456789',points:[point(16,12,103)]},
];

async function setup(page:Page,standalone:boolean) {
  const broker=new BrokerFixture();
  broker.now=time(17,22)*1000+31*60_000;
  await broker.install(page,standalone);
  await page.route('**/v2/stocks/SPY/bars?*',route=>{
    const daily=new URL(route.request().url()).searchParams.get('timeframe')==='1Day';
    return route.fulfill({json:{bars:[16,17].flatMap(day=>(daily?[4]:[8,12,14,16,18,22]).map(hour=>({
      t:new Date(time(day,hour)*1000).toISOString(),o:100,h:110,l:90,c:100+day-16+hour/100,v:100,
    })))}});
  });
  await broker.connected(page);
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'))).not.toBeNull();
  const salt=await page.evaluate(()=>JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher=await VaultCipher.derive(PASSWORD,Uint8Array.from(Buffer.from(salt,'base64')));
  const workspace=initialWorkspace(['SPY']);
  workspace.count=1;
  workspace.charts[0]={...workspace.charts[0],timeframe:'1Hour',indicators:[],drawings};
  const sealed=await cipher.seal(workspace,'paca.vault.1.workspace');
  await page.evaluate(value=>localStorage.setItem('paca.vault.1.workspace',JSON.stringify(value)),sealed);
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  const pane=page.locator('.chart-pane.active'),canvas=pane.locator('.chart-canvas');
  await expect(page.locator('.object-list>div')).toHaveCount(3);
  await expect(page.locator('.chart-overlay')).toHaveCount(0);
  const handles=await page.evaluateHandle(colors=>{
    const points=new Map<string,{x:number;y:number}[]>();
    const arc=CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc=function(x,y,r,...args){
      const color=String(this.fillStyle);
      if(r===3&&colors.includes(color)&&this.canvas.closest('.chart-canvas')){
        const anchors=points.get(color)??[];
        anchors.push({x,y});if(anchors.length>2)anchors.shift();points.set(color,anchors);
      }
      return arc.call(this,x,y,r,...args);
    };
    return points;
  },drawings.map(d=>d.color));
  const frame=()=>page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const painted=async()=>{
    await frame();await handles.evaluate(p=>p.clear());
    await pane.getByLabel('Fit loaded history for SPY').click();await frame();
    return handles.evaluate(p=>[...p.keys()].sort());
  };
  const saved=async()=>{
    const value=await page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'));
    return value&&(await cipher.open(JSON.parse(value),'paca.vault.1.workspace') as Workspace).charts[0];
  };
  return {broker,pane,canvas,handles,painted,saved};
}

for(const standalone of [false,true]) test(`${standalone?'standalone':'development'} Ext preserves anchors and session visibility survives editing, undo and reload`,async({page},info)=>{
  const {broker,pane,canvas,handles,painted,saved}=await setup(page,standalone);
  const ext=page.getByLabel('Ext',{exact:true}),items=page.locator('.object-list>div');
  const shared='#123456',overnight='#654321',level='#456789';
  const all=[shared,overnight,level].sort();
  await expect.poll(painted).toEqual(all);
  const original=await handles.evaluate(p=>p.get('#123456'));
  await ext.uncheck();
  await expect.poll(painted).toEqual([shared,level]);
  const anchors=(await handles.evaluate(p=>p.get('#123456')))!;
  const box=(await canvas.boundingBox())!;
  for(const [i,close] of [100.14,101.18].entries()){
    await page.mouse.move(box.x+anchors[i].x,box.y+box.height*.5);
    await expect(pane.locator('.chart-ohlc b').last()).toHaveText(close.toFixed(2));
  }
  await ext.check();
  await expect.poll(painted).toEqual(all);
  expect(await handles.evaluate(p=>p.get('#123456'))).toEqual(original);
  await expect.poll(async()=>{const c=await saved();return c&&c.drawings;}).toEqual(drawings);

  // A session change can hide the selected drawing; the object tree remains available.
  const start=(await handles.evaluate(p=>p.get('#123456')))![0];
  await page.mouse.click(box.x+start.x,box.y+start.y);
  const editor=page.locator('.drawing-edit');
  await editor.getByLabel('Trend line session visibility').selectOption('regular');
  await expect(editor).toHaveCount(0);
  await expect(items.first().getByLabel('Trend line session visibility')).toHaveValue('regular');
  await expect.poll(painted).toEqual([level,overnight]);
  // Hidden drawings must also disappear from hit testing.
  await page.mouse.click(box.x+start.x,box.y+start.y);
  await expect(editor).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(items.first().getByLabel('Trend line session visibility')).toHaveValue('both');
  await expect.poll(painted).toEqual(all);
  await page.keyboard.press('Control+Shift+z');
  await expect(items.first().getByLabel('Trend line session visibility')).toHaveValue('regular');
  await expect.poll(painted).toEqual([level,overnight]);
  await ext.uncheck();
  await expect.poll(painted).toEqual([shared,level]);
  await page.screenshot({path:info.outputPath('regular-session-drawings.png')});

  // Intraday session choices do not suppress daily drawings.
  await page.getByRole('button',{name:'1D',exact:true}).click();
  await expect.poll(painted).toEqual(all);
  await expect.poll(async()=>{const c=await saved();return c&&c.drawings;}).toEqual([
    {...drawings[0],session:'regular'},...drawings.slice(1),
  ]);
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  await expect(items.first().getByLabel('Trend line session visibility')).toHaveValue('regular');
  await page.getByRole('button',{name:'1h',exact:true}).click();
  await ext.check();
  await items.first().getByLabel('Trend line session visibility').selectOption('both');
  await expect.poll(async()=>{const c=await saved();return c&&c.drawings[0].session;}).toBe('both');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});
