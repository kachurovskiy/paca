import { expect, test, type WebSocketRoute } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';

for(const standalone of [false,true]) test(`${standalone?'standalone':'development'} spot BTC stays live over the weekend and separate from the ETF and stock ticket`,async({page},info)=>{
  test.setTimeout(60_000);
  const broker=new BrokerFixture();
  broker.now=Date.parse('2026-09-20T14:30:06Z'); // Sunday
  await broker.install(page,standalone);
  const pair='BTC/USD', end=Math.floor(broker.now/3600000)*3600000;
  let spot:WebSocketRoute|undefined;
  const calls:URL[]=[];
  await page.routeWebSocket('**/v1beta3/crypto/us',socket=>{
    socket.onMessage(message=>{
      const frame=JSON.parse(String(message));
      if(frame.action==='auth')socket.send(JSON.stringify([{T:'success',msg:'authenticated'}]));
      else {
        expect(frame).toEqual({action:'subscribe',trades:[pair]});
        socket.send(JSON.stringify([{T:'subscription',trades:[pair],quotes:[],orderbooks:[]}]));
        spot=socket;
      }
    });
    socket.send(JSON.stringify([{T:'success',msg:'connected'}]));
  });
  await page.route('**/v1beta3/crypto/us/**',route=>{
    const url=new URL(route.request().url()),query=url.searchParams;
    calls.push(url);
    expect(query.get('symbols')).toBe(pair);
    if(url.pathname.endsWith('/snapshots'))return route.fulfill({json:{snapshots:{[pair]:{
      latestTrade:{p:61200,t:new Date(broker.now).toISOString()},prevDailyBar:{c:60000}
    }}}});
    const step=query.get('timeframe')==='1Day'?86400000:3600000;
    const size=step===3600000?72:1200;
    const bars=Array.from({length:size},(_,i)=>{
      const t=new Date(Math.floor(end/step)*step-i*step).toISOString(),c=61200+Math.sin(i/11)*700+Math.sin(i/21)*300;
      return {t,o:c+20,h:c+50,l:c-50,c,v:1.55};
    }).filter(b=>b.t>=query.get('start')!&&b.t<=(query.get('end')??'9999'));
    return route.fulfill({json:{bars:{[pair]:bars},next_page_token:null}});
  });
  await broker.connected(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await page.getByRole('button',{name:'1h',exact:true}).click();
  await page.getByLabel('Ext',{exact:true}).uncheck();
  const add=page.getByLabel('Add ticker');
  await add.fill('BTC, BTCUSD, btc/usd');await add.press('Enter');
  await expect(page.locator('.list-count')).toHaveText('4');
  const list=page.locator('.watchlist-items');
  const row=list.getByRole('button',{name:/^BTC\/USD/});
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('+2.00%');
  await expect.poll(()=>broker.subscribed(page,'trades')).toContain('BTC');
  expect(broker.subscribed(page,'trades')).not.toContain(pair);
  await row.click();
  const ticker=page.getByLabel('Chart ticker');
  await expect(ticker).toHaveValue(pair);
  const pane=page.locator('.chart-pane.active');
  await expect(pane.locator('.chart-source')).toHaveText('CRYPTO');
  await expect(pane.locator('.bar-count')).toHaveText('72 bars');
  await expect(page.getByRole('region',{name:'Bitcoin market data'})).toContainText('Live');
  await expect(page.getByRole('region',{name:'Quick trade'})).toHaveCount(0);
  await page.keyboard.press('Alt+l');
  spot!.send(JSON.stringify([{T:'t',S:pair,p:61450.5,t:new Date(broker.now+1000).toISOString(),s:.01}]));
  await expect(row).toContainText('61,450.5');
  await expect(pane.locator('.chart-ohlc')).toContainText('61450.50');
  await page.screenshot({path:info.outputPath('bitcoin.png')});
  await ticker.fill('BTC');await ticker.press('Enter');
  await expect(pane.locator('.chart-symbol')).toHaveText('BTC');
  await expect(page.getByLabel('Ext',{exact:true})).not.toBeChecked();
  await expect(page.getByRole('region',{name:'Quick trade'})).toBeVisible();
  await pane.getByRole('button',{name:'View BTC/USD'}).click();
  await expect(ticker).toHaveValue(pair);
  await ticker.fill('btcusd');await ticker.press('Enter');
  await expect(ticker).toHaveValue(pair);
  await expect(pane.locator('.bar-count')).toHaveText('72 bars');
  await page.waitForTimeout(500);
  await page.reload();await unlock(page);await broker.ready(page);
  await expect(ticker).toHaveValue(pair);
  await expect(row).toHaveCount(1);
  await expect(pane.locator('.bar-count')).toHaveText('72 bars');
  expect(calls.filter(u=>u.searchParams.get('timeframe')==='1Hour').at(-1)?.searchParams.get('start')).toBe(new Date(end-3600000).toISOString());
  const calendars=()=>broker.requests.filter(u=>u.pathname.endsWith('/calendar')).length;
  const prior=calendars();
  await page.getByRole('button',{name:'Projection',exact:true}).click();
  await page.getByLabel('Projection horizon').selectOption('1M');
  await expect(pane.getByTitle('Projection details')).toContainText('daily · 1M');
  await pane.getByTitle('Projection details').click();
  const details=pane.getByRole('region',{name:'Projection details'});
  await expect(details).toContainText('Oct 20, 2026 · 30 daily steps');
  expect(calendars()).toBe(prior);
  expect(broker.requests.some(u=>u.pathname.includes('/stocks/')&&decodeURIComponent(u.href).match(/BTC\/?USD/))).toBe(false);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});
