import { openPortfolio, openTerminal, filterPortfolio } from './support/portfolio';
import { expect, test, type Page } from '@playwright/test';
import { BrokerFixture } from './support/broker';

const rawOrder = (id: string, symbol='SPY', status='filled') => ({id,symbol,status,side:'buy',type:'limit',qty:'10',filled_qty:status==='filled'?'10':'0',
  submitted_at:'2025-01-02T14:00:00Z',updated_at:'2025-01-02T14:01:00Z',filled_at:status==='filled'?'2025-01-02T14:01:00Z':undefined,
  client_order_id:id,time_in_force:'gtc',limit_price:'99.50',filled_avg_price:status==='filled'?'98.75':undefined});
const historyRequests = (broker: BrokerFixture) => broker.requests.filter(url=>url.pathname==='/v2/orders'&&url.searchParams.get('status')==='all');
const panel = (page: Page) => page.getByRole('region',{name:'Stock orders',exact:true});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} chart orders include older fills, cancellations and attached orders and follow the selected stock`,async({page},info)=>{
  const broker = new BrokerFixture();
  const open = rawOrder('old-gtc','SPY','new');
  open.submitted_at='2024-01-01T14:00:00Z';
  const canceled={...rawOrder('partially-canceled','SPY','canceled'),filled_qty:'4.000001',filled_avg_price:'99.125'};
  const parent={...rawOrder('parent'),legs:[{...rawOrder('attached-stop','SPY','canceled'),side:'sell',type:'stop',stop_price:'95',limit_price:undefined}]};
  // The account's latest 100 closed orders are all QQQ; SPY needs its own history query.
  broker.orders=[open,canceled,parent,...Array.from({length:120},(_,i)=>({...rawOrder(`recent-${i}`,'QQQ'),submitted_at:'2026-09-17T14:00:00Z'}))];
  await broker.install(page,standalone);await broker.connected(page);
  await openPortfolio(page,'Orders');
  await expect(panel(page).locator('tbody tr')).toHaveCount(1);
  expect(historyRequests(broker)).toHaveLength(0);
  await openTerminal(page);
  await page.getByRole('button',{name:'Orders for SPY',exact:true}).click();
  await expect(page.getByLabel('Portfolio symbol')).toHaveValue('SPY');
  await expect(page).toHaveURL(/#portfolio$/);
  await expect(page.locator('.workspace')).toHaveCount(0);
  await expect(page.getByLabel('Order status')).toHaveValue('all');
  await expect(panel(page).locator('[data-order-id="parent"]')).toContainText('$98.75');
  await expect(panel(page).locator('[data-order-id="partially-canceled"]')).toContainText('4.000001 / 10');
  await expect(panel(page).locator('[data-order-id="attached-stop"]')).toContainText('Attached order');
  await expect(panel(page).locator('tbody tr')).toHaveCount(4);
  await expect(panel(page).getByRole('button',{name:'Cancel',exact:true})).toHaveCount(1);
  await page.screenshot({path:info.outputPath('stock-order-history.png')});
  expect(historyRequests(broker).at(-1)?.searchParams.get('symbols')).toBe('SPY');
  expect(broker.writes).toEqual([]);
  await page.getByLabel('Order status').selectOption('past');
  await expect(panel(page).locator('tbody tr')).toHaveCount(3);
  await expect(panel(page).getByRole('button',{name:'Cancel',exact:true})).toHaveCount(0);
  await openTerminal(page);
  await page.getByRole('button',{name:'Orders for QQQ',exact:true}).click();
  await expect(panel(page).locator('[data-order-id="parent"]')).toHaveCount(0);
  await expect(panel(page).locator('tbody tr')).toHaveCount(100);
  await expect(page.getByLabel('Portfolio symbol')).toHaveValue('QQQ');
  await openTerminal(page);
  await page.getByRole('button',{name:'Orders for SPY',exact:true}).click();
  await page.getByLabel('Order status').selectOption('working');
  await expect(panel(page).locator('tbody tr')).toHaveCount(1);
  await panel(page).getByRole('button',{name:'Cancel',exact:true}).click();
  await expect.poll(()=>open.status).toBe('canceled');
  expect(broker.writes.map(write=>[write.method,write.path])).toEqual([['DELETE','/v2/orders/old-gtc']]);
  expect(broker.errors).toEqual([]);
});

test('order history pages equal timestamps without gaps, preserves rows on failure, and retries older orders',async({page})=>{
  const broker=new BrokerFixture();
  broker.orders=Array.from({length:105},(_,i)=>rawOrder(`same-time-${String(i).padStart(3,'0')}`));
  await broker.install(page);let fail=true;
  await page.route('**/v2/orders?*',route=>{
    const query=new URL(route.request().url()).searchParams;
    if(query.has('before_order_id')&&fail)return route.fulfill({status:503,json:{message:'History temporarily unavailable'}});
    return route.fallback();
  });
  await broker.connected(page);await page.getByRole('button',{name:'Orders for SPY',exact:true}).click();
  await expect(panel(page).locator('tbody tr')).toHaveCount(100);
  const table=panel(page).locator('.order-table');
  await table.evaluate(element=>{element.scrollTop=500;});
  await expect.poll(()=>table.evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
  const heading=panel(page).getByRole('columnheader',{name:'Submitted',exact:true});
  await expect(heading).toBeInViewport();
  expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual((await panel(page).locator('.order-controls').boundingBox())!.y+(await panel(page).locator('.order-controls').boundingBox())!.height);
  await panel(page).getByRole('button',{name:'Load older',exact:true}).click();
  await expect(panel(page).getByRole('alert')).toBeVisible();
  await expect(panel(page).locator('tbody tr')).toHaveCount(100);
  fail=false;
  await panel(page).getByRole('button',{name:'Load older',exact:true}).click();
  await expect(panel(page).locator('tbody tr')).toHaveCount(105);
  await expect(panel(page).locator('[data-order-id="same-time-000"]')).toBeAttached();
  await expect(panel(page).getByRole('button',{name:'Load older',exact:true})).toHaveCount(0);
  await expect(panel(page).getByRole('alert')).toHaveCount(0);
  expect(historyRequests(broker).at(-1)?.searchParams.get('before_order_id')).toBe('same-time-005');
  await filterPortfolio(page,'');
  await expect.poll(()=>historyRequests(broker).at(-1)?.searchParams.has('symbols')).toBe(false);
  await expect(panel(page).locator('tbody tr')).toHaveCount(100);
  await panel(page).getByRole('button',{name:'Refresh',exact:true}).click();
  await expect.poll(()=>historyRequests(broker).filter(url=>!url.searchParams.has('symbols')).length).toBe(2);
  expect(broker.writes).toEqual([]);expect(broker.errors).toEqual([]);
});

test('switching charts during a history request never shows the previous stock and small screens keep controls usable',async({page},info)=>{
  const broker=new BrokerFixture();broker.orders=[rawOrder('spy'),rawOrder('qqq','QQQ')];
  await broker.install(page);
  let release!:()=>void;const pending=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/v2/orders?*',async route=>{
    const query=new URL(route.request().url()).searchParams;
    if(query.get('status')==='all'&&query.get('symbols')==='SPY')await pending;
    await route.fallback();
  });
  await broker.connected(page);await page.getByRole('button',{name:'Orders for SPY',exact:true}).click();
  await expect(panel(page).getByRole('status')).toHaveText('Loading…');
  await openTerminal(page);
  await page.getByRole('button',{name:'Orders for QQQ',exact:true}).click();
  await expect(panel(page).locator('[data-order-id="qqq"]')).toBeVisible();
  release();
  await expect(panel(page).getByRole('status')).toHaveText('1 shown');
  await expect(panel(page).locator('[data-order-id="spy"]')).toHaveCount(0);
  await page.setViewportSize({width:390,height:844});
  await panel(page).getByLabel('Order status').selectOption('past');
  await expect(panel(page).locator('[data-order-id="qqq"]')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await panel(page).screenshot({path:info.outputPath('stock-orders-mobile.png')});
  expect(broker.writes).toEqual([]);expect(broker.errors).toEqual([]);
});
