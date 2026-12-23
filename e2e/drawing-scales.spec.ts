import { test, expect, type Locator, type Page } from '@playwright/test';
import { BrokerFixture, PASSWORD, unlock } from './support/broker';
import { VaultCipher } from '../src/core/vault';
import { initialWorkspace, type ChartConfig, type Drawing, type Workspace } from '../src/charting/workspace';

const time=(day:number,hour:number)=>Date.UTC(2026,8,day,hour)/1000;
const point=(day:number,hour:number,price:number)=>({time:time(day,hour),price,interval:3600});
const drawings:Drawing[]=[
  {id:'legacy',symbol:'SPY',tool:'Trend line',color:'#123456',points:[point(16,14,104),point(17,18,96)]},
  {id:'linear',symbol:'SPY',tool:'Trend line',scale:'linear',color:'#654321',points:[point(16,14,108),point(17,18,100)]},
  {id:'log',symbol:'SPY',tool:'Trend line',scale:'log',color:'#345678',points:[point(16,14,100),point(17,18,92)]},
  {id:'level',symbol:'SPY',tool:'Horizontal',scale:'both',color:'#456789',points:[point(16,14,103)]},
];

async function setup(page:Page,standalone=false,populated=true) {
  const broker=new BrokerFixture();
  broker.now=time(17,22)*1000+31*60_000;
  await broker.install(page,standalone);
  await page.route('**/v2/stocks/SPY/bars?*',route=>route.fulfill({json:{bars:
    [16,17].flatMap(day=>[8,12,14,16,18,22].map(hour=>({
      t:new Date(time(day,hour)*1000).toISOString(),o:100,h:110,l:90,c:100+day-16+hour/100,v:100,
    })))
  }}));
  await broker.connected(page);
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'))).not.toBeNull();
  const salt=await page.evaluate(()=>JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher=await VaultCipher.derive(PASSWORD,Uint8Array.from(Buffer.from(salt,'base64')));
  const workspace=initialWorkspace(['SPY']);
  workspace.count=populated?2:1;
  workspace.syncDrawings=true;
  for (const chart of workspace.charts) Object.assign(chart,{symbol:'SPY',timeframe:'1Hour',indicators:[]});
  workspace.charts[0].drawings=populated?drawings:[];
  workspace.charts[1].scale='log';
  const sealed=await cipher.seal(workspace,'paca.vault.1.workspace');
  await page.evaluate(value=>localStorage.setItem('paca.vault.1.workspace',JSON.stringify(value)),sealed);
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  await expect(page.locator('.chart-overlay')).toHaveCount(0);
  const first=page.locator('[data-chart-id="chart-1"]'),second=page.locator('[data-chart-id="chart-2"]');
  const saved=async()=>{
    const value=await page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'));
    return await cipher.open(JSON.parse(value!),'paca.vault.1.workspace') as Workspace;
  };
  const setScale=async(pane:Locator,scale:ChartConfig['scale'])=>{
    await pane.locator('.chart-symbol').click();
    await page.getByLabel('Price scale',{exact:true}).selectOption(scale);
  };
  return {broker,first,second,saved,setScale};
}

for (const standalone of [false,true]) test(`${standalone?'standalone':'development'} scale visibility filters synced panes, hit testing and edits without changing anchors`,async({page},info)=>{
  const {broker,first,second,saved,setScale}=await setup(page,standalone);
  const items=page.locator('.object-list>div');
  const handles=await page.evaluateHandle(colors=>{
    const points=new Map<string,Map<string,{x:number;y:number}[]>>();
    const arc=CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc=function(x,y,r,...args){
      const color=String(this.fillStyle),id=this.canvas.closest('.chart-pane')?.getAttribute('data-chart-id');
      if(r===3&&colors.includes(color)&&id){
        const pane=points.get(id)??new Map<string,{x:number;y:number}[]>(),anchors=pane.get(color)??[];
        anchors.push({x,y});if(anchors.length>2)anchors.shift();pane.set(color,anchors);points.set(id,pane);
      }
      return arc.call(this,x,y,r,...args);
    };
    return points;
  },drawings.map(d=>d.color));
  const frame=()=>page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const painted=async(pane:Locator)=>{
    const id=(await pane.getAttribute('data-chart-id'))!;
    await frame();await handles.evaluate((p,id)=>p.delete(id),id);
    await pane.getByLabel('Fit loaded history for SPY').click();await frame();
    return handles.evaluate((p,id)=>[...p.get(id)?.keys()??[]].sort(),id);
  };
  const legacy='#123456',linear='#654321',log='#345678',level='#456789';
  const all=[legacy,linear,log,level].sort();
  await expect(items).toHaveCount(4);
  await expect(items.first().getByLabel('Trend line scale visibility')).toHaveValue('both');
  await expect.poll(()=>painted(first)).toEqual([legacy,linear,level].sort());
  await expect.poll(()=>painted(second)).toEqual([legacy,log,level].sort());

  // A visibility edit propagates to the other scale, while the object stays in the tree.
  await first.locator('.chart-symbol').click();
  const start=(await handles.evaluate(p=>p.get('chart-1')?.get('#654321')))![0];
  const canvas=first.locator('.chart-canvas'),box=(await canvas.boundingBox())!;
  await page.mouse.click(box.x+start.x,box.y+start.y);
  const editor=first.locator('.drawing-edit');
  await editor.getByLabel('Trend line scale visibility').selectOption('log');
  await expect(editor).toHaveCount(0);
  await expect(items.nth(1).getByLabel('Trend line scale visibility')).toHaveValue('log');
  await expect.poll(()=>painted(first)).toEqual([legacy,level].sort());
  await page.mouse.click(box.x+start.x,box.y+start.y);
  await expect(editor).toHaveCount(0);
  await expect.poll(()=>painted(second)).toEqual(all);
  await page.keyboard.press('Control+z');
  await expect(items.nth(1).getByLabel('Trend line scale visibility')).toHaveValue('linear');
  await expect.poll(()=>painted(first)).toEqual([legacy,linear,level].sort());
  await expect.poll(()=>painted(second)).toEqual([legacy,log,level].sort());
  await page.keyboard.press('Control+Shift+z');
  await expect(items.nth(1).getByLabel('Trend line scale visibility')).toHaveValue('log');

  for (const mode of ['percent','indexed','normal'] as const) {
    await setScale(first,mode);
    await expect.poll(()=>painted(first)).toEqual([legacy,level].sort());
  }
  await setScale(first,'log');
  await expect.poll(()=>painted(first)).toEqual(all);
  // Session and manual visibility still apply independently of scale.
  await items.nth(1).getByLabel('Trend line session visibility').selectOption('regular');
  await expect.poll(()=>painted(first)).toEqual([legacy,log,level].sort());
  await items.nth(1).getByLabel('Trend line session visibility').selectOption('both');
  await items.nth(1).getByRole('button',{name:'Hide Trend line drawing'}).click();
  await expect.poll(()=>painted(first)).toEqual([legacy,log,level].sort());
  await items.nth(1).getByRole('button',{name:'Show Trend line drawing'}).click();
  await expect.poll(()=>painted(first)).toEqual(all);
  const expected=drawings.map(d=>d.id==='linear'?{...d,scale:'log',session:'both',hidden:false}:d);
  await expect.poll(async()=>(await saved()).charts[0].drawings).toEqual(expected);
  expect((await saved()).charts.slice(1).flatMap(c=>c.drawings)).toEqual([]);
  await page.screenshot({path:info.outputPath('drawing-scale-visibility.png')});
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  await expect(items).toHaveCount(4);
  await expect(items.nth(1).getByLabel('Trend line scale visibility')).toHaveValue('log');
  await second.locator('.chart-symbol').click();
  await expect(items.nth(1).getByLabel('Trend line scale visibility')).toHaveValue('log');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('new drawings use tool defaults and changing scale cancels unfinished lines',async({page})=>{
  const {broker,first,saved,setScale}=await setup(page,false,false);
  const canvas=first.locator('.chart-canvas'),box=(await canvas.boundingBox())!;
  const click=(x:number,y:number)=>page.mouse.click(box.x+box.width*x,box.y+box.height*y);
  const tool=page.getByLabel('Drawing tool',{exact:true}),items=page.locator('.object-list>div');
  for (const mode of ['normal','log','percent','indexed'] as const) {
    await setScale(first,mode);
    await tool.selectOption('Trend line');
    await click(.25,.35);await click(.6,.65);
    await expect(items.last().getByLabel('Trend line scale visibility')).toHaveValue(mode==='log'?'log':'linear');
  }
  await setScale(first,'log');
  await tool.selectOption('Parallel channel');
  await click(.25,.35);await click(.6,.65);await click(.6,.75);
  await expect(items.last().getByLabel('Parallel channel scale visibility')).toHaveValue('log');
  for (const name of ['Horizontal','Vertical','Note'] as const) {
    await tool.selectOption(name);await click(.45,.5);
    if(name==='Note'){
      await page.getByLabel('Chart note').fill('Shared note');
      await page.getByRole('button',{name:'Add note',exact:true}).click();
    }
    await expect(items.last().getByLabel(name+' scale visibility')).toHaveValue('both');
  }
  await canvas.click({button:'right',position:{x:box.width*.7,y:box.height*.4}});
  await page.getByRole('menuitem',{name:'Add horizontal line',exact:true}).click();
  await expect(items.last().getByLabel('Horizontal scale visibility')).toHaveValue('both');
  await expect(items).toHaveCount(9);
  await tool.selectOption('Trend line');await click(.25,.4);
  await setScale(first,'normal');await click(.6,.6);
  await expect(items).toHaveCount(9);
  await page.keyboard.press('Escape');
  await expect.poll(async()=>(await saved()).charts[0].drawings.map(d=>d.scale))
    .toEqual(['linear','log','linear','linear','log','both','both','both','both']);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});
