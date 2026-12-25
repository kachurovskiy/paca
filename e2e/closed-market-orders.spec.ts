import { expect, test } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';
import { openPortfolio, openTerminal } from './support/portfolio';

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} submits and cancels weekend orders and stops using snapshots without streaming trades`,async({page})=>{
  const broker=new BrokerFixture();broker.now=Date.parse('2026-09-19T13:00:00Z');broker.quoteTimestamp='2026-09-18T19:55:00Z';
  broker.quote=()=>{};
  broker.positions=[{symbol:'SPY',qty:'10',side:'long',avg_entry_price:'100',current_price:'101.2',market_value:'1012',unrealized_pl:'12',unrealized_plpc:'.012'}];
  await broker.install(page,standalone);
  await page.route('**/v2/clock',route=>route.fulfill({json:{is_open:false,timestamp:new Date(broker.now).toISOString(),next_open:'2026-09-21T13:30:00Z',next_close:'2026-09-21T20:00:00Z'}}));
  await broker.connected(page);await openPortfolio(page);
  await page.getByRole('button',{name:'Add stop',exact:true}).click();
  const stopDialog=page.getByRole('dialog',{name:'Add stop for SPY'});
  await expect(stopDialog).toContainText('Last known price');await expect(stopDialog).toContainText('Submit to Alpaca now');
  await stopDialog.getByLabel('Stop price').fill('98');
  await stopDialog.getByRole('button',{name:'Submit stop',exact:true}).click();
  await expect(stopDialog).toHaveCount(0);
  expect(broker.writes).toHaveLength(1);
  expect(broker.writes[0].body).toMatchObject({type:'stop',side:'sell',qty:'10',stop_price:'98',time_in_force:'gtc',extended_hours:false});
  // The broker can accept a request without routing it until the next eligible session.
  broker.orders[0].status='accepted';
  await page.reload();await unlock(page);await broker.ready(page);await openPortfolio(page,'Orders');
  const row=page.locator('#portfolio-orders tbody tr').filter({hasText:'SPY'});
  await expect(row).toContainText('accepted');expect(broker.writes).toHaveLength(1);
  broker.deferCancellation=true;
  await row.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(row).toContainText('pending cancel');
  expect(broker.writes).toHaveLength(2);expect(broker.writes[1].method).toBe('DELETE');
  // A requested cancellation is not treated as a completed cancellation.
  await expect(page.getByRole('button',{name:'Add stop',exact:true})).toHaveCount(0);
  broker.orders[0].status='canceled';broker.deferCancellation=false;
  await page.getByRole('button',{name:'Reconcile',exact:true}).click();
  await expect(row).toHaveCount(0);
  await openTerminal(page);
  await page.getByLabel('Attach stop loss',{exact:true}).check();
  await page.getByLabel('Stop loss price').fill('97');
  await page.locator('.buy-button').click();
  await expect.poll(()=>broker.writes.length).toBe(3);
  expect(broker.writes[2].body).toMatchObject({type:'market',side:'buy',qty:'1',order_class:'oto',stop_loss:{stop_price:'97'},extended_hours:false});
  // A normal limit can be queued too, or explicitly opted into extended execution.
  broker.orders[1].status='canceled';
  await page.getByRole('button',{name:'Reconcile',exact:true}).click();
  await page.getByLabel('Attach stop loss',{exact:true}).uncheck();
  await page.getByRole('button',{name:'Limit',exact:true}).click();await page.getByLabel('Limit price',{exact:true}).fill('100');
  await page.getByLabel('Extended hours',{exact:true}).check();
  await page.locator('.buy-button').click();await expect.poll(()=>broker.writes.length).toBe(4);
  expect(broker.writes[3].body).toMatchObject({type:'limit',limit_price:'100',extended_hours:true});
  expect(broker.errors).toEqual([]);
});

test('Portfolio can submit a holiday close using the last known price',async({page})=>{
  const broker=new BrokerFixture();broker.now=Date.parse('2026-12-25T15:00:00Z');broker.quoteTimestamp='2026-12-24T17:55:00Z';
  broker.positions=[{symbol:'SPY',qty:'10',side:'long',avg_entry_price:'100',current_price:'101.2',market_value:'1012',unrealized_pl:'12',unrealized_plpc:'.012'}];
  await broker.install(page);
  await page.route('**/v2/clock',route=>route.fulfill({json:{is_open:false,timestamp:new Date(broker.now).toISOString(),next_open:'2026-12-28T14:30:00Z',next_close:'2026-12-28T21:00:00Z'}}));
  await broker.connected(page);await openPortfolio(page);
  await page.locator('#portfolio-positions').getByRole('button',{name:'Close',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Close SPY position'});
  await expect(dialog).toContainText('Submit to Alpaca now');await expect(dialog).toContainText('last known prices');
  await dialog.getByRole('button',{name:'Close position',exact:true}).click();
  await expect(dialog).toHaveCount(0);expect(broker.writes).toHaveLength(1);
  expect(broker.writes[0].body).toMatchObject({side:'sell',type:'market',qty:'10',extended_hours:false});
  expect(broker.errors).toEqual([]);
});
