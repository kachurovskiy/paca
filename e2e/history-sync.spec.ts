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
  await page.route('**/v2/account/activities/FILL?*', route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('direction')).toBe('asc');
    const request = cursors.push(query.get('page_token'));
    if (heldRequests.includes(request)) held.set(request, route);
    else return route.fallback();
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
