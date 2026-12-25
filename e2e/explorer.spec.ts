import { expect,test,type Page } from '@playwright/test';
import { BrokerFixture, PASSWORD, unlock } from './support/broker';
import { EXPLORER_NOW,explorerBars } from './support/explorer-bars';
import { chartLabels } from './support/chart-labels';
import { alertBells } from './support/alert-bells';
import { VaultCipher } from '../src/core/vault';
import { initialWorkspace } from '../src/charting/workspace';
import { writeFile } from 'node:fs/promises';

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} optional AI daily scan uses vision, stays manual and reuses encrypted results after reload`,async({page},info)=>{
  const {broker,rankings}=await setup(page,standalone);
  broker.assetCatalog=broker.assetCatalog.slice(0,2);
  // Full charts and batch scans must describe the same daily series. Changed prices intentionally invalidate AI findings.
  await page.route('**/v2/stocks/V000/bars?*',route=>route.fulfill({json:{bars:explorerBars('1Day',true).bars,next_page_token:null}}));
  const requests:{symbol:string;model:string;image:string}[]=[];
  const legacyPattern='Price is consolidating below resistance after a rebound from support. A confirmed breakout needs stronger volume and a close above the range.';
  let catalogs=0,active=0,peak=0;
  await page.route('https://openrouter.ai/api/v1/**',async route=>{
    if(route.request().url().includes('/models')){
      catalogs++;
      expect(route.request().headers().authorization).toBeUndefined();
      await route.fulfill({json:{data:[{id:'test/vision',name:'Test vision',architecture:{input_modalities:['text','image'],output_modalities:['text']},supported_parameters:['structured_outputs'],pricing:{prompt:'0.000001',completion:'0.000002'}}]}});
      return;
    }
    const body=route.request().postDataJSON(),data=JSON.parse(body.messages[1].content[0].text),image=body.messages[1].content[1].image_url.url;
    expect(route.request().headers().authorization).toBe('Bearer synthetic-openrouter-key');
    expect(data.timeframe).toBe('1Day');expect(data.candles.length).toBeGreaterThanOrEqual(60);
    expect(data.candles.at(-1)[0]).toBe('2026-09-17');expect(image).toMatch(/^data:image\/png;base64,/);
    requests.push({symbol:data.symbol,model:body.model,image});active++;peak=Math.max(peak,active);
    await route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({direction:data.symbol==='V000'?'long':'none',pattern:data.symbol==='V000'?legacyPattern:'No clear setup',summary:'Synthetic chart research.',trigger:'Close above resistance with volume.',invalidation:'A close below support.',entry:data.symbol==='V000'?100:null,stop:data.symbol==='V000'?95:null,target:data.symbol==='V000'?110:null,alerts:[{price:100,direction:'up',label:'Resistance',reason:'Prior range high.'}]})}}],usage:{cost:.002}}});
    active--;
  });
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const panel=page.getByLabel('AI daily chart scanner');
  await page.getByRole('button',{name:'Setups',exact:true}).click();
  expect(requests).toEqual([]);expect(catalogs).toBe(0);
  await expect(panel.getByRole('button',{name:'Scan daily charts',exact:true})).toBeDisabled();
  await page.getByRole('link',{name:'settings',exact:true}).click();
  const settings=page.getByRole('region',{name:'Settings',exact:true});
  await settings.getByRole('button',{name:'Load vision models'}).click();
  await expect(settings.locator('datalist option')).toHaveCount(1);
  await settings.getByLabel('OpenRouter API key',{exact:true}).fill('synthetic-openrouter-key');
  await settings.getByLabel('OpenRouter model',{exact:true}).fill('test/vision');
  await settings.getByLabel('AI stock count').fill('2');
  await settings.getByRole('button',{name:'Save AI settings'}).click();
  await expect(settings.getByLabel('OpenRouter API key',{exact:true})).toHaveValue('');
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await page.getByRole('button',{name:'Setups',exact:true}).click();
  await expect(page.locator('.explorer-progress')).toContainText('2 ranked');
  const ranked=rankings();
  await panel.getByRole('button',{name:'Scan daily charts',exact:true}).click();
  await expect(panel.getByRole('status')).toContainText('Scan complete · 2 reviewed · 1 potential setup');
  expect(requests.map(r=>r.symbol)).toEqual(['V000','V001']);expect(peak).toBe(1);expect(rankings()).toBe(ranked);
  await expect(page.locator('.explorer-setup-card')).toHaveCount(1);
  await page.getByRole('button',{name:'Review V000 AI analysis',exact:true}).click();
  const detail=page.getByRole('dialog',{name:'V000 analysis'});
  await expect(detail.getByLabel('V000 AI review')).toContainText('2.00:1 reward/risk');
  await expect(detail.getByRole('heading',{name:'Chart pattern',exact:true})).toBeVisible();
  await expect(detail.locator('p').filter({hasText:legacyPattern})).toBeVisible();
  await detail.getByRole('button',{name:'Close analysis',exact:true}).click();
  await panel.getByLabel('Review AI result').selectOption('V001');
  const noSetup=page.getByRole('dialog',{name:'V001 analysis'});
  await expect(noSetup.getByRole('heading',{name:'No clear setup',exact:true})).toBeVisible();
  await expect(noSetup).toContainText('No setup');
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Review V000 AI analysis',exact:true}).click();
  await writeFile(info.outputPath('ai-chart-input.png'),Buffer.from(requests[0].image.split(',')[1],'base64'));
  await page.screenshot({path:info.outputPath('ai-scan.png'),fullPage:true});
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain('synthetic-openrouter-key');
  const persisted=await page.evaluate(()=>JSON.parse(localStorage.getItem('paca.vault.1.openrouter')!));
  expect(persisted.ciphertext).toBeTruthy();expect(persisted.apiKey).toBeUndefined();
  await detail.getByRole('button',{name:'Review V000 daily chart'}).click();
  await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('V000');
  await page.getByRole('button',{name:'AI alerts',exact:true}).click();
  const aiAlerts=page.getByRole('dialog',{name:'V000 AI alerts'});
  await aiAlerts.getByRole('button',{name:'Suggest alert levels'}).click();
  await expect(aiAlerts).toContainText('Prior range high.');expect(requests).toHaveLength(2);
  await aiAlerts.getByRole('button',{name:'Review alert'}).click();
  await expect(aiAlerts.getByLabel('Alert price')).toHaveValue('100');
  await aiAlerts.getByRole('button',{name:'Create alert',exact:true}).click();
  await expect(aiAlerts.getByRole('button',{name:'Alert active'})).toBeDisabled();
  await aiAlerts.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('link',{name:'explore',exact:true}).click();expect(requests).toHaveLength(2);
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await page.getByRole('button',{name:'Setups',exact:true}).click();
  await page.getByRole('button',{name:'Review V000 AI analysis',exact:true}).click();
  await expect(detail.getByLabel('V000 AI review')).toContainText('Saved result');
  await expect(detail.getByRole('button',{name:'Alert active'})).toBeDisabled();
  await expect(detail.getByRole('heading',{name:'Chart pattern',exact:true})).toBeVisible();
  await expect(detail).toContainText(legacyPattern);
  await detail.getByRole('button',{name:'Close analysis',exact:true}).click();
  await panel.getByRole('button',{name:'Scan daily charts',exact:true}).click();
  await expect(panel.getByRole('status')).toContainText('Scan complete · 2 reviewed');
  expect(requests).toHaveLength(2);expect(catalogs).toBe(1);
  await page.getByRole('link',{name:'settings',exact:true}).click();
  await settings.getByRole('button',{name:'Remove API key'}).click();
  await expect(settings.getByRole('status')).toContainText('removed');
  await expect(settings.getByLabel('OpenRouter model',{exact:true})).toHaveValue('anthropic/claude-opus-5.5');
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await page.getByRole('button',{name:'Setups',exact:true}).click();
  await expect(panel.getByRole('button',{name:'Scan daily charts',exact:true})).toBeDisabled();
  expect(await page.evaluate(()=>localStorage.getItem('paca.vault.1.openrouter'))).toBeNull();
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('an OpenRouter rate limit pauses the scan without an automatic retry',async({page})=>{
  const {broker}=await setup(page);broker.assetCatalog=broker.assetCatalog.slice(0,2);
  let calls=0;
  await page.route('https://openrouter.ai/api/v1/chat/completions',route=>{calls++;return route.fulfill({status:429,json:{error:{message:'sensitive provider diagnostics'}}});});
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const panel=page.getByLabel('AI daily chart scanner');
  await page.getByRole('link',{name:'settings',exact:true}).click();
  const settings=page.getByRole('region',{name:'Settings',exact:true});
  await settings.getByLabel('OpenRouter API key',{exact:true}).fill('synthetic-openrouter-key');
  await settings.getByLabel('OpenRouter model',{exact:true}).fill('test/vision');
  await settings.getByLabel('AI stock count').fill('2');
  await settings.getByRole('button',{name:'Save AI settings'}).click();
  await expect(settings.getByRole('status')).toContainText('saved');
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await page.getByRole('button',{name:'Setups',exact:true}).click();
  await panel.getByRole('button',{name:'Scan daily charts',exact:true}).click();
  await expect(panel.getByRole('alert')).toContainText('OpenRouter rate limit reached');
  await expect(panel.getByRole('status')).toContainText('Scan paused');
  expect(calls).toBe(1);await expect(panel).not.toContainText('sensitive provider diagnostics');
  await panel.getByLabel('Review AI result').selectOption('V001');
  await expect(page.getByRole('dialog',{name:'V001 analysis'})).toContainText('Waiting');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

async function setup(page:Page,standalone=false,filterPrices=false,allBreakouts=false){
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
      const snapshot=(symbol==='BRKX'||allBreakouts?hourly:flat).snapshot,index=broker.assetCatalog.findIndex(a=>a.symbol===symbol);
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
      const bars=(symbol==='BRKX'||allBreakouts?(isDaily?daily:hourly):(isDaily?flatDaily:flat)).bars;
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
  await expect(explorer.getByRole('status')).toHaveText('110 ranked · 1 match',{timeout:30_000});
  await expect(explorer.locator('.explorer-caption').first()).toContainText('2026-09-16 · previous trading day');
  // Today's volume has the opposite ordering; yesterday's leader must remain first.
  await expect(explorer.locator('.explorer-card').first()).toHaveAttribute('aria-label','V000 USD volume rank 1');
  const catalogs=broker.requests.filter(request=>request.pathname==='/v2/assets').length;
  await broker.advance(page,3*3600_000);
  await explorer.getByRole('button',{name:'Scan options',exact:true}).click();
  await explorer.getByLabel('Top instruments by USD volume').fill('100');
  await explorer.getByRole('button',{name:'Refresh scan',exact:true}).click();
  await expect(explorer.getByRole('status')).toHaveText('100 ranked · 0 matches',{timeout:30_000});
  await expect(explorer.locator('.explorer-caption').first()).toContainText('Ranking reused from');
  expect(snapshots).toEqual([110,100]);
  await page.reload();await unlock(page);await broker.ready(page);
  await expect(explorer.getByRole('status')).toHaveText('110 ranked · 1 match',{timeout:30_000});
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
  await expect(explorer.getByRole('status')).toHaveText('3 ranked · 1 match');
  const downloaded=requests(),ranked=rankings(),catalogReads=broker.requests.filter(request=>request.pathname==='/v2/assets').length;
  await explorer.getByRole('button',{name:'Open BRKX chart',exact:true}).click();
  const chart=page.locator('[data-chart-id="chart-1"]');
  // The scan holds completed candles; Terminal also receives the current live candle.
  // Deliver that trade explicitly so the assertion does not race socket subscription.
  await expect.poll(()=>broker.subscribed(page,'trades')).toContain('BRKX');broker.quote(page);
  await expect(chart.locator('.bar-count')).toHaveText(`${(explorerBars().bars.length+1).toLocaleString('en-US')} bars`);
  await expect.poll(()=>reads.length).toBeGreaterThan(0);
  expect(reads.every(read=>read.start===explorerBars().bars.at(-2)!.t||
    (read.end!==null&&Date.parse(read.end)<Date.parse(explorerBars().bars[0].t)))).toBe(true);
  await page.reload();await unlock(page);await broker.ready(page);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await expect(explorer.getByRole('status')).toHaveText('3 ranked · 1 match');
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
  await expect(explorer.getByRole('status')).toHaveText('3 ranked · 1 match');
  await explorer.getByLabel('Explorer timeframe').selectOption('1Day');
  await explorer.getByRole('button',{name:'Refresh scan',exact:true}).click();
  await expect(explorer.locator('.explorer-mini-chart').first()).toHaveAttribute('aria-label',/daily candlestick/);
  await expect(explorer.getByRole('status')).toHaveText('3 ranked · 1 match');
  const downloaded=requests();
  await broker.advance(page,7*3600_000);
  // Any unnecessary history refresh would now fail despite the intact persisted cache.
  let unexpectedRequests=0;
  await page.route('**/v2/stocks/bars?*',async route=>{unexpectedRequests++;await route.abort('failed');});
  await page.reload();await unlock(page);await broker.ready(page);
  await expect(explorer.getByRole('status')).toHaveText('3 ranked · 1 match');
  await explorer.getByLabel('Explorer timeframe').selectOption('1Day');
  await explorer.getByRole('button',{name:'Refresh scan',exact:true}).click();
  await expect(explorer.locator('.explorer-mini-chart').first()).toHaveAttribute('aria-label',/daily candlestick/);
  await expect(explorer.getByRole('status')).toHaveText('3 ranked · 1 match');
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
  await expect(explorer.getByRole('status')).toHaveText('16 ranked · 0 matches');
  await broker.advance(page,3*3600_000);offline=true;
  await page.reload();await unlock(page);await broker.ready(page);
  await card.scrollIntoViewIfNeeded();
  // Saved candles render while the refresh is still pending, before its failure.
  await expect(card.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(card.locator('.explorer-card-status')).toContainText('Scanning');release();
  await expect(explorer.getByRole('status')).toHaveText('16 ranked · 0 matches · 4 refreshes failed');
  await expect(card).toContainText('Showing cached candles');await expect(card).toContainText('Cannot reach Alpaca');
  await expect(card.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(card.locator('.explorer-card-plan')).toHaveCount(0);
  await page.screenshot({path:info.outputPath('cached-explore-refresh-failed.png')});
  const top=await page.evaluate(()=>window.scrollY),ranked=rankings();
  reads.length=0;offline=false;
  await card.getByRole('button',{name:'Retry V008 history'}).click();
  await expect(card).not.toContainText('refresh failed');await expect(card).toContainText('No recent upside break');
  expect(reads.length).toBeGreaterThan(0);expect(reads.flat().every(symbol=>symbol==='V008')).toBe(true);
  expect(Math.abs(await page.evaluate(()=>window.scrollY)-top)).toBeLessThan(3);
  reads.length=0;
  await explorer.getByRole('button',{name:'Retry failed histories (3)',exact:true}).evaluate(button=>(button as HTMLButtonElement).click());
  await expect(explorer.getByRole('status')).toHaveText('16 ranked · 0 matches');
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
  await expect(explorer.getByRole('status')).toHaveText('8 ranked · 0 matches · 4 refreshes failed');
  await card.scrollIntoViewIfNeeded();await expect(card.locator('.explorer-chart-placeholder')).toHaveText('History unavailable');
  const ranked=rankings();reads.length=0;offline=false;
  await card.getByRole('button',{name:'Retry V004 history'}).click();
  await expect(card.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(card).toContainText('No recent upside break');
  expect(reads).toEqual([['V004']]);expect(rankings()).toBe(ranked);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} explorer ranks beyond 100, highlights hourly setups and opens their charts`,async({page},info)=>{
  test.setTimeout(60_000);
  const {broker,requests,rankings}=await setup(page,standalone);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.getByLabel('Explorer timeframe')).toHaveValue('1Hour');
  await explorer.getByRole('button',{name:'Scan options',exact:true}).click();
  await expect(explorer.getByLabel('Top instruments by USD volume')).toHaveValue('300');
  await expect(explorer.getByLabel('Minimum reward to risk')).toHaveValue('2');
  await expect(explorer.getByRole('status')).toHaveText('110 ranked · 1 match',{timeout:30_000});
  await explorer.getByRole('button',{name:'Table',exact:true}).click();
  await expect(explorer.locator('tbody tr')).toHaveCount(110);
  await expect(explorer.getByRole('columnheader',{name:'USD volume',exact:true})).toBeVisible();
  await expect(explorer.locator('tbody tr').first().locator('td').nth(2)).toHaveText('$110M');
  const match=explorer.locator('tr.explorer-match');
  await expect(match).toContainText('BRKX');await expect(match.locator('td').first()).toHaveText('105');
  await expect(match).toContainText('2.07:1');
  await explorer.getByLabel('Find explorer instrument').fill('BRKX');
  await expect(explorer.locator('tbody tr')).toHaveCount(1);
  await match.getByRole('button',{name:'Review BRKX breakout analysis'}).click();
  await expect(page.getByRole('dialog',{name:'BRKX analysis'})).toContainText('3 candles ago');
  await page.keyboard.press('Escape');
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
  const catalogReads=broker.requests.filter(request=>request.pathname==='/v2/assets').length,rankingReads=rankings();
  await explorer.getByRole('button',{name:'Refresh scan',exact:true}).click();
  await expect(explorer.getByRole('status')).toHaveText('110 ranked · 1 match',{timeout:10_000});
  expect(requests()).toBe(completedRequests);expect(rankings()).toBe(rankingReads);
  expect(broker.requests.filter(request=>request.pathname==='/v2/assets').length).toBe(catalogReads);
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} volume grid scrolls continuously with bounded charts and restores the selected stock on return`,async({page},info)=>{
  test.setTimeout(60_000);
  const {broker,requests}=await setup(page,standalone,true);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'}),cards=explorer.locator('.explorer-card');
  await expect(explorer.getByRole('status')).toHaveText('107 ranked · 1 match',{timeout:30_000});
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
  await expect(match).toHaveClass(/explorer-match/);await expect(match).toContainText('2.07:1 R/R');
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
  // Browser Back restores the same location too, without another scan.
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

for(const standalone of [false,true])test(`${standalone?'standalone':'development'} opening a chart keeps the remaining Explore scan running`,async({page})=>{
  test.setTimeout(60_000);
  const {broker,requests,rankings}=await setup(page,standalone);
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/v2/stocks/bars?*',async route=>{await gate;await route.fallback();});
  try{
    await page.getByRole('link',{name:'explore',exact:true}).click();
    const explorer=page.getByRole('region',{name:'Volume explorer'});
    await expect(explorer.getByRole('status')).toContainText('Scanning breakouts');
    await explorer.getByRole('button',{name:'Open V000 chart',exact:true}).click();
    await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('V000');
    release();
    // Work advances while Explore is unmounted, without another ranking pass on return.
    await expect.poll(requests).toBeGreaterThan(2);
    await page.getByRole('link',{name:'explore',exact:true}).click();
    await expect(explorer.getByRole('status')).toHaveText('110 ranked · 1 match',{timeout:30_000});
    expect(rankings()).toBe(1);
    await expect(explorer.locator('.explorer-card')).toHaveCount(110);
    await expect(explorer.locator('.explorer-chart-placeholder')).toHaveCount(0);
    await expect(explorer.getByText('Not scanned',{exact:true})).toHaveCount(0);
    await explorer.locator('.explorer-card').last().scrollIntoViewIfNeeded();
    await expect(explorer.locator('.explorer-card').last().locator('.tv-lightweight-charts')).toBeVisible();
    await expect(explorer.locator('.explorer-chart-placeholder')).toHaveCount(0);
    expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
  }finally{release();}
});

test('explicitly stopping preserves unfinished rows and a daily refresh uses the new controls',async({page})=>{
  test.setTimeout(60_000);
  const {broker,rankings}=await setup(page);
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.getByRole('status')).toContainText('Scanning breakouts');
  await explorer.getByRole('button',{name:'Stop scan',exact:true}).click();
  await expect(explorer.getByRole('status')).toContainText('Scan stopped');
  await page.getByRole('link',{name:'terminal',exact:true}).click();
  await page.getByRole('link',{name:'explore',exact:true}).click();
  await expect(explorer.getByRole('status')).toContainText('Scan stopped');
  await expect(explorer.getByText('Scan stopped',{exact:true}).first()).toBeVisible();
  expect(rankings()).toBe(1);
  await explorer.getByLabel('Explorer timeframe').selectOption('1Day');
  await explorer.getByRole('button',{name:'Scan options',exact:true}).click();
  await explorer.getByLabel('Top instruments by USD volume').fill('100');
  await explorer.getByRole('button',{name:'Refresh scan',exact:true}).click();
  await expect(explorer.getByRole('status')).toHaveText('100 ranked · 0 matches',{timeout:20_000});
  await expect(explorer.locator('.explorer-caption').first()).toContainText('1D');
  await expect(explorer.locator('.explorer-card').first().locator('.explorer-mini-chart')).toHaveAttribute('aria-label',/daily candlestick/);
  await expect(explorer.locator('.explorer-card').first().locator('.tv-lightweight-charts')).toBeVisible();
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});


for(const standalone of [false,true])test(`${standalone?'standalone':'development'} Explore keeps independent Market and Setups filters and scroll without rescan requests`,async({page},info)=>{
  test.setTimeout(60_000);
  const {broker,requests,rankings}=await setup(page,standalone,false,true);
  let paid=0;await page.route('https://openrouter.ai/api/v1/chat/completions',route=>{paid++;return route.abort();});
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.locator('.explorer-progress')).toHaveText('110 ranked · 110 matches',{timeout:30_000});
  await expect(explorer.getByLabel('Top instruments by USD volume')).toHaveCount(0);
  await explorer.getByLabel('Find explorer instrument').fill('Volume instrument');
  const marketCard=explorer.locator('[data-explorer-symbol="V080"]');await marketCard.scrollIntoViewIfNeeded();
  const marketTop=await page.evaluate(()=>window.scrollY);
  const reads=requests(),ranked=rankings();
  await explorer.getByRole('button',{name:'Setups',exact:true}).click();
  await expect(explorer.getByRole('button',{name:'Setups',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBe(0);
  await explorer.getByLabel('Find setup',{exact:true}).fill('Volume instrument');
  await explorer.getByLabel('Setup source').selectOption('breakout');
  await explorer.getByLabel('Setup direction').selectOption('long');
  await explorer.getByLabel('Minimum setup reward to risk').fill('2');
  const setupCard=explorer.getByRole('article',{name:'V070 setups',exact:true});await setupCard.scrollIntoViewIfNeeded();
  const setupTop=await page.evaluate(()=>window.scrollY),offset=(await setupCard.boundingBox())!.y;
  await explorer.getByRole('button',{name:'Market',exact:true}).click();
  await expect(explorer.getByLabel('Find explorer instrument')).toHaveValue('Volume instrument');
  await expect.poll(async()=>Math.abs(await page.evaluate(()=>window.scrollY)-marketTop)).toBeLessThan(2);
  await expect(marketCard.locator('.tv-lightweight-charts')).toBeVisible();
  await explorer.getByRole('button',{name:'Setups',exact:true}).click();
  await expect(explorer.getByLabel('Setup source')).toHaveValue('breakout');
  await expect(explorer.getByLabel('Setup direction')).toHaveValue('long');
  await expect(explorer.getByLabel('Minimum setup reward to risk')).toHaveValue('2');
  await expect.poll(async()=>Math.abs(await page.evaluate(()=>window.scrollY)-setupTop)).toBeLessThan(2);
  await setupCard.getByRole('button',{name:'Review V070 breakout analysis',exact:true}).click();
  const detail=page.getByRole('dialog',{name:'V070 analysis'});
  await expect(detail).toContainText('Entry');await expect(detail).toContainText('Stop');
  await detail.getByRole('button',{name:'Close analysis',exact:true}).click();
  await expect(setupCard.getByRole('button',{name:'Review V070 breakout analysis',exact:true})).toBeFocused();
  await expect.poll(async()=>Math.abs(await page.evaluate(()=>window.scrollY)-setupTop)).toBeLessThan(2);
  await setupCard.getByRole('button',{name:'V070',exact:true}).click();
  await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('V070');
  await page.goBack();
  await expect(explorer.getByRole('button',{name:'Setups',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect.poll(async()=>Math.abs((await setupCard.boundingBox())!.y-offset)).toBeLessThan(2);
  expect(requests()).toBe(reads);expect(rankings()).toBe(ranked);expect(paid).toBe(0);
  await page.setViewportSize({width:390,height:844});
  await setupCard.scrollIntoViewIfNeeded();await setupCard.getByRole('button',{name:'Review V070 breakout analysis',exact:true}).click();
  await expect(detail).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await detail.screenshot({path:info.outputPath('setup-details-mobile.png')});
  await page.keyboard.press('Escape');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('Setups groups breakout and AI findings without mixing their direction or levels',async({page},info)=>{
  const {broker,requests,rankings}=await setup(page,true);broker.assetCatalog=broker.assetCatalog.filter(a=>['BRKX','V000'].includes(String(a.symbol)));
  let paid=0;
  await page.route('https://openrouter.ai/api/v1/chat/completions',route=>{
    paid++;return route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({direction:'short',pattern:'Daily resistance',summary:'Synthetic opposing daily thesis.',
      trigger:'Close below support.',invalidation:'Above resistance.',entry:100,stop:105,target:80,alerts:[{price:105,direction:'up',label:'Resistance',reason:'Range high.'}]})}}]}});
  });
  await page.getByRole('link',{name:'settings',exact:true}).click();
  const settings=page.getByRole('region',{name:'Settings',exact:true});
  await settings.getByLabel('OpenRouter API key',{exact:true}).fill('synthetic-openrouter-key');
  await settings.getByLabel('OpenRouter model',{exact:true}).fill('test/vision');await settings.getByLabel('AI stock count').fill('2');
  await settings.getByRole('button',{name:'Save AI settings'}).click();await expect(settings.getByRole('status')).toContainText('saved');
  await page.getByRole('link',{name:'explore',exact:true}).click();
  const explorer=page.getByRole('region',{name:'Volume explorer'});
  await expect(explorer.locator('.explorer-progress')).toHaveText('2 ranked · 1 match');
  await explorer.getByRole('button',{name:'Setups',exact:true}).click();expect(paid).toBe(0);
  await explorer.getByRole('button',{name:'Scan daily charts',exact:true}).click();
  await expect(page.getByLabel('AI daily chart scanner').getByRole('status')).toContainText('2 reviewed');
  await expect(explorer.locator('.explorer-setup-card')).toHaveCount(2);
  const group=explorer.getByRole('article',{name:'BRKX setups',exact:true});
  await expect(group).toContainText('Breakout scanner · 1H · Long');await expect(group).toContainText('AI daily · 1D · Short');
  await expect(group.locator('.explorer-setup-evidence')).toHaveCount(2);
  const reads=requests(),ranked=rankings();
  await explorer.getByLabel('Setup source').selectOption('breakout');await explorer.getByLabel('Setup direction').selectOption('short');
  await expect(explorer.locator('.explorer-setup-card')).toHaveCount(0);
  await explorer.getByLabel('Setup source').selectOption('all');await explorer.getByLabel('Setup direction').selectOption('long');await explorer.getByLabel('Minimum setup reward to risk').fill('3');
  await expect(explorer.locator('.explorer-setup-card')).toHaveCount(0);
  await explorer.getByLabel('Setup direction').selectOption('short');await expect(group.locator('.explorer-setup-evidence')).toHaveCount(1);
  await group.getByRole('button',{name:'Review BRKX AI analysis',exact:true}).click();
  const detail=page.getByRole('dialog',{name:'BRKX analysis'});
  await expect(detail.getByLabel('BRKX AI review')).toContainText('Stop $105.00');
  await detail.getByRole('button',{name:'Review alert',exact:true}).click();await detail.getByLabel('Alert price').fill('106');
  await detail.getByRole('button',{name:'Create alert',exact:true}).click();
  await detail.screenshot({path:info.outputPath('grouped-setup-details.png')});
  await page.keyboard.press('Escape');
  await explorer.getByRole('button',{name:'Market',exact:true}).click();await expect(explorer.locator('.explorer-card')).toHaveCount(2);
  await expect(explorer.locator('.tv-lightweight-charts')).toHaveCount(2);
  await page.screenshot({path:info.outputPath('explore-market.png'),fullPage:true});
  await explorer.getByRole('button',{name:'Setups',exact:true}).click();
  await page.screenshot({path:info.outputPath('explore-setups.png'),fullPage:true});
  expect(requests()).toBe(reads);expect(rankings()).toBe(ranked);expect(paid).toBe(2);expect(broker.writes).toEqual([]);expect(broker.errors).toEqual([]);
});
