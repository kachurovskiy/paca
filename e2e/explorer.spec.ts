import { expect,test,type Page } from '@playwright/test';
import { BrokerFixture, PASSWORD, unlock } from './support/broker';
import { EXPLORER_NOW,explorerBars } from './support/explorer-bars';
import { chartLabels } from './support/chart-labels';
import { alertBells } from './support/alert-bells';
import { VaultCipher } from '../src/core/vault';
import { initialWorkspace } from '../src/charting/workspace';

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} Explore has no scanners while chart AI alerts remain manual and reuse saved results`,async({page},info)=>{
  const {broker}=await setup(page,standalone);broker.assetCatalog=broker.assetCatalog.slice(0,2);
  await page.route('**/v2/stocks/V000/bars?*',route=>route.fulfill({json:{bars:explorerBars('1Day',true).bars,next_page_token:null}}));
  const requests:string[]=[];
  await page.route('https://openrouter.ai/api/v1/chat/completions',route=>{
    const body=route.request().postDataJSON(),data=JSON.parse(body.messages[1].content[0].text);
    expect(data.timeframe).toBe('1Day');expect(data.candles.length).toBeGreaterThanOrEqual(60);
    expect(body.messages[1].content[1].image_url.url).toMatch(/^data:image\/png;base64,/);requests.push(data.symbol);
    return route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({direction:'none',pattern:'Range',summary:'Synthetic chart research.',trigger:'Close above resistance.',invalidation:'Below support.',entry:null,stop:null,target:null,alerts:[{price:100,direction:'up',label:'Resistance',reason:'Prior range high.'}]})}}],usage:{cost:.002}}});
  });
  await page.getByRole('link',{name:'settings',exact:true}).click();
  const settings=page.getByRole('region',{name:'Settings',exact:true});
  await expect(settings.getByLabel('AI stock count')).toHaveCount(0);
  await expect(settings.getByLabel('Daily chart scanning',{exact:true})).toHaveCount(0);
  await expect(settings.getByLabel('AI alert suggestions',{exact:true})).toBeChecked();
  await settings.getByLabel('OpenRouter API key',{exact:true}).fill('synthetic-openrouter-key');
  await settings.getByLabel('OpenRouter model',{exact:true}).fill('test/vision');
  await settings.getByRole('button',{name:'Save AI settings'}).click();
  await expect(settings.getByRole('status')).toContainText('saved');
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.getByRole('status')).toHaveText('2 ranked');
  await expect(explorer.getByRole('button',{name:/Setups|Scan|breakout|AI/i})).toHaveCount(0);
  await expect(explorer.getByLabel('Minimum reward to risk')).toHaveCount(0);
  await expect(explorer.getByLabel('Recent breakout candles')).toHaveCount(0);
  await expect(explorer.locator('.explorer-match,.explorer-ai-badge')).toHaveCount(0);
  expect(requests).toEqual([]);
  await explorer.getByRole('button',{name:'Table',exact:true}).click();
  await explorer.getByLabel('Find explorer instrument').fill('V000');
  await explorer.getByRole('button',{name:'Open V000 chart',exact:true}).click();
  await page.getByRole('button',{name:'AI alerts',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'V000 AI alerts'});
  await dialog.getByRole('button',{name:'Suggest alert levels'}).click();
  await expect(dialog).toContainText('Prior range high.');expect(requests).toEqual(['V000']);
  await dialog.getByRole('button',{name:'Review alert'}).click();
  await dialog.getByRole('button',{name:'Create alert',exact:true}).click();
  await expect(dialog.getByRole('button',{name:'Alert active'})).toBeDisabled();
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await expect(explorer.getByLabel('Find explorer instrument')).toHaveValue('V000');
  await expect(explorer.getByRole('button',{name:'Table',exact:true})).toHaveAttribute('aria-pressed','true');
  expect(requests).toEqual(['V000']);
  await page.screenshot({path:info.outputPath('explore-without-scans.png')});
  await explorer.getByRole('button',{name:'Open V000 chart',exact:true}).click();
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByRole('button',{name:'AI alerts',exact:true}).click();
  await dialog.getByRole('button',{name:'Suggest alert levels'}).click();
  await expect(dialog.getByRole('button',{name:'Alert active'})).toBeDisabled();
  expect(requests).toEqual(['V000']);expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

async function setup(page:Page,standalone=false,filterPrices=false){
  const broker=new BrokerFixture();broker.now=EXPLORER_NOW;
  broker.assetCatalog=Array.from({length:110},(_,i)=>({symbol:i===104?'BRKX':'V'+String(i).padStart(3,'0'),
    name:i===104?'Breakout example':'Volume instrument '+i,class:'us_equity',status:'active',tradable:true,exchange:'NASDAQ'}));
  const hourly=explorerBars(),daily=explorerBars('1Day'),flat=explorerBars('1Hour',true),flatDaily=explorerBars('1Day',true);
  await broker.install(page,standalone);
  let historyRequests=0,rankingRequests=0;
  await page.route('**/v2/calendar?*',route=>{
    const query=new URL(route.request().url()).searchParams;
    return route.fulfill({json:hourly.sessions.filter(s=>s.date>=(query.get('start')??'')&&s.date<=(query.get('end')??'9999'))
      .map(s=>({date:s.date,open:'09:30',close:'16:00'}))});
  });
  await page.route('**/v2/stocks/snapshots?*',route=>{
    const query=new URL(route.request().url()).searchParams;
    const symbols=query.get('symbols')!.split(',');
    if(symbols.includes('V000')&&symbols.includes('V001'))rankingRequests++;
    return route.fulfill({json:Object.fromEntries(query.get('symbols')!.split(',').map(symbol=>{
      const snapshot=(symbol==='BRKX'?hourly:flat).snapshot,index=broker.assetCatalog.findIndex(a=>a.symbol===symbol);
      const price=filterPrices&&index<5?[.99,1000.01,null,1,1000][index]:snapshot.price;
      const factor=filterPrices?(symbol==='V003'?.01:symbol==='V004'?10:1):1,day=snapshot.daily!,previous=snapshot.previous!;
      return [symbol,{latestTrade:price===null?null:{p:price,t:new Date(snapshot.priceAt!).toISOString()},
        latestQuote:{bp:snapshot.bid,ap:snapshot.ask,bs:100,as:100,t:new Date(snapshot.quoteAt!).toISOString()},
        dailyBar:{...day,o:day.o*factor,h:day.h*factor,l:day.l*factor,c:day.c*factor,vw:day.c*factor,v:(Math.max(index,0)+1)*10000},
        prevDailyBar:{...previous,o:previous.o*factor,h:previous.h*factor,l:previous.l*factor,c:previous.c*factor,vw:previous.c*factor,v:(110-Math.max(index,0))*10000}}];
    }))});
  });
  await page.route('**/v2/stocks/bars?*',route=>{
    historyRequests++;
    const query=new URL(route.request().url()).searchParams,isDaily=query.get('timeframe')==='1Day';
    return route.fulfill({json:{bars:Object.fromEntries(query.get('symbols')!.split(',').map(symbol=>{
      const bars=(symbol==='BRKX'?(isDaily?daily:hourly):(isDaily?flatDaily:flat)).bars;
      const factor=filterPrices?(symbol==='V003'?.01:symbol==='V004'?10:1):1;
      return [symbol,factor===1?bars:bars.map(bar=>({...bar,o:bar.o*factor,h:bar.h*factor,l:bar.l*factor,c:bar.c*factor}))];
    })),next_page_token:null}});
  });
  await page.route('**/v2/stocks/BRKX/bars?*',route=>route.fulfill({json:{bars:hourly.bars,next_page_token:null}}));
  await broker.connected(page);
  return {broker,requests:()=>historyRequests,rankings:()=>rankingRequests};
}

test('Explore displays active alerts on the matching stock without fetching separate chart data',async({page},info)=>{
  const {broker,requests}=await setup(page);
  broker.assetCatalog=broker.assetCatalog.filter(a=>['V000','V001'].includes(String(a.symbol)));
  await page.getByLabel('Chart ticker',{exact:true}).fill('V000');
  await page.getByLabel('Chart ticker',{exact:true}).press('Enter');
  await page.getByRole('button',{name:'Alert',exact:true}).click();
  await page.getByLabel('Alert price').fill('100.10');
  await page.getByRole('button',{name:'Create alert',exact:true}).click();
  const labels=await chartLabels(page,'.explorer-card[aria-label="V000 USD volume rank 1"] .explorer-mini-chart');
  const other=await chartLabels(page,'.explorer-card[aria-label="V001 USD volume rank 2"] .explorer-mini-chart');
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await expect.poll(()=>labels.evaluate(p=>p.has('Alert ↕ $100.10'))).toBe(true);
  await expect.poll(()=>other.evaluate(p=>p.size)).toBeGreaterThan(0);
  expect(await other.evaluate(p=>[...p].some(t=>t.startsWith('Alert ')))).toBe(false);
  expect(requests()).toBe(1);
  await page.screenshot({path:info.outputPath('explore-alert.png')});
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('Explore shows a saved trendline bell and its hover details without a drawing',async({page},info)=>{
  const {broker}=await setup(page);
  broker.assetCatalog=broker.assetCatalog.filter(a=>['V000','V001'].includes(String(a.symbol)));
  const history=explorerBars('1Hour',true).bars;
  await page.route('**/v2/stocks/V000/bars?*',route=>route.fulfill({json:{bars:history,next_page_token:null}}));
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('paca.vault.1.workspace'))).not.toBeNull();
  const salt=await page.evaluate(()=>JSON.parse(localStorage.getItem('paca.vault.1')!).salt);
  const cipher=await VaultCipher.derive(PASSWORD,Uint8Array.from(Buffer.from(salt,'base64')));
  const workspace=initialWorkspace(['V000']);workspace.count=1;
  workspace.charts[0]={...workspace.charts[0],timeframe:'1Hour',indicators:[]};
  workspace.alerts=[{id:'explorer-line',kind:'trendline',symbol:'V000',direction:'up',createdAt:new Date(broker.now).toISOString(),line:{
    timeframe:'1Hour',scale:'linear',extended:false,compare:'',future:[],
    points:[{time:Date.parse(history.at(-6)!.t)/1000,price:100.15},{time:Date.parse(history.at(-1)!.t)/1000,price:100.10}],
  }}];
  const sealed=await cipher.seal(workspace,'paca.vault.1.workspace');
  await page.evaluate(value=>localStorage.setItem('paca.vault.1.workspace',JSON.stringify(value)),sealed);
  await page.reload();await unlock(page);await broker.ready(page);
  const bell=await alertBells(page,'.explorer-card[aria-label="V000 USD volume rank 1"] .explorer-mini-chart');
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await bell('Alert 1h ↑ $100.10');
  await page.screenshot({path:info.outputPath('explore-alert-bell.png')});
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('previous-day rankings survive hours, refresh and reload while selected prices are fetched again',async({page})=>{
  test.setTimeout(60_000);
  const {broker}=await setup(page);
  const snapshots:number[]=[];
  await page.route('**/v2/stocks/snapshots?*',async route=>{
    const symbols=new URL(route.request().url()).searchParams.get('symbols')!.split(',');
    if(symbols.includes('V000')&&symbols.includes('V001'))snapshots.push(symbols.length);
    await route.fallback();
  });
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.getByRole('status')).toHaveText('110 ranked',{timeout:30_000});
  await expect(explorer.locator('.explorer-caption').first()).toContainText('2026-09-16 · previous trading day');
  // Today's volume has the opposite ordering; yesterday's leader must remain first.
  await expect(explorer.locator('.explorer-card').first()).toHaveAttribute('aria-label','V000 USD volume rank 1');
  const catalogs=broker.requests.filter(request=>request.pathname==='/v2/assets').length;
  await broker.advance(page,3*3600_000);
  await explorer.getByLabel('Top instruments by USD volume').fill('100');
  await explorer.getByRole('button',{name:'Refresh charts',exact:true}).click();
  await expect(explorer.getByRole('status')).toHaveText('100 ranked',{timeout:30_000});
  await expect(explorer.locator('.explorer-caption').first()).toContainText('Ranking reused from');
  expect(snapshots).toEqual([110,100]);
  await page.reload();await unlock(page);await broker.ready(page);
  await expect(explorer.getByRole('status')).toHaveText('110 ranked',{timeout:30_000});
  await expect(explorer.locator('.explorer-caption').first()).toContainText('Ranking reused from');
  expect(snapshots).toEqual([110,100,110]);
  expect(broker.requests.filter(request=>request.pathname==='/v2/assets').length).toBe(catalogs);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} Explore and Terminal share persistent candles across reloads`,async({page})=>{
  const {broker,requests,rankings}=await setup(page,standalone);
  broker.assetCatalog=broker.assetCatalog.filter(asset=>['V000','V001','BRKX'].includes(String(asset.symbol)));
  const reads:Array<{start:string;end:string|null}>=[];
  await page.route('**/v2/stocks/BRKX/bars?*',async route=>{
    const query=new URL(route.request().url()).searchParams;
    reads.push({start:query.get('start')!,end:query.get('end')});await route.fallback();
  });
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.getByRole('status')).toHaveText('3 ranked');
  const downloaded=requests(),ranked=rankings(),catalogReads=broker.requests.filter(request=>request.pathname==='/v2/assets').length;
  await explorer.getByRole('button',{name:'Open BRKX chart',exact:true}).click();
  const chart=page.locator('[data-chart-id="chart-1"]');
  // Explore holds completed candles; Terminal also receives the current live candle.
  // Deliver that trade explicitly so the assertion does not race socket subscription.
  await expect.poll(()=>broker.subscribed(page,'trades')).toContain('BRKX');broker.quote(page);
  await expect(chart.locator('.bar-count')).toHaveText(`${(explorerBars().bars.length+1).toLocaleString('en-US')} bars`);
  await expect.poll(()=>reads.length).toBeGreaterThan(0);
  expect(reads.every(read=>read.start===explorerBars().bars.at(-2)!.t||
    (read.end!==null&&Date.parse(read.end)<Date.parse(explorerBars().bars[0].t)))).toBe(true);
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await expect(explorer.getByRole('status')).toHaveText('3 ranked');
  expect(requests()).toBe(downloaded);
  expect(rankings()).toBe(ranked);
  expect(broker.requests.filter(request=>request.pathname==='/v2/assets').length).toBe(catalogReads);
  await expect(explorer.locator('.explorer-caption').first()).toContainText('Ranking reused from');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} Explore reopens settled hourly and daily charts overnight without candle requests`,async({page})=>{
  const {broker,requests}=await setup(page,standalone);
  broker.assetCatalog=broker.assetCatalog.filter(asset=>['V000','V001','BRKX'].includes(String(asset.symbol)));
  // Both regular and extended sessions have ended, including the late-data allowance.
  await broker.advance(page,4*3600_000+10*60_000);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.getByRole('status')).toHaveText('3 ranked');
  await explorer.getByLabel('Explorer timeframe').selectOption('1Day');
  await explorer.getByRole('button',{name:'Refresh charts',exact:true}).click();
  await expect(explorer.locator('.explorer-mini-chart').first()).toHaveAttribute('aria-label',/daily candlestick/);
  await expect(explorer.getByRole('status')).toHaveText('3 ranked');
  const downloaded=requests();
  await broker.advance(page,7*3600_000);
  // Any unnecessary history refresh would now fail despite the intact persisted cache.
  let unexpectedRequests=0;
  await page.route('**/v2/stocks/bars?*',async route=>{unexpectedRequests++;await route.abort('failed');});
  await page.reload();await unlock(page);await broker.ready(page);
  await expect(explorer.getByRole('status')).toHaveText('3 ranked');
  await explorer.getByLabel('Explorer timeframe').selectOption('1Day');
  await explorer.getByRole('button',{name:'Refresh charts',exact:true}).click();
  await expect(explorer.locator('.explorer-mini-chart').first()).toHaveAttribute('aria-label',/daily candlestick/);
  await expect(explorer.getByRole('status')).toHaveText('3 ranked');
  await expect(explorer.locator('.explorer-card').first().locator('.tv-lightweight-charts')).toBeVisible();
  expect(requests()).toBe(downloaded);
  expect(unexpectedRequests).toBe(0);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} Explore keeps saved charts through a network failure after reopening hours later and retries in place`,async({page},info)=>{
  const {broker,rankings}=await setup(page,standalone);
  broker.assetCatalog=broker.assetCatalog.slice(0,16);
  let offline=false,release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;}),reads:string[][]=[];
  await page.route('**/v2/stocks/bars?*',async route=>{
    const symbols=new URL(route.request().url()).searchParams.get('symbols')!.split(',');reads.push(symbols);
    if(offline&&symbols.includes('V008')){await pending;await route.abort('failed');}else await route.fallback();
  });
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'}),card=explorer.locator('[data-explorer-symbol="V008"]');
  await expect(explorer.getByRole('status')).toHaveText('16 ranked');
  await broker.advance(page,3*3600_000);offline=true;
  await page.reload();await unlock(page);await broker.ready(page);
  await card.scrollIntoViewIfNeeded();
  // Saved candles render while the refresh is still pending, before its failure.
  await expect(card.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(card.locator('.explorer-card-status')).toContainText('Loading candles');release();
  await expect(explorer.getByRole('status')).toHaveText('16 ranked · 4 refreshes failed');
  await expect(card).toContainText('Showing cached candles');await expect(card).toContainText('Cannot reach Alpaca');
  await expect(card.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(card.locator('.explorer-card-plan')).toHaveCount(0);
  await page.screenshot({path:info.outputPath('cached-explore-refresh-failed.png')});
  const top=await page.evaluate(()=>window.scrollY),ranked=rankings();
  reads.length=0;offline=false;
  await card.getByRole('button',{name:'Retry V008 history'}).click();
  await expect(card).not.toContainText('refresh failed');await expect(card.locator('.explorer-card-status')).toHaveText(/^[\d,]+ candles$/);
  expect(reads.length).toBeGreaterThan(0);expect(reads.flat().every(symbol=>symbol==='V008')).toBe(true);
  expect(Math.abs(await page.evaluate(()=>window.scrollY)-top)).toBeLessThan(3);
  reads.length=0;
  await explorer.getByRole('button',{name:'Retry failed histories (3)',exact:true}).evaluate(button=>(button as HTMLButtonElement).click());
  await expect(explorer.getByRole('status')).toHaveText('16 ranked');
  expect(new Set(reads.flat())).toEqual(new Set(['V009','V010','V011']));
  expect(rankings()).toBe(ranked);expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('Explore retries a missing history without reloading successful cards',async({page})=>{
  const {broker,rankings}=await setup(page);broker.assetCatalog=broker.assetCatalog.slice(0,8);
  let offline=true;const reads:string[][]=[];
  await page.route('**/v2/stocks/bars?*',async route=>{
    const symbols=new URL(route.request().url()).searchParams.get('symbols')!.split(',');reads.push(symbols);
    if(offline&&symbols.includes('V004'))await route.abort('failed');else await route.fallback();
  });
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'}),card=explorer.locator('[data-explorer-symbol="V004"]');
  await expect(explorer.getByRole('status')).toHaveText('8 ranked · 4 refreshes failed');
  await card.scrollIntoViewIfNeeded();await expect(card.locator('.explorer-chart-placeholder')).toHaveText('History unavailable');
  const ranked=rankings();reads.length=0;offline=false;
  await card.getByRole('button',{name:'Retry V004 history'}).click();
  await expect(card.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(card.locator('.explorer-card-status')).toHaveText(/^[\d,]+ candles$/);
  expect(reads).toEqual([['V004']]);expect(rankings()).toBe(ranked);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} explorer ranks beyond 100 and opens charts without scan annotations`,async({page},info)=>{
  test.setTimeout(60_000);
  const {broker,requests,rankings}=await setup(page,standalone);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.getByLabel('Explorer timeframe')).toHaveValue('1Hour');
  await expect(explorer.getByLabel('Top instruments by USD volume')).toHaveValue('300');
  await expect(explorer.getByRole('status')).toHaveText('110 ranked',{timeout:30_000});
  await explorer.getByRole('button',{name:'Table',exact:true}).click();
  await expect(explorer.locator('tbody tr')).toHaveCount(110);
  await expect(explorer.getByRole('columnheader',{name:'USD volume',exact:true})).toBeVisible();
  await expect(explorer.locator('tbody tr').first().locator('td').nth(2)).toHaveText('$110M');
  const match=explorer.locator('tr[data-explorer-symbol="BRKX"]');
  await expect(match).toContainText('BRKX');await expect(match.locator('td').first()).toHaveText('105');
  await explorer.getByLabel('Find explorer instrument').fill('BRKX');
  await expect(explorer.locator('tbody tr')).toHaveCount(1);
  await match.getByRole('button',{name:'Add BRKX to watchlist'}).click();
  await expect(match.getByRole('button',{name:'Remove BRKX from watchlist'})).toHaveAttribute('aria-pressed','true');
  await page.screenshot({path:info.outputPath('volume-explorer.png'),fullPage:true});
  const completedRequests=requests();
  await match.getByRole('button',{name:'Open BRKX chart'}).click();
  await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('BRKX');
  await expect(page.getByLabel('Chart timeframe',{exact:true})).toHaveValue('1Hour');
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  await expect(page.locator('.object-list')).not.toContainText('Explorer · upside resistance break');
  await expect(page.locator('.workspace-notice').filter({hasText:'scan estimate'})).toHaveCount(0);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await expect(explorer.getByRole('status')).toContainText('110 ranked');expect(requests()).toBe(completedRequests);
  await explorer.getByLabel('Find explorer instrument').fill('Breakout example');
  await expect(explorer.locator('tbody tr')).toHaveCount(1);
  await page.setViewportSize({width:390,height:844});
  await expect(explorer.getByLabel('Explorer timeframe')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({path:info.outputPath('volume-explorer-mobile.png'),fullPage:true});
  const catalogReads=broker.requests.filter(request=>request.pathname==='/v2/assets').length,rankingReads=rankings();
  await explorer.getByRole('button',{name:'Refresh charts',exact:true}).click();
  await expect(explorer.getByRole('status')).toHaveText('110 ranked',{timeout:10_000});
  expect(requests()).toBe(completedRequests);expect(rankings()).toBe(rankingReads);
  expect(broker.requests.filter(request=>request.pathname==='/v2/assets').length).toBe(catalogReads);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} volume grid scrolls continuously with bounded charts and restores the selected stock on return`,async({page},info)=>{
  test.setTimeout(60_000);
  const {broker,requests}=await setup(page,standalone,true);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'}),cards=explorer.locator('.explorer-card');
  await expect(explorer.getByRole('status')).toHaveText('107 ranked',{timeout:30_000});
  await expect(explorer.getByRole('button',{name:'Chart grid',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(cards).toHaveCount(107);
  await expect(cards.first()).toHaveAttribute('aria-label','V004 USD volume rank 1');
  await expect(cards.first().locator('.explorer-card-price strong')).toHaveText('$1,000.00');
  await expect(cards.first().locator('.explorer-card-price small')).toHaveText('$1.06B vol');
  await expect(cards.nth(1)).toHaveAttribute('aria-label','V005 USD volume rank 2');
  await expect(cards.first().locator('.tv-lightweight-charts')).toBeVisible();
  expect(await explorer.locator('.tv-lightweight-charts').count()).toBeLessThan(24);
  const completedRequests=requests();
  await page.screenshot({path:info.outputPath('volume-chart-grid.png')});
  await expect(explorer.getByLabel('Charts per page')).toHaveCount(0);
  await expect(explorer.getByRole('button',{name:'Next',exact:true})).toHaveCount(0);
  const cheap=explorer.getByRole('article',{name:'V003 USD volume rank 106',exact:true});
  await cheap.scrollIntoViewIfNeeded();
  await expect(cheap.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(cards.first().locator('.tv-lightweight-charts')).toHaveCount(0);
  expect(await explorer.locator('.tv-lightweight-charts').count()).toBeLessThan(24);
  await expect(cheap.locator('.explorer-card-price strong')).toHaveText('$1.00');
  await expect(cheap.locator('.explorer-card-price small')).toHaveText('$1.07M vol');
  const match=explorer.getByRole('article',{name:'BRKX USD volume rank 101',exact:true});
  await expect(match).not.toHaveClass(/explorer-match/);
  await match.getByRole('button',{name:'Add BRKX to watchlist'}).click();
  await expect(match.getByRole('button',{name:'Remove BRKX from watchlist'})).toHaveAttribute('aria-pressed','true');
  await match.scrollIntoViewIfNeeded();
  const top=await page.evaluate(()=>window.scrollY),offset=(await match.boundingBox())!.y;
  expect(top).toBeGreaterThan(5000);
  await match.getByRole('button',{name:'BRKX',exact:true}).click();
  await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('BRKX');
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await expect.poll(async()=>Math.abs((await match.boundingBox())!.y-offset)).toBeLessThan(2);
  await expect.poll(async()=>Math.abs(await page.evaluate(()=>window.scrollY)-top)).toBeLessThan(2);
  await expect(match.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(cards.first().locator('.tv-lightweight-charts')).toHaveCount(0);
  // Browser Back restores the same location too, without another load.
  await match.getByRole('button',{name:'BRKX',exact:true}).click();
  await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('BRKX');
  await page.goBack();
  await expect.poll(async()=>Math.abs((await match.boundingBox())!.y-offset)).toBeLessThan(2);
  await expect(match.locator('.tv-lightweight-charts')).toBeVisible();
  // Keep the stock in place even if the responsive grid gains or loses columns.
  await match.getByRole('button',{name:'BRKX',exact:true}).click();
  await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('BRKX');
  await page.setViewportSize({width:1000,height:1100});
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await expect.poll(async()=>Math.abs((await match.boundingBox())!.y-offset)).toBeLessThan(2);
  expect(requests()).toBe(completedRequests);
  await explorer.getByLabel('Find explorer instrument').fill('Breakout example');
  await expect(cards).toHaveCount(1);await expect(match.locator('.tv-lightweight-charts')).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  await match.scrollIntoViewIfNeeded();
  await expect(match.locator('.tv-lightweight-charts')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({path:info.outputPath('volume-chart-grid-mobile.png'),fullPage:true});
  await explorer.getByRole('button',{name:'Table',exact:true}).click();await expect(explorer.locator('tbody tr')).toHaveCount(1);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} opening a chart keeps the remaining Explore history loading`,async({page})=>{
  test.setTimeout(60_000);
  const {broker,requests,rankings}=await setup(page,standalone);
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/v2/stocks/bars?*',async route=>{await gate;await route.fallback();});
  try{
    await page.getByRole('link',{name:'explore',exact:true}).click();
    const explorer=page.getByRole('region',{name:'Volume explorer'});
    await expect(explorer.getByRole('status')).toContainText('Loading charts');
    await explorer.getByRole('button',{name:'Open V000 chart',exact:true}).click();
    await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('V000');
    release();
    // Work advances while Explore is unmounted, without another ranking pass on return.
    await expect.poll(requests).toBeGreaterThan(2);
    await page.getByRole('link',{name:'explore',exact:true}).click();
    await expect(explorer.getByRole('status')).toHaveText('110 ranked',{timeout:30_000});
    expect(rankings()).toBe(1);
    await expect(explorer.locator('.explorer-card')).toHaveCount(110);
    await expect(explorer.locator('.explorer-chart-placeholder')).toHaveCount(0);
    await expect(explorer.getByText('Not loaded',{exact:true})).toHaveCount(0);
    await explorer.locator('.explorer-card').last().scrollIntoViewIfNeeded();
    await expect(explorer.locator('.explorer-card').last().locator('.tv-lightweight-charts')).toBeVisible();
    await expect(explorer.locator('.explorer-chart-placeholder')).toHaveCount(0);
    expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
  }finally{release();}
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} stopping history loading stays stopped and a daily refresh uses the new controls`,async({page})=>{
  const {broker,rankings}=await setup(page,standalone);
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/v2/stocks/bars?*',async route=>{await pending;await route.fallback();});
  try{
    await page.getByRole('link',{name:'explore',exact:true}).click();
    const explorer=page.getByRole('region',{name:'Volume explorer'});
    await expect(explorer.getByRole('status')).toContainText('Loading charts');
    await explorer.getByRole('button',{name:'Stop loading',exact:true}).click();
    await expect(explorer.getByRole('status')).toContainText('Loading stopped');release();
    await page.getByRole('link',{name:'terminal',exact:true}).click();
    await page.getByRole('link',{name:'explore',exact:true}).click();
    await expect(explorer.getByRole('status')).toContainText('Loading stopped');
    await expect(explorer.getByText('Loading stopped',{exact:true}).first()).toBeVisible();expect(rankings()).toBe(1);
    await explorer.getByLabel('Explorer timeframe').selectOption('1Day');
    await explorer.getByLabel('Top instruments by USD volume').fill('100');
    await explorer.getByRole('button',{name:'Refresh charts',exact:true}).click();
    await expect(explorer.getByRole('status')).toHaveText('100 ranked',{timeout:20_000});
    await expect(explorer.locator('.explorer-caption').first()).toContainText('1D');
    await expect(explorer.locator('.explorer-card').first().locator('.explorer-mini-chart')).toHaveAttribute('aria-label',/daily candlestick/);
    await expect(explorer.locator('.explorer-card').first().locator('.tv-lightweight-charts')).toBeVisible();
    expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
  }finally{release();}
});
