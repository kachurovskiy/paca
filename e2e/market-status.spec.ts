import { expect,test } from '@playwright/test';
import { BrokerFixture } from './support/broker';

const calendar=[
  {date:'2026-12-24',open:'09:30',close:'13:00',session_open:'0400',session_close:'1700'},
  {date:'2026-12-28',open:'09:30',close:'16:00',session_open:'0400',session_close:'2000'},
  {date:'2026-12-29',open:'09:30',close:'16:00',session_open:'0400',session_close:'2000'},
];
const calendarFor=(url:string)=>{
  const query=new URL(url).searchParams;
  return calendar.filter(day=>day.date>=(query.get('start')??'')&&day.date<=(query.get('end')??'9999'));
};
for(const standalone of [false,true])test(`${standalone?'standalone':'development'} header shows extended trading and counts down across the Christmas closure`,async({page},info)=>{
  const broker=new BrokerFixture(true);broker.now=Date.parse('2026-12-24T21:59:30Z');
  await broker.install(page,standalone);
  await page.route('**/v2/clock',route=>route.fulfill({json:{is_open:false,timestamp:new Date(broker.now).toISOString(),next_open:'2026-12-28T14:30:00Z',next_close:'2026-12-28T21:00:00Z'}}));
  const calendarReads:string[]=[];
  await page.route('**/v2/calendar?*',route=>{calendarReads.push(route.request().url());return route.fulfill({json:calendarFor(route.request().url())});});
  await broker.connected(page);
  const regular=page.getByRole('group',{name:'Regular US market',exact:true}),extended=page.getByRole('group',{name:'Extended US market',exact:true});
  await expect(regular).toContainText('US market closed');
  await expect(extended).toContainText('After-hours open');await expect(extended).toContainText('Closes in <1m');
  const header=page.locator('.app-header'),height=(await header.boundingBox())!.height;
  expect(height).toBeLessThan(60);
  await extended.scrollIntoViewIfNeeded();await expect(extended).toBeInViewport();
  // Header and chart history share the range cache. The countdown must not refetch either range.
  // The paused clock also pauses the read scheduler's microtasks.
  await expect.poll(async()=>{await broker.advance(page,100);return page.locator('.chart-overlay,.cached-candles').count();}).toBe(0);
  await expect.poll(()=>calendarReads.length).toBe(2);
  const initialReads=[...calendarReads];
  await page.screenshot({path:info.outputPath('extended-market-open.png')});
  await broker.advance(page,31_000);
  await expect(extended).toContainText('Extended hours closed');await expect(extended).toContainText('Opens in 3d 3h 00m');
  expect((await header.boundingBox())!.height).toBe(height);
  expect(calendarReads).toEqual(initialReads);
  await page.setViewportSize({width:390,height:844});
  await extended.scrollIntoViewIfNeeded();await expect(extended).toBeInViewport();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({path:info.outputPath('extended-market-closed-mobile.png')});
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});

test('header distinguishes overnight from pre-market while the regular session is closed',async({page})=>{
  const broker=new BrokerFixture(true);broker.now=Date.parse('2026-12-28T08:59:50Z');
  await broker.install(page);
  await page.route('**/v2/calendar?*',route=>route.fulfill({json:calendarFor(route.request().url())}));
  await page.route('**/v2/clock',route=>route.fulfill({json:{is_open:false,timestamp:new Date(broker.now).toISOString(),next_open:'2026-12-28T14:30:00Z',next_close:'2026-12-28T21:00:00Z'}}));
  await broker.connected(page);
  const extended=page.getByRole('group',{name:'Extended US market',exact:true});
  await expect(extended).toContainText('Overnight open');await expect(extended).toContainText('Closes in <1m');
  await broker.advance(page,11_000);
  await expect(extended).toContainText('Pre-market open');await expect(extended).toContainText('Closes in 5h 30m');
  await expect(page.getByRole('group',{name:'Regular US market',exact:true})).toContainText('US market closed');
  expect(broker.errors).toEqual([]);expect(broker.writes).toEqual([]);
});
