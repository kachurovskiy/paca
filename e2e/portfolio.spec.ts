import { expect, test } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';
import { filterPortfolio, openPortfolio, openTerminal } from './support/portfolio';
import { chartLabels } from './support/chart-labels';

const holdings=[
  {symbol:'SPY',qty:'10',side:'long',avg_entry_price:'100',current_price:'101.2',market_value:'1012',unrealized_pl:'12',unrealized_plpc:'.012'},
  {symbol:'QQQ',qty:'-3',side:'short',avg_entry_price:'110',current_price:'101.2',market_value:'-303.6',unrealized_pl:'26.4',unrealized_plpc:'.08'},
];

test('simultaneous alerts display every crossing and notify once per event',async({page})=>{
  await page.addInitScript(()=>{
    const messages:string[]=[];
    Object.assign(window,{alertMessages:messages,Notification:class {
      static permission='granted';
      constructor(_title:string,options:NotificationOptions){messages.push(options.body??'');}
    }});
  });
  const broker=new BrokerFixture();await broker.install(page);await broker.connected(page);
  for(const price of ['103','104']){
    await page.getByRole('button',{name:'Alert',exact:true}).click();
    await page.getByLabel('Alert price').fill(price);await page.getByLabel('Alert condition').selectOption('up');
    await page.getByRole('button',{name:'Create alert',exact:true}).click();
  }
  broker.tradePrice=105;await broker.advance(page,1000);
  await expect(page.locator('.workspace-notice')).toContainText('SPY crossed $103.00');
  await expect(page.locator('.workspace-notice')).toContainText('SPY crossed $104.00');
  const messages=()=>page.evaluate(()=>(window as unknown as {alertMessages:string[]}).alertMessages);
  await expect.poll(messages).toEqual(['SPY crossed $103.00.','SPY crossed $104.00.']);
  await broker.advance(page,1000);expect(await messages()).toHaveLength(2);
  expect(broker.writes).toEqual([]);expect(broker.errors).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} Portfolio shows all panels, filters them together and chart shortcuts focus the requested section`,async({page},info)=>{
  const broker=new BrokerFixture();broker.positions=holdings;
  broker.orders=['SPY','QQQ'].map(symbol=>({id:symbol,symbol,status:'new',side:'buy',type:'limit',qty:'1',filled_qty:'0',
    submitted_at:'2025-01-02T14:00:00Z',updated_at:'2025-01-02T14:00:00Z',client_order_id:symbol,time_in_force:'gtc',limit_price:'99.50'}));
  await broker.install(page,standalone);await broker.connected(page);
  await page.getByRole('button',{name:'Alert',exact:true}).click();
  await page.getByLabel('Alert price').fill('120');
  await page.getByRole('button',{name:'Create alert',exact:true}).click();
  await page.getByLabel('Chart timeframe',{exact:true}).selectOption('15Min');
  await expect(page.locator('.trading-dock')).toHaveCount(0);
  await page.getByRole('button',{name:'Position for SPY',exact:true}).click();
  await expect(page).toHaveURL(/#portfolio$/);
  const positions=page.getByRole('region',{name:'Positions',exact:true}),orders=page.getByRole('region',{name:'Orders',exact:true}),alerts=page.getByRole('region',{name:'Alerts',exact:true});
  await expect(positions.getByRole('heading')).toBeFocused();
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.getByLabel('Portfolio symbol')).toHaveValue('SPY');
  for(const section of [positions,orders,alerts])await expect(section.locator('tbody tr')).toHaveCount(1);
  await expect(alerts).toContainText('$120.00');
  expect(broker.requests.filter(url=>url.pathname==='/v2/orders'&&url.searchParams.get('status')==='all')).toHaveLength(0);
  await filterPortfolio(page,'');
  await expect(positions.locator('tbody tr')).toHaveCount(2);
  await expect(orders.locator('tbody tr')).toHaveCount(2);
  await page.setViewportSize({width:2160,height:1100});
  for(const section of [positions,orders,alerts])await expect(section.getByRole('heading')).toBeInViewport();
  const positionBox=(await positions.boundingBox())!,orderBox=(await orders.boundingBox())!,alertBox=(await alerts.boundingBox())!;
  expect(alertBox.x).toBeGreaterThan(positionBox.x+positionBox.width);
  expect(alertBox.y).toBe(positionBox.y);
  expect(orderBox.y).toBeGreaterThan(positionBox.y+positionBox.height);
  expect((await page.locator('.trading-portfolio').boundingBox())!.width).toBeGreaterThan(2000);
  await page.screenshot({path:info.outputPath('portfolio-desktop.png'),fullPage:true});
  await positions.getByRole('button',{name:'SPY',exact:true}).click();
  await expect(page).toHaveURL(/#terminal$/);
  await expect(page.getByLabel('Chart timeframe',{exact:true})).toHaveValue('15Min');
  await page.getByRole('button',{name:'Orders for QQQ',exact:true}).click();
  await expect(orders.getByRole('heading')).toBeFocused();
  await expect(page.getByLabel('Portfolio symbol')).toHaveValue('QQQ');
  await expect(page.getByLabel('Order status')).toHaveValue('all');
  await expect(positions.locator('tbody')).toContainText('SHORT');
  await expect(orders.locator('tbody tr')).toHaveCount(1);
  await expect(orders.locator('tbody')).toContainText('QQQ');
  await expect(alerts).toContainText('No alerts for QQQ');
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect((await alerts.boundingBox())!.y).toBeGreaterThan((await orders.boundingBox())!.y);
  await openTerminal(page);
  await page.getByRole('button',{name:'Alerts for QQQ',exact:true}).click();
  await expect(alerts.getByRole('heading')).toBeFocused();
  await expect(alerts.getByRole('heading')).toBeInViewport();
  await page.screenshot({path:info.outputPath('portfolio-mobile.png'),fullPage:true});
  await page.reload();await unlock(page);await broker.ready(page);
  for(const section of [positions,orders,alerts])await expect(section).toBeVisible();
  expect(broker.writes).toEqual([]);expect(broker.errors).toEqual([]);
});

test('price alerts keep watching across Portfolio and Performance navigation, rearm and remove',async({page})=>{
  const broker=new BrokerFixture();await broker.install(page);await broker.connected(page);
  const labels=await chartLabels(page,'[data-chart-id="chart-1"] .chart-canvas');
  const otherLabels=await chartLabels(page,'[data-chart-id="chart-2"] .chart-canvas');
  const chart=page.locator('[data-chart-id="chart-1"]');
  await page.getByRole('button',{name:'Alert',exact:true}).click();
  await page.getByLabel('Alert price').fill('103');await page.getByLabel('Alert condition').selectOption('up');
  await page.getByRole('button',{name:'Create alert',exact:true}).click();
  await expect.poll(()=>labels.evaluate(p=>p.has('Alert ↑ $103.00'))).toBe(true);
  await page.getByLabel('Fit loaded history for QQQ').click();
  await expect.poll(()=>otherLabels.evaluate(p=>p.size)).toBeGreaterThan(0);
  expect(await otherLabels.evaluate(p=>[...p].some(t=>t.startsWith('Alert ')))).toBe(false);
  await chart.getByRole('button',{name:'Replay',exact:true}).click();
  await expect(chart.getByRole('button',{name:'Exit replay',exact:true})).toBeVisible();
  await labels.evaluate(p=>p.clear());
  await page.setViewportSize({width:1438,height:1100});
  await expect.poll(()=>labels.evaluate(p=>p.size)).toBeGreaterThan(0);
  expect(await labels.evaluate(p=>[...p].some(t=>t.startsWith('Alert ')))).toBe(false);
  await chart.getByRole('button',{name:'Exit replay',exact:true}).click();
  await expect.poll(()=>labels.evaluate(p=>p.has('Alert ↑ $103.00'))).toBe(true);
  await page.getByRole('button',{name:'Alerts for SPY',exact:true}).click();
  const row=page.locator('#portfolio-alerts tbody tr').filter({hasText:'Crossing up'});
  await expect(row).toContainText('Watching');
  broker.tradePrice=104;await broker.advance(page,1000);
  await expect(row).toContainText('Triggered');
  await labels.evaluate(p=>p.clear());await openTerminal(page);
  await expect.poll(()=>labels.evaluate(p=>p.size)).toBeGreaterThan(0);
  expect(await labels.evaluate(p=>[...p].some(t=>t.startsWith('Alert ')))).toBe(false);
  await openPortfolio(page,'Alerts');
  await row.getByRole('button',{name:'Rearm',exact:true}).click();
  await expect(row).toContainText('Watching');
  await openTerminal(page);
  await expect.poll(()=>labels.evaluate(p=>p.has('Alert ↑ $103.00'))).toBe(true);
  await openPortfolio(page,'Alerts');
  broker.tradePrice=101;await broker.advance(page,1000);
  await expect(row.locator('.alert-price')).toHaveText('$101.00');
  await page.getByRole('button',{name:'Dismiss notification'}).click();
  await page.getByRole('link',{name:'performance',exact:true}).click();
  broker.tradePrice=104;await broker.advance(page,1000);
  await expect(page.locator('.workspace-notice')).toContainText('Price alert: SPY crossed $103.00');
  await openPortfolio(page,'Alerts');await expect(row).toContainText('Triggered');
  await row.getByRole('button',{name:'Remove',exact:true}).click();
  await labels.evaluate(p=>p.clear());
  await openTerminal(page);
  await expect(page.getByRole('button',{name:'Alerts for SPY',exact:true})).toHaveText('Alerts 0');
  await expect.poll(()=>labels.evaluate(p=>p.size)).toBeGreaterThan(0);
  expect(await labels.evaluate(p=>[...p].some(t=>t.startsWith('Alert ')))).toBe(false);
  expect(broker.writes).toEqual([]);expect(broker.errors).toEqual([]);
});

test('Portfolio can load directly and live position closes remain locked until armed',async({page})=>{
  const broker=new BrokerFixture();broker.positions=holdings;
  await broker.install(page);await page.evaluate(()=>location.hash='#portfolio');
  await broker.connect(page,'live');await broker.ready(page,'live');
  const row=page.locator('#portfolio-positions tbody tr').filter({hasText:'SPY'});
  await expect(row.getByRole('button',{name:'Close',exact:true})).toBeDisabled();
  await page.getByLabel('Enable live trading').check();
  await row.getByRole('button',{name:'Close',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Close SPY position'});
  await dialog.getByLabel('Order type').selectOption('limit');
  await dialog.getByLabel('Limit price').fill('102');
  await dialog.getByLabel('Extended hours').check();
  await dialog.getByRole('button',{name:'Close position',exact:true}).click();
  await expect.poll(()=>broker.writes.length).toBe(1);
  expect(broker.writes[0].body).toMatchObject({symbol:'SPY',side:'sell',qty:'10',type:'limit',limit_price:'102',time_in_force:'day',extended_hours:true});
  await expect(dialog).toHaveCount(0);expect(broker.errors).toEqual([]);
});
