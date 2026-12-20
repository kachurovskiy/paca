import { expect, test, type Page, type Route } from '@playwright/test';
import { BrokerFixture, rawStored, unlock } from './support/broker';

function fills(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    activity_type: 'FILL', type: 'fill', id: 'fill-' + (i + 1), order_id: 'order-' + i, symbol: 'SPY',
    side: i % 2 ? 'sell' : 'buy', qty: '1', price: i % 2 ? '102' : '100',
    transaction_time: new Date(Date.UTC(2026, 8, 15, 14, i)).toISOString(),
  }));
}

async function start(page: Page, standalone: boolean, heldRequests: number[]) {
  const broker = new BrokerFixture();
  broker.activities = fills(202);
  await broker.install(page, standalone);
  const cursors: (string | null)[] = [], held = new Map<number, Route>();
  await page.route('**/v2/account/activities/FILL?*', async route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('direction')).toBe('asc');
    const request = cursors.push(query.get('page_token'));
    if (heldRequests.includes(request)) held.set(request, route);
    else await route.fallback();
  });
  await broker.connected(page);
  expect(cursors).toEqual([]);
  await page.getByRole('link', { name: 'history', exact: true }).click();
  const status = page.locator('.history-sync');
  await expect(status).toContainText('100 fills saved');
  await expect(status).toContainText('100 new · 1 page');
  await expect(status).toContainText('Last fill');
  await expect(status).toContainText('elapsed');
  await expect(status.getByRole('progressbar')).toBeVisible();
  await expect.poll(() => cursors).toEqual([null, 'fill-100']);
  await expect(page.locator('.history-note')).toContainText('Partial import');
  await expect(page.locator('.outcome-stats dd').nth(1)).toHaveText('50');
  return { broker, status, cursors, held };
}

