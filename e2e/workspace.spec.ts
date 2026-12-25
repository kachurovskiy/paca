import { expect, test } from '@playwright/test';
import { BrokerFixture, MINUTE, unlock } from './support/broker';
import { INDICATORS } from '../src/charting/indicators';

async function setup(page:Parameters<BrokerFixture['install']>[0]) {
  const broker=new BrokerFixture();await broker.install(page);
  await page.route('**/v2/stocks/*/bars?*',route=>{
    const bars=Array.from({length:600},(_,i)=>{const o=100+i*.004+Math.sin(i*.08)*1.8,c=o+Math.sin(i*1.7)*.5;return {t:new Date(broker.now-(600-i)*5*MINUTE).toISOString(),o,c,h:Math.max(o,c)+.3,l:Math.min(o,c)-.3,v:10000+(i%17)*2500};});
    return route.fulfill({json:{bars,next_page_token:null}});
  });
  await broker.connected(page);await expect(page.locator('.chart-overlay')).toHaveCount(0);return broker;
}

for(const environment of ['paper','live'])test(`${environment} account figures share the top bar and transient warnings never resize the chart`,async({page},info)=>{
  const broker=new BrokerFixture(true);await broker.install(page);await broker.connect(page,environment);await broker.ready(page,environment);
  await expect(page.locator('.chart-overlay')).toHaveCount(0);
  await broker.advance(page,1000);
  const header=page.locator('.app-header'),summary=page.getByLabel('Account summary');
  await expect(page.locator('.brand,.account-strip')).toHaveCount(0);
  const top=(await header.boundingBox())!;
  expect(top.height).toBeLessThan(60);
  for(const label of ['Account equity',"Today's P/L",'Cash balance','Buying power','Market data'])
    await expect(summary.locator('dt',{hasText:label})).toBeInViewport();
  await expect(header.locator('.market-clock')).toBeInViewport();
  await page.screenshot({path:info.outputPath('compact-header.png')});
  const canvas=page.locator('.chart-canvas').first(),before=await canvas.boundingBox();
  const pattern='**/v2/stocks/snapshots?*';
  await page.route(pattern,route=>route.fulfill({status:400,json:{message:'Temporary quote failure'}}));
  await broker.advance(page,15_000);
  await expect(page.locator('.session-status [role=alert]')).toContainText('Temporary quote failure');
  expect(await canvas.boundingBox()).toEqual(before);
  await page.screenshot({path:info.outputPath('warning-overlay.png')});
  await page.unroute(pattern);await broker.advance(page,15_000);await broker.advance(page,1000);
  await expect(page.locator('.session-status [role=alert]')).toHaveCount(0);
  expect(await canvas.boundingBox()).toEqual(before);
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await expect(header.locator('.mode-badge')).toBeVisible();
  await header.locator('.market-clock').scrollIntoViewIfNeeded();
  await expect(header.locator('.market-clock')).toBeInViewport();
  await expect(summary.locator('.data-stat')).toBeVisible();
  expect(broker.errors).toEqual([]);
});

