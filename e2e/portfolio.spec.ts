import { expect, test } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';
import { filterPortfolio, openPortfolio, openTerminal } from './support/portfolio';

const holdings=[
  {symbol:'SPY',qty:'10',side:'long',avg_entry_price:'100',current_price:'101.2',market_value:'1012',unrealized_pl:'12',unrealized_plpc:'.012'},
  {symbol:'QQQ',qty:'-3',side:'short',avg_entry_price:'110',current_price:'101.2',market_value:'-303.6',unrealized_pl:'26.4',unrealized_plpc:'.08'},
];

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} Portfolio groups management tabs and chart shortcuts preserve stock and timeframe`,async({page},info)=>{
  const broker=new BrokerFixture();broker.positions=holdings;
  await broker.install(page,standalone);await broker.connected(page);
  await page.getByLabel('Chart timeframe',{exact:true}).selectOption('15Min');
  await expect(page.locator('.trading-dock')).toHaveCount(0);
  await page.getByRole('button',{name:'Position for SPY',exact:true}).click();
  await expect(page).toHaveURL(/#portfolio$/);
  await expect(page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'portfolio',exact:true})).toHaveCount(1);
  await expect(page.getByRole('tab',{selected:true})).toHaveText('Positions 1');
  await expect(page.getByLabel('Portfolio symbol')).toHaveValue('SPY');
  await expect(page.locator('.portfolio-table tbody tr')).toHaveCount(1);
  await filterPortfolio(page,'');
  await expect(page.locator('.portfolio-table tbody tr')).toHaveCount(2);
  await page.screenshot({path:info.outputPath('portfolio-desktop.png'),fullPage:true});
  await page.locator('.portfolio-table').getByRole('button',{name:'SPY',exact:true}).click();
  await expect(page).toHaveURL(/#terminal$/);
  await expect(page.getByLabel('Chart timeframe',{exact:true})).toHaveValue('15Min');
  await page.getByRole('button',{name:'Orders for QQQ',exact:true}).click();
  await expect(page.getByRole('tab',{selected:true})).toHaveText('Orders 0');
  await expect(page.getByLabel('Portfolio symbol')).toHaveValue('QQQ');
  await expect(page.getByLabel('Order status')).toHaveValue('all');
  await page.getByRole('tab',{name:/^Positions /}).click();
  await expect(page.locator('.portfolio-table tbody')).toContainText('SHORT');
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('tab',{name:/^Alerts /}).click();
  await expect(page.getByRole('tabpanel')).toContainText('No alerts for QQQ');
  await page.getByRole('tab',{name:/^Alerts /}).press('Home');
  await expect(page.getByRole('tab',{selected:true})).toHaveText('Positions 1');
  await page.getByRole('tab',{name:/^Positions /}).press('End');
  await page.screenshot({path:info.outputPath('portfolio-mobile.png'),fullPage:true});
  await page.reload();await unlock(page);await broker.ready(page);
  await expect(page.getByRole('region',{name:'Portfolio',exact:true})).toBeVisible();
  expect(broker.writes).toEqual([]);expect(broker.errors).toEqual([]);
});

test('price alerts keep watching across Portfolio and Performance navigation, rearm and remove',async({page})=>{
  const broker=new BrokerFixture();await broker.install(page);await broker.connected(page);
  await page.getByRole('button',{name:'Alert',exact:true}).click();
  await page.getByLabel('Alert price').fill('103');await page.getByLabel('Alert condition').selectOption('up');
  await page.getByRole('button',{name:'Create alert',exact:true}).click();
  await page.getByRole('button',{name:'Alerts for SPY',exact:true}).click();
  const row=page.locator('.portfolio-table tbody tr').filter({hasText:'Crossing up'});
  await expect(row).toContainText('Watching');
  broker.tradePrice=104;await broker.advance(page,1000);
  await expect(row).toContainText('Triggered');
  await row.getByRole('button',{name:'Rearm',exact:true}).click();
  await expect(row).toContainText('Watching');
  broker.tradePrice=101;await broker.advance(page,1000);
  await expect(row.locator('.alert-price')).toHaveText('$101.00');
  await page.getByRole('button',{name:'Dismiss notification'}).click();
  await page.getByRole('link',{name:'performance',exact:true}).click();
  broker.tradePrice=104;await broker.advance(page,1000);
  await expect(page.locator('.workspace-notice')).toContainText('Price alert: SPY crossed $103.00');
  await openPortfolio(page,'Alerts');await expect(row).toContainText('Triggered');
  await row.getByRole('button',{name:'Remove',exact:true}).click();
  await openTerminal(page);
  await expect(page.getByRole('button',{name:'Alerts for SPY',exact:true})).toHaveText('Alerts 0');
  expect(broker.writes).toEqual([]);expect(broker.errors).toEqual([]);
});

test('Portfolio can load directly and live position closes remain locked until armed',async({page})=>{
  const broker=new BrokerFixture();broker.positions=holdings;
  await broker.install(page);await page.evaluate(()=>location.hash='#portfolio');
  await broker.connect(page,'live');await broker.ready(page,'live');
  const row=page.locator('.portfolio-table tbody tr').filter({hasText:'SPY'});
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
