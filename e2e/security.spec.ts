import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { BrokerFixture, stored, unlock } from './support/broker';
import { openPortfolio, openTerminal } from './support/portfolio';

for (const standalone of [false, true]) {
  const build = standalone ? 'standalone' : 'development';
  test(`${build} live trading hotkeys stay blocked while a dialog is open`, async ({ page }) => {
    const broker = new BrokerFixture();
    broker.positions = [{ symbol: 'SPY', qty: '10', side: 'long', avg_entry_price: '100', current_price: '101.2', market_value: '1012', unrealized_pl: '12', unrealized_plpc: '.012' }];
    await broker.install(page, standalone); await broker.connect(page, 'live'); await broker.ready(page, 'live');
    await page.getByLabel('Enable live trading').check();
    await page.getByLabel('Hotkeys: Alt+L / S / X').check();
    await page.getByRole('button', { name: 'Licenses', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Third-party licenses' });
    await expect(dialog).toBeVisible();
    // The opener retains focus outside the dialog, the original unsafe case.
    await expect(page.getByRole('button', { name: 'Licenses', exact: true })).toBeFocused();
    for (const key of ['l', 's', 'x']) await page.keyboard.press(`Alt+${key}`);
    await page.waitForTimeout(250);
    expect(broker.writes).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.keyboard.press('Alt+x');
    await expect.poll(() => broker.writes.length).toBe(1);
    expect(broker.writes[0].body).toMatchObject({ symbol: 'SPY', side: 'sell', qty: '10' });
  });

  test(`${build} missing submission permits an unrelated close and explicit durable recovery without resending`, async ({ page }) => {
    const broker = new BrokerFixture();
    broker.positions = [{ symbol: 'QQQ', qty: '10', side: 'long', avg_entry_price: '100', current_price: '101.2', market_value: '1012', unrealized_pl: '12', unrealized_plpc: '.012' }];
    await broker.install(page, standalone); await broker.connected(page);
    await page.route('**/v2/orders', route => route.request().method() === 'POST' ? route.abort('failed') : route.fallback());
    await page.locator('.buy-button').click();
    await expect(page.locator('.trade-feedback')).toContainText('uncertain');
    expect(broker.orders).toHaveLength(0);
    await page.unroute('**/v2/orders');
    await page.reload(); await unlock(page); await broker.ready(page);
    await page.getByRole('button', { name: 'Reconcile', exact: true }).click();
    await openPortfolio(page);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('dialog', { name: 'Close QQQ position' }).getByRole('button', { name: 'Close position', exact: true }).click();
    await expect.poll(() => broker.writes.length).toBe(1);
    expect(broker.writes[0].body).toMatchObject({ symbol: 'QQQ', side: 'sell', qty: '10' });
    if (standalone) await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Review missing order' }).click();
    const dialog = page.getByRole('dialog', { name: 'Review missing order' });
    const confirm = dialog.getByRole('button', { name: 'Confirm absence and release block' });
    const clientId = await dialog.locator('code').innerText();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await dialog.getByLabel('Enter client order ID').fill(clientId);
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('checkbox').check();
    await confirm.click(); await expect(dialog.getByRole('alert')).toContainText('one minute');
    await broker.advance(page, 61_000);
    await confirm.click(); await expect(dialog).toHaveCount(0);
    expect(broker.writes).toHaveLength(1);
    const records = await stored(page, 'manualCommands');
    expect(records.find(record => record.status === 'reviewed_absent')).toMatchObject({ absenceReview: { clientOrderId: clientId, basis: 'confirmed_with_broker' } });
    await page.reload(); await unlock(page); await broker.ready(page);
    await expect(page.getByRole('button', { name: 'Review missing order' })).toHaveCount(0);
    await openTerminal(page);
    await page.locator('.buy-button').click();
    await expect.poll(() => broker.writes.length).toBe(2);
    expect(broker.writes[1].body?.client_order_id).not.toBe(clientId);
    expect(broker.writes[1].body).toMatchObject({ symbol: 'SPY', side: 'buy' });
  });
}

test('development server sends anti-framing headers', async ({ request }) => {
  const response = await request.get('/');
  expect(response.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(response.headers()['x-frame-options']).toBe('DENY');
});

for (const sandbox of [false, true]) test(`standalone refuses to mount credentials inside a ${sandbox ? 'sandboxed' : 'cross-origin'} frame without server headers`, async ({ page }) => {
  const remoteRequests: string[] = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.href === 'http://embedding.test/') return route.fulfill({ contentType: 'text/html', body: `<iframe ${sandbox ? 'sandbox="allow-scripts"' : ''} src="http://127.0.0.1:5173/framed.html"></iframe>` });
    if (url.href === 'http://127.0.0.1:5173/framed.html') return route.fulfill({ contentType: 'text/html', body: await readFile('docs/index.html', 'utf8') });
    remoteRequests.push(url.href); return route.abort();
  });
  await page.goto('http://embedding.test/');
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('alert')).toContainText('open Paca directly');
  await expect(frame.getByLabel('Password', { exact: true })).toHaveCount(0);
  await expect(frame.getByRole('button', { name: 'Connect account', exact: true })).toHaveCount(0);
  expect(remoteRequests).toEqual([]);
});