test('drawing rail, object tree, focus mode and responsive workspace remain usable',async({page},info)=>{
  await page.emulateMedia({colorScheme:'dark'});
  await page.setViewportSize({width:1440,height:900});const broker=await setup(page);
  await expect(page.locator('html')).toHaveCSS('color-scheme','light');
  await expect(page.locator('.workspace-sidebar')).toHaveCSS('background-color','rgb(255, 255, 255)');
  await page.getByLabel('Add ticker').fill('NVDA, AAPL, TSLA, AMD, MSFT, META, AMZN, GOOGL');await page.getByRole('button',{name:'Add symbol',exact:true}).click();
  await page.getByLabel('Dismiss notification').click();
  await page.screenshot({path:info.outputPath('workspace-desktop.png'),fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(1440);
  expect(await page.evaluate(()=>document.documentElement.scrollHeight)).toBe(900);
  await page.getByRole('button',{name:'6 charts',exact:true}).click();
  await expect(page.locator('[data-chart-id="chart-1"]').getByRole('button',{name:'Load older history for SPY',exact:true})).toBeInViewport();
  await page.getByRole('button',{name:'1 chart',exact:true}).click();
  await page.getByRole('button',{name:'Trend tools',exact:true}).click();
  await expect(page.getByRole('menu')).toHaveCSS('background-color','rgb(255, 255, 255)');
  await page.getByRole('menuitemcheckbox',{name:'Horizontal line',exact:true}).click();
  const box=(await page.locator('.chart-canvas').boundingBox())!;
  await page.mouse.click(box.x+box.width*.55,box.y+box.height*.35);
  await page.getByRole('button',{name:'Object tree',exact:true}).click();
  await expect(page.locator('.object-list')).toContainText('Horizontal');
  await page.getByRole('button',{name:'Delete Horizontal drawing',exact:true}).click();
  await expect(page.locator('.object-list')).not.toContainText('Horizontal');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.object-list')).toContainText('Horizontal');
  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('.object-list')).not.toContainText('Horizontal');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('button',{name:'Undo drawing',exact:true})).toBeDisabled();
  await page.keyboard.press('Control+y');
  await expect(page.locator('.object-list')).toContainText('Horizontal');
  await page.keyboard.press('Escape');await expect(page.getByLabel('Drawing tool',{exact:true})).toHaveValue('Cursor');
  await page.keyboard.press('Control+k');await expect(page.getByLabel('Chart ticker',{exact:true})).toBeFocused();
  await page.keyboard.type('AMD');await page.keyboard.press('Control+z');
  await expect(page.getByLabel('Chart ticker',{exact:true})).toHaveValue('SPY');
  await expect(page.locator('.object-list')).toContainText('Horizontal');
  await page.getByRole('button',{name:'Focus charts',exact:true}).click();
  await expect(page.locator('.workspace-sidebar')).toHaveCount(0);await expect(page.locator('.trading-dock')).toHaveCount(0);
  await page.getByRole('button',{name:'Focus charts',exact:true}).click();await page.getByRole('button',{name:'Back to watchlist',exact:true}).click();
  await page.screenshot({path:info.outputPath('workspace-single.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await expect(page.getByLabel('Chart ticker',{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('workspace-mobile.png'),fullPage:true});
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('bulk watchlists and more than twelve studies persist without truncation',async({page})=>{
  test.setTimeout(60_000);const broker=await setup(page);
  const symbols=Array.from({length:350},(_,i)=>`S${i}`);
  await page.getByLabel('Add ticker').fill(symbols.join(', '));await page.getByRole('button',{name:'Add symbol',exact:true}).click();
  await expect(page.locator('.list-count')).toHaveText('352');
  expect(await page.locator('.watchlist-items strong').count()).toBeLessThan(30);
  await page.getByLabel('Filter watchlist').fill('S349');await expect(page.locator('.watchlist-items')).toContainText('S349');
  await expect(page.locator('.watchlist-items')).toContainText('101.2');
  await page.getByRole('button',{name:'1 chart',exact:true}).click();await page.locator('.indicators-trigger').click();
  await page.getByLabel('Search indicators').fill(INDICATORS.sma.name);
  for(let i=0;i<13;i++)await page.locator('.indicator-result strong').getByText(INDICATORS.sma.name,{exact:true}).click();
  await expect(page.locator('.active-studies>div')).toHaveCount(15);await page.getByLabel('Close indicators').click();
  await page.waitForTimeout(500);await page.reload();await unlock(page);await broker.ready(page);
  await expect(page.locator('.list-count')).toHaveText('352');await page.getByLabel('Filter watchlist').fill('S349');await expect(page.locator('.watchlist-items')).toContainText('S349');
  await expect(page.locator('.indicator-legend>span')).toHaveCount(15);expect(broker.errors).toEqual([]);
});
