import { openPortfolio, openTerminal } from './support/portfolio';
import { expect, test, type WebSocketRoute } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';

test('crypto pairs share a live feed and retain their price units across watchlist, comparison and reload', async ({page},info) => {
  const broker = new BrokerFixture();
  broker.now = Date.parse('2026-09-20T14:30:06Z'); // Sunday
  await broker.install(page);
  const prices: Record<string,number> = {'ETH/USD':2100, 'SHIB/USD':.00001234, 'ETH/BTC':.0351234};
  const active = new Set<string>(), history = new Set<string>();
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket('**/v1beta3/crypto/us', socket => {
    sockets.push(socket);
    socket.onMessage(message => {
      const frame = JSON.parse(String(message));
      if (frame.action === 'auth') {
        active.clear();
        socket.send(JSON.stringify([{T:'success',msg:'authenticated'}]));
        return;
      }
      for (const pair of frame.trades) {
        expect(prices[pair]).toBeDefined();
        if (frame.action === 'subscribe') active.add(pair);
        else active.delete(pair);
      }
      socket.send(JSON.stringify([{T:'subscription',trades:[...active],quotes:[],orderbooks:[]}]));
    });
    socket.send(JSON.stringify([{T:'success',msg:'connected'}]));
  });
  await page.route('**/v1beta3/crypto/us/**', route => {
    const url = new URL(route.request().url()), pairs = url.searchParams.get('symbols')!.split(',');
    if (url.pathname.endsWith('/snapshots')) {
      const snapshots = Object.fromEntries(pairs.map(pair => [pair, {
        latestTrade:{p:prices[pair],t:new Date(broker.now).toISOString()},prevDailyBar:{c:prices[pair]/1.05},
      }]));
      return route.fulfill({json:{snapshots}});
    }
    const [pair] = pairs, hour = 3600000;
    history.add(pair);
    const bars = Array.from({length:72}, (_,i) => {
      const t = new Date((Math.floor(broker.now/hour)-i)*hour).toISOString();
      const c = prices[pair]*(1+Math.sin(i/6)*.01);
      return {t,o:c*.998,h:c*1.004,l:c*.996,c,v:150};
    }).filter(b=>b.t>=url.searchParams.get('start')! && b.t<=(url.searchParams.get('end')??'9999'));
    return route.fulfill({json:{bars:{[pair]:bars},next_page_token:null}});
  });
  await broker.connected(page);
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await page.getByRole('button',{name:'1h',exact:true}).click();
  await page.getByLabel('Ext',{exact:true}).uncheck();
  const add = page.getByLabel('Add ticker'), ticker = page.getByLabel('Chart ticker');
  const pane = page.locator('.chart-pane.active'), list = page.locator('.watchlist-items');
  await add.focus();
  await expect(page.locator('#market-symbols option[value="ETH/USD"]')).toHaveCount(1);
  await add.fill('ETH, ethusd, ETH/USD, SHIB/USD');
  await add.press('Enter');
  const shib = list.getByRole('button',{name:/^SHIB\/USD/});
  await expect(shib).toContainText('0.00001234');
  await expect(list.getByRole('button',{name:/^ETH\/USD/})).toHaveCount(1);
  await expect.poll(()=>[...active].sort()).toEqual(['ETH/USD','SHIB/USD']);
  await list.getByRole('button',{name:/^ETH\s/}).click();
  await expect(ticker).toHaveValue('ETH');
  await pane.getByRole('button',{name:'View ETH/USD'}).click();
  await expect(ticker).toHaveValue('ETH/USD');
  await expect(pane.locator('.chart-live-price')).toContainText('$2,100.00');
  await shib.click();
  await expect(pane.locator('.bar-count')).toHaveText('72 bars');
  await expect(pane.locator('.chart-timezone')).toHaveText(await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone));
  await expect(page.getByRole('region',{name:'Quick trade'})).toHaveCount(0);
  sockets[0].send(JSON.stringify([{T:'t',S:'SHIB/USD',p:.0000123456,t:new Date(broker.now+1000).toISOString(),s:100}]));
  await expect(pane.locator('.chart-ohlc')).toContainText('0.0000123456');
  await expect(pane.locator('.chart-live-price')).toContainText('$0.0000123456');
  await expect(shib).toContainText('0.0000123456');
  await page.screenshot({path:info.outputPath('crypto.png')});
  await page.getByRole('button',{name:'Alert',exact:true}).click();
  await page.getByLabel('Alert price').fill('0.00001255');
  await page.getByRole('button',{name:'Create alert',exact:true}).click();
  await openPortfolio(page,'Alerts');
  await expect(page.locator('#portfolio-alerts .portfolio-table')).toContainText('$0.00001255');
  await openTerminal(page);

  const compare = page.getByLabel('Compare symbol');
  await compare.fill('ethbtc');
  await compare.press('Enter');
  await expect.poll(()=>history.has('ETH/BTC')).toBe(true);
  await expect.poll(()=>[...active].sort()).toEqual(['ETH/BTC','ETH/USD','SHIB/USD']);
  expect(sockets).toHaveLength(1);
  sockets[0].send(JSON.stringify([{T:'error', code:405, msg:'symbol limit'}]));
  await expect(page.getByRole('region',{name:'Crypto market data'})).toContainText('Snapshots');
  await page.getByLabel('Remove ETH/USD from watchlist').click();
  await expect.poll(()=>[...active].sort()).toEqual(['ETH/BTC','SHIB/USD']);
  await expect(page.getByRole('region',{name:'Crypto market data'})).toContainText('Live');
  expect(sockets).toHaveLength(2);
  expect(broker.subscribed(page,'trades')).toContain('ETH');
  expect(broker.subscribed(page,'trades').some(s=>s.includes('/'))).toBe(false);
  await page.getByLabel('Remove comparison').click();
  await ticker.fill('ETHBTC');
  await ticker.press('Enter');
  await expect(ticker).toHaveValue('ETH/BTC');
  await expect(pane.locator('.chart-live-price')).toContainText('0.0351234 BTC');
  await expect(pane.locator('.chart-ohlc')).toContainText('0.0351234');
  expect(broker.requests.filter(url=>url.pathname==='/v2/assets')).toHaveLength(1);
  await page.waitForTimeout(500);
  await page.reload();
  await unlock(page);
  await broker.ready(page);
  await expect(ticker).toHaveValue('ETH/BTC');
  await expect(shib).toHaveCount(1);
  await expect(pane.locator('.chart-live-price')).toContainText('0.0351234 BTC');
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});
