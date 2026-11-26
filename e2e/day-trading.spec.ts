import { expect, test } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';

test('six independent charts, indicators, replay, alerts and encrypted layout persist', async ({page},info)=>{
  const broker=new BrokerFixture();await broker.install(page);await broker.connected(page);
  await page.getByRole('button',{name:'6 charts',exact:true}).click();
  await expect(page.locator('.chart-pane')).toHaveCount(6);
  await expect(page.locator('.chart-overlay')).toHaveCount(0);
  const before=(await page.locator('[data-chart-id="chart-1"]').boundingBox())!;
  const divider=(await page.getByRole('separator',{name:'Resize chart columns',exact:true}).first().boundingBox())!;
  await page.mouse.move(divider.x+divider.width/2,divider.y+50);await page.mouse.down();await page.mouse.move(divider.x+divider.width/2+50,divider.y+50,{steps:5});await page.mouse.up();
  await expect.poll(async()=>(await page.locator('[data-chart-id="chart-1"]').boundingBox())!.width).toBeGreaterThan(before.width+30);
  await expect(page.getByRole('link',{name:'robots',exact:true})).toHaveCount(0);
  await expect(page.getByRole('link',{name:'scanner',exact:true})).toHaveCount(0);
  expect(broker.requests.some(u=>/screener|corporate-actions|\/v2\/assets$/.test(u.pathname))).toBe(false);
  await page.locator('[data-chart-id="chart-2"] .chart-symbol').click();
  await page.getByLabel('Chart ticker',{exact:true}).fill('AMD');await page.getByLabel('Chart ticker',{exact:true}).press('Enter');
  await page.getByRole('button',{name:'1m',exact:true}).click();
  await expect(page.locator('[data-chart-id="chart-2"] .chart-heading')).toContainText('AMD');
  await expect(page.locator('[data-chart-id="chart-1"] .chart-heading')).toContainText('SPY');
  await page.locator('.indicators-trigger').click();await page.getByLabel('Search indicators').fill('Relative Strength Index');
  await page.locator('.indicator-result').filter({hasText:'Relative Strength Index'}).first().click();
  await page.getByLabel('Close indicators').click();
  await expect(page.locator('[data-chart-id="chart-2"] .indicator-legend')).toContainText('RSI');
  await page.screenshot({path:info.outputPath('six-charts.png'),fullPage:true});
  await page.locator('[data-chart-id="chart-2"]').getByRole('button',{name:'Maximize AMD',exact:true}).click();
  await page.getByRole('button',{name:'Replay',exact:true}).click();
  await expect(page.locator('.buy-button')).toBeDisabled();
  await page.getByLabel('Next candle').click();await page.getByRole('button',{name:'Exit replay',exact:true}).click();
  await expect(page.locator('.buy-button')).toBeEnabled();
  await page.getByRole('button',{name:'Restore charts',exact:true}).click();
  await page.getByRole('button',{name:'＋ Alert',exact:true}).click();await page.getByLabel('Alert price').fill('102');await page.getByRole('button',{name:'Create alert',exact:true}).click();
  broker.tradePrice=102.5;await broker.advance(page,1000);await expect(page.locator('.workspace-notice')).toContainText('Price alert: AMD');
  await page.waitForTimeout(400);await page.reload();await unlock(page);await broker.ready(page);
  await expect(page.locator('.chart-pane')).toHaveCount(6);await expect(page.locator('[data-chart-id="chart-2"] .indicator-legend')).toContainText('RSI');
  expect(broker.errors).toEqual([]);
});

test('quick long, short, cover and duplicate clicks use the correct broker side',async({page})=>{
  const broker=new BrokerFixture();await broker.install(page);await broker.connected(page);
  await page.getByLabel('Order quantity').fill('10');await page.locator('.buy-button').dblclick();
  await expect.poll(()=>broker.writes.filter(w=>w.method==='POST').length).toBe(1);
  expect(broker.writes[0].body).toMatchObject({symbol:'SPY',side:'buy',qty:'10',type:'market'});
  broker.orders[0].status='filled';broker.orders[0].filled_qty='10';
  broker.positions=[{symbol:'SPY',qty:'10',side:'long',avg_entry_price:'100',current_price:'101.2',market_value:'1012',unrealized_pl:'12',unrealized_plpc:'.012'}];
  await page.getByRole('button',{name:'Reconcile',exact:true}).click();await expect(page.getByRole('button',{name:'Close 100%',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'Close 100%',exact:true}).click();await expect.poll(()=>broker.writes.length).toBe(2);
  expect(broker.writes[1].body).toMatchObject({symbol:'SPY',side:'sell',qty:'10'});
  broker.orders[1].status='filled';broker.orders[1].filled_qty='10';broker.positions=[];
  await page.getByRole('button',{name:'Reconcile',exact:true}).click();await expect(page.locator('.sell-button')).toBeEnabled();
  await page.locator('.sell-button').click();await expect.poll(()=>broker.writes.length).toBe(3);
  expect(broker.writes[2].body).toMatchObject({symbol:'SPY',side:'sell',qty:'10'});
  broker.orders[2].status='filled';broker.orders[2].filled_qty='10';broker.positions=[{symbol:'SPY',qty:'-10',side:'short',avg_entry_price:'102',current_price:'101.2',market_value:'-1012',unrealized_pl:'8',unrealized_plpc:'.008'}];
  await page.getByRole('button',{name:'Reconcile',exact:true}).click();await page.getByRole('button',{name:'Close 100%',exact:true}).click();await expect.poll(()=>broker.writes.length).toBe(4);
  expect(broker.writes[3].body).toMatchObject({symbol:'SPY',side:'buy',qty:'10'});expect(broker.errors).toEqual([]);
});

test('short eligibility and uncertain submissions prevent another broker write',async({page})=>{
  const broker=new BrokerFixture();await broker.install(page);await broker.connected(page);
  await page.route('**/v2/assets/SPY',route=>route.fulfill({json:{symbol:'SPY',status:'active',tradable:true,shortable:false,easy_to_borrow:false}}));
  await page.locator('.sell-button').click();await expect(page.locator('.trade-feedback')).toContainText('easy-to-borrow');expect(broker.writes).toHaveLength(0);
  await page.unroute('**/v2/assets/SPY');broker.loseNextResponse=true;broker.hideOrders=true;
  await page.locator('.buy-button').click();await expect(page.locator('.trade-feedback')).toContainText('uncertain');
  await page.locator('.buy-button').click();await expect(page.locator('.trade-feedback')).toContainText('Reconcile uncertain');
  expect(broker.writes).toHaveLength(1);
});

test('small screens retain usable charts and trading without document overflow',async({page})=>{
  await page.setViewportSize({width:390,height:844});const broker=new BrokerFixture();await broker.install(page);await broker.connected(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();await expect(page.locator('.chart-pane')).toHaveCount(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.getByLabel('Order quantity')).toBeVisible();expect(broker.errors).toEqual([]);
});
