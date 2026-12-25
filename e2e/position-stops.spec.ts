import { expect, test } from '@playwright/test';
import { BrokerFixture, DATES, unlock } from './support/broker';
import { openPortfolio } from './support/portfolio';

const holding=(short=false,qty=10)=>({symbol:'SPY',qty:String(short?-qty:qty),side:short?'short':'long',avg_entry_price:'100',current_price:'101.2',market_value:String(qty*101.2),unrealized_pl:'12',unrealized_plpc:'.012'});
const daily=DATES.map(date=>({t:`${date}T04:00:00Z`,o:101.2,h:102.2,l:100.2,c:101.2,v:10000}));

for(const standalone of [false,true])for(const short of [false,true])test(`${standalone?'standalone':'development'} adds an editable volatility stop to a ${short?'short':'long'} position and cancels it before a full close`,async({page},info)=>{
  const broker=new BrokerFixture();broker.positions=[holding(short)];await broker.install(page,standalone);
  let dailyReads=0;
  await page.route('**/v2/stocks/SPY/bars?*',route=>{
    if(new URL(route.request().url()).searchParams.get('timeframe')!=='1Day')return route.fallback();
    dailyReads++;return route.fulfill({json:{bars:daily,next_page_token:null}});
  });
  await broker.connected(page);await openPortfolio(page);
  const row=page.locator('#portfolio-positions tbody tr').filter({hasText:'SPY'});
  expect(dailyReads).toBe(0);
  await row.getByRole('button',{name:'Add stop',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Add stop for SPY'});
  await expect(dialog).toContainText('14-day average true range');
  await expect(dialog.getByLabel('Stop price')).toHaveValue(short?'105.2':'97.2');
  await expect(dialog.getByLabel('Stop duration')).toHaveValue('gtc');
  await dialog.getByLabel('Stop price').fill(short?'104':'98');
  await dialog.screenshot({path:info.outputPath('add-stop.png')});
  await dialog.getByRole('button',{name:'Submit stop',exact:true}).evaluate(button=>{(button as HTMLButtonElement).click();(button as HTMLButtonElement).click();});
  await expect(dialog).toHaveCount(0);
  await expect(row.getByRole('button',{name:'View stop',exact:true})).toBeVisible();
  expect(broker.writes).toHaveLength(1);
  expect(broker.writes[0].body).toMatchObject({symbol:'SPY',side:short?'buy':'sell',qty:'10',type:'stop',stop_price:short?'104':'98',time_in_force:'gtc',extended_hours:false});
  expect(dailyReads).toBe(1);
  await page.reload();await unlock(page);await broker.ready(page);
  await expect(row.getByRole('button',{name:'Add stop',exact:true})).toHaveCount(0);
  await row.getByRole('button',{name:'View stop',exact:true}).click();
  await expect(page.getByLabel('Portfolio symbol')).toHaveValue('SPY');
  await expect(page.locator('#portfolio-orders').getByRole('heading')).toBeFocused();
  await expect(page.locator('#portfolio-orders tbody')).toContainText(short?'$104':'$98');
  await row.getByRole('button',{name:short?'Cover':'Close',exact:true}).click();
  await page.getByRole('dialog',{name:`${short?'Cover':'Close'} SPY position`}).getByRole('button',{name:short?'Cover position':'Close position',exact:true}).click();
  await expect.poll(()=>broker.writes.length).toBe(3);
  expect(broker.writes[1]).toMatchObject({method:'DELETE',path:'/v2/orders/order-1'});
  expect(broker.writes[2].body).toMatchObject({type:'market',qty:'10',side:short?'buy':'sell'});
  expect(broker.errors).toEqual([]);
});

test('a late daily suggestion preserves edits and reopening reuses cached candles',async({page})=>{
  const broker=new BrokerFixture();broker.positions=[holding()];await broker.install(page);
  let release!:()=>void;const reads:URL[]=[],pending=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/v2/stocks/SPY/bars?*',async route=>{
    if(new URL(route.request().url()).searchParams.get('timeframe')!=='1Day')return route.fallback();
    reads.push(new URL(route.request().url()));await pending;await route.fulfill({json:{bars:daily,next_page_token:null}});
  });
  await broker.connected(page);await openPortfolio(page);
  const add=page.getByRole('button',{name:'Add stop',exact:true});await add.click();
  const dialog=page.getByRole('dialog',{name:'Add stop for SPY'});
  await dialog.getByLabel('Stop price').fill('94');release();
  await expect(dialog).toContainText('14-day average true range');
  await expect(dialog.getByLabel('Stop price')).toHaveValue('94');
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await add.click();
  await expect(dialog.getByLabel('Stop price')).toHaveValue('97.2');
  // The shared cache supplies history immediately; reopening refreshes only its recent tail.
  await expect.poll(()=>reads.length).toBe(2);
  expect(Date.parse(reads[1].searchParams.get('start')!)).toBeGreaterThan(Date.parse(reads[0].searchParams.get('start')!));
  expect(broker.writes).toEqual([]);expect(broker.errors).toEqual([]);
});

test('fractional positions use a clearly labelled fallback and a DAY stop',async({page})=>{
  const broker=new BrokerFixture();broker.positions=[holding(false,.5)];await broker.install(page);await broker.connected(page);await openPortfolio(page);
  await page.getByRole('button',{name:'Add stop',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Add stop for SPY'});
  await expect(dialog).toContainText('Suggestion: 5%');
  await expect(dialog.getByLabel('Stop duration')).toHaveValue('day');
  await expect(dialog.getByRole('option',{name:'GTC',exact:true})).toHaveJSProperty('disabled',true);
  await dialog.getByRole('button',{name:'Submit stop',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  expect(broker.writes[0].body).toMatchObject({type:'stop',qty:'0.5',time_in_force:'day',stop_price:'96.14'});
  expect(broker.errors).toEqual([]);
});

test('live stops require arming and reject an invalid price without a broker write',async({page})=>{
  const broker=new BrokerFixture();broker.positions=[holding()];await broker.install(page);await broker.connect(page,'live');await broker.ready(page,'live');await openPortfolio(page);
  const add=page.getByRole('button',{name:'Add stop',exact:true});await add.click();
  const dialog=page.getByRole('dialog',{name:'Add stop for SPY'});
  await expect(dialog.getByRole('button',{name:'Submit stop',exact:true})).toBeDisabled();
  await expect(dialog).toContainText('Enable live trading');
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await page.getByLabel('Enable live trading').check();await add.click();
  await dialog.getByLabel('Stop price').fill('105');
  await expect(dialog).toContainText('below the current market price');
  await expect(dialog.getByRole('button',{name:'Submit stop',exact:true})).toBeDisabled();
  expect(broker.writes).toEqual([]);expect(broker.errors).toEqual([]);
});
