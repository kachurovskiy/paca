import { expect,test,type Page } from '@playwright/test';
import { BrokerFixture } from './support/broker';
import { EXPLORER_NOW,explorerBars } from './support/explorer-bars';

async function setup(page:Page,standalone=false){
  const broker=new BrokerFixture();broker.now=EXPLORER_NOW;
  broker.assetCatalog=Array.from({length:110},(_,i)=>({symbol:i===104?'BRKX':'V'+String(i).padStart(3,'0'),
    name:i===104?'Breakout example':'Volume instrument '+i,class:'us_equity',status:'active',tradable:true,exchange:'NASDAQ'}));
  const hourly=explorerBars(),daily=explorerBars('1Day'),flat=explorerBars('1Hour',true),flatDaily=explorerBars('1Day',true);
  await broker.install(page,standalone);
  let historyRequests=0;
  await page.route('**/v2/calendar?*',route=>{
    const query=new URL(route.request().url()).searchParams;
    return route.fulfill({json:hourly.sessions.filter(s=>s.date>=(query.get('start')??'')&&s.date<=(query.get('end')??'9999'))
      .map(s=>({date:s.date,open:'09:30',close:'16:00'}))});
  });
  await page.route('**/v2/stocks/snapshots?*',route=>{
    const query=new URL(route.request().url()).searchParams;
    return route.fulfill({json:Object.fromEntries(query.get('symbols')!.split(',').map(symbol=>{
      const snapshot=(symbol==='BRKX'?hourly:flat).snapshot,index=broker.assetCatalog.findIndex(a=>a.symbol===symbol);
      return [symbol,{latestTrade:{p:snapshot.price,t:new Date(snapshot.priceAt!).toISOString()},
        latestQuote:{bp:snapshot.bid,ap:snapshot.ask,bs:100,as:100,t:new Date(snapshot.quoteAt!).toISOString()},
        dailyBar:{...snapshot.daily,v:(110-Math.max(index,0))*10000},prevDailyBar:snapshot.previous}];
    }))});
  });
  await page.route('**/v2/stocks/bars?*',route=>{
    historyRequests++;
    const query=new URL(route.request().url()).searchParams,isDaily=query.get('timeframe')==='1Day';
    return route.fulfill({json:{bars:Object.fromEntries(query.get('symbols')!.split(',').map(symbol=>[symbol,
      (symbol==='BRKX'?(isDaily?daily:hourly):(isDaily?flatDaily:flat)).bars])),next_page_token:null}});
  });
  await page.route('**/v2/stocks/BRKX/bars?*',route=>route.fulfill({json:{bars:hourly.bars,next_page_token:null}}));
  await broker.connected(page);
  return {broker,requests:()=>historyRequests};
}

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} explorer ranks beyond 100, highlights hourly setups and opens their charts`,async({page},info)=>{
  test.setTimeout(60_000);
  const {broker,requests}=await setup(page,standalone);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.getByLabel('Explorer timeframe')).toHaveValue('1Hour');
  await expect(explorer.getByLabel('Top instruments by volume')).toHaveValue('300');
  await expect(explorer.getByLabel('Minimum reward to risk')).toHaveValue('2');
  await expect(explorer.getByRole('status')).toHaveText('110 ranked · 1 match',{timeout:30_000});
  await expect(explorer.locator('tbody tr')).toHaveCount(50);
  await explorer.getByRole('button',{name:'Next',exact:true}).click();
  await explorer.getByRole('button',{name:'Next',exact:true}).click();
  const match=explorer.locator('tr.explorer-match');
  await expect(match).toContainText('BRKX');await expect(match.locator('td').first()).toHaveText('105');
  await expect(match).toContainText('2.07:1');
  await explorer.getByRole('button',{name:'Show 1 match',exact:true}).click();
  await expect(explorer.locator('tbody tr')).toHaveCount(1);
  await expect(match).toContainText('3 candles ago');
  await match.getByRole('button',{name:'Add BRKX to watchlist'}).click();
  await expect(match.getByRole('button',{name:'Remove BRKX from watchlist'})).toHaveAttribute('aria-pressed','true');
  await page.screenshot({path:info.outputPath('volume-explorer.png'),fullPage:true});
  const completedRequests=requests();
  await match.getByRole('button',{name:'Open BRKX chart'}).click();
  await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('BRKX');
  await expect(page.getByLabel('Chart timeframe',{exact:true})).toHaveValue('1Hour');
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  await expect(page.locator('.object-list')).toContainText('Explorer · upside resistance break');
  await expect(page.locator('.workspace-notice')).toContainText('scan estimate');
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await expect(explorer.getByRole('status')).toContainText('110 ranked');expect(requests()).toBe(completedRequests);
  await explorer.getByLabel('Find explorer instrument').fill('Breakout example');
  await expect(explorer.locator('tbody tr')).toHaveCount(1);
  await page.setViewportSize({width:390,height:844});
  await expect(explorer.getByLabel('Explorer timeframe')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({path:info.outputPath('volume-explorer-mobile.png'),fullPage:true});
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('leaving a running explorer stops it and a daily refresh uses the new controls',async({page})=>{
  test.setTimeout(60_000);
  const {broker}=await setup(page);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.getByRole('status')).toContainText('Scanning breakouts');
  await page.getByRole('link',{name:'terminal',exact:true}).click();
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await expect(explorer.getByRole('status')).toContainText('Scan stopped');
  await expect(explorer.getByText('Not scanned',{exact:true}).first()).toBeVisible();
  await explorer.getByLabel('Explorer timeframe').selectOption('1Day');
  await explorer.getByLabel('Top instruments by volume').fill('100');
  await explorer.getByRole('button',{name:'Refresh scan',exact:true}).click();
  await expect(explorer.getByRole('status')).toHaveText('100 ranked · 0 matches',{timeout:20_000});
  await expect(explorer.locator('.explorer-caption')).toContainText('1D');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});