test('reopening mid-import and after completion restores encrypted fills before loading only new ones', async ({ page }, info) => {
  const { broker, status, cursors, held } = await start(page, true, [2, 5]);
  await page.screenshot({ path: info.outputPath('history-progress.png') });
  const rows = await rawStored(page, 'research');
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain('fill-100');

  // Lose the in-flight response without giving the app a chance to pause.
  await page.reload();
  await unlock(page);
  await broker.ready(page);
  await expect(status).toContainText('202 fills saved');
  await expect(status).toContainText('102 new · 2 pages');
  expect(cursors).toEqual([null, 'fill-100', 'fill-100', 'fill-200']);
  const closed = page.locator('.outcome-stats dd').nth(1);
  await expect(closed).toHaveText('101');
  const trades = page.getByRole('region', { name: 'Trades table', exact: true });
  await trades.getByRole('button', { name: 'Show more trades' }).click();
  await expect(trades.locator('tbody tr')).toHaveCount(101);

  broker.activities = fills(204);
  await page.reload();
  await unlock(page);
  await broker.ready(page);
  await expect(status).toContainText('Checking for new fills');
  await expect(closed).toHaveText('101');
  await expect.poll(() => cursors.at(-1)).toBe('fill-202');
  await held.get(5)!.fallback();
  await expect(status).toContainText('204 fills saved');
  await expect(status).toContainText('2 new · 1 page');
  await expect(closed).toHaveText('102');
  expect(cursors).toHaveLength(5);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

test('Pause, a failed continuation and Resume keep exactly the last saved page', async ({ page }) => {
  const { broker, status, cursors } = await start(page, false, [2]);
  await page.getByRole('button', { name: 'Pause import' }).click();
  await expect(status).toContainText('Import paused');
  await expect(page.locator('.history-note')).toContainText('Partial import');
  const closed = page.locator('.outcome-stats dd').nth(1);
  await expect(closed).toHaveText('50');
  const resume = page.getByRole('button', { name: 'Resume import' });
  broker.badHistory = true;
  await resume.click();
  await expect(page.getByRole('alert')).toContainText('incomplete');
  await expect(closed).toHaveText('50');
  broker.badHistory = false;
  await resume.click();
  await expect(status).toContainText('Up to date');
  await expect(closed).toHaveText('101');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(cursors).toEqual([null, 'fill-100', 'fill-100', 'fill-100', 'fill-200']);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

test('the ticket respects paused imports and updates a complete comparison on a new fill', async ({page})=>{
  const {broker,status,cursors} = await start(page,false,[2]);
  await page.getByRole('button',{name:'Pause import'}).click();
  await expect(status).toContainText('Import paused');
  await page.getByRole('link',{name:'terminal',exact:true}).click();
  const history = page.getByRole('region',{name:'Your trade history'});
  await expect(history).toContainText('100 fills saved');
  await expect(history.getByRole('table')).toHaveCount(0);
  expect(cursors).toEqual([null,'fill-100']);
  await history.getByRole('button',{name:'Resume import'}).click();
  await expect(history).toContainText('101/101');
  await history.locator('summary').click();
  await expect(history).toContainText('No prediction scores yet');
  expect(cursors).toEqual([null,'fill-100','fill-100','fill-200']);

  await broker.advance(page,180_000);
  const at = new Date(broker.now-60_000).toISOString();
  broker.activities.push(...fills(204).slice(-2).map((fill,i)=>({
    ...fill,transaction_time:i ? at : new Date(broker.now-120_000).toISOString(),
  })));
  broker.orders.push({id:'order-203',symbol:'SPY',side:'sell',qty:'1',filled_qty:'1',status:'filled',type:'market',
    client_order_id:'recent-sell',submitted_at:at,updated_at:at,filled_at:at,filled_avg_price:'102'});
  const reconcile = page.getByRole('button',{name:'Reconcile',exact:true});
  await reconcile.click();
  await expect(history).toContainText('102/102');
  await expect(history).toContainText('Previous exitWin');
  await reconcile.click();
  await expect(history.getByRole('button',{name:'Refresh'})).toBeEnabled();
  expect(cursors.slice(4)).toEqual(['fill-202']);
  expect(broker.writes).toEqual([]);
  expect(broker.errors).toEqual([]);
});

test('Resume after 1,700 fills accepts a short sale at a page boundary and its cover on the next page', async ({ page }) => {
  const broker = new BrokerFixture();
  const rows = fills(1802);
  rows[1799] = { ...rows[1799], symbol: 'AMD', side: 'sell_short', qty: '2', price: '' };
  rows[1800] = { ...rows[1800], symbol: 'AMD', qty: '2' };
  broker.activities = rows;
  await broker.install(page, true);
  await broker.connected(page);
  await page.getByRole('link', { name: 'history', exact: true }).click();

  const status = page.locator('.history-sync');
  const alert = page.getByRole('alert');
  const cursors = () => broker.requests.filter(url => url.pathname.endsWith('/activities/FILL'))
    .map(url => url.searchParams.get('page_token'));
  await expect(alert).toContainText('Row 100 on this page has a missing or invalid price field.');
  await expect(status).toContainText('1,700 fills saved');
  expect(cursors()).toHaveLength(18);
  expect(cursors().at(-1)).toBe('fill-1700');

  rows[1799].price = '102';
  await page.getByRole('button', { name: 'Resume import' }).click();
  await expect(status).toContainText('1,802 fills saved');
  await expect(status).toContainText('102 new · 2 pages');
  await expect(alert).toHaveCount(0);
  expect(cursors().slice(18)).toEqual(['fill-1700', 'fill-1800']);
  const totals = page.locator('.outcome-stats dd');
  await expect(totals.nth(1)).toHaveText('901');
  await expect(totals.nth(2)).toHaveText('+$1,804.00');
  const short = page.getByRole('region', { name: 'Trades table', exact: true })
    .getByRole('row').filter({ hasText: 'AMD' });
  await expect(short).toContainText('short');
  await expect(short).toContainText('+$4.00');

  await page.reload();
  await unlock(page);
  await broker.ready(page);
  await expect(status).toContainText('0 new · 1 page');
  await expect(short).toContainText('+$4.00');
  expect(cursors().slice(20)).toEqual(['fill-1802']);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});
