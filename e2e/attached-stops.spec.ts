import { openPortfolio } from './support/portfolio';
import { expect, test } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';

for (const standalone of [false, true]) for (const side of ['buy', 'sell'] as const) {
  test(`${standalone ? 'standalone' : 'development'} ${side} entry attaches one stop and retains it through reload`, async ({ page }, info) => {
    const broker = new BrokerFixture();
    await broker.install(page, standalone); await broker.connected(page);
    const stop = side === 'buy' ? '98' : '105';
    await page.getByLabel('Order quantity').fill('10');
    if (side === 'sell') {
      await page.getByRole('button', { name: 'Limit', exact: true }).click();
      await page.getByLabel('Limit price', { exact: true }).fill('101');
      await page.getByLabel('Order duration').selectOption('gtc');
    }
    await page.getByLabel('Attach stop loss', { exact: true }).check();
    await page.getByLabel('Stop loss price').fill(stop);
    await expect(page.getByLabel('Extended hours', { exact: true })).toBeDisabled();
    if (!standalone && side === 'buy') await page.screenshot({ path: info.outputPath('stop-entry.png'), fullPage: true });
    await page.locator(side === 'buy' ? '.buy-button' : '.sell-button').click();
    await expect(page.locator('.trade-feedback')).toContainText('new');
    expect(broker.writes).toHaveLength(1);
    expect(broker.writes[0].body).toMatchObject({ symbol: 'SPY', side, qty: '10', order_class: 'oto',
      type: side === 'buy' ? 'market' : 'limit', time_in_force: side === 'buy' ? 'day' : 'gtc',
      extended_hours: false, stop_loss: { stop_price: stop } });
    expect(broker.orders[0].legs?.[0].side).toBe(side === 'buy' ? 'sell' : 'buy');
    await openPortfolio(page,'Orders');
    const stopRow = page.locator('#portfolio-orders tbody tr').filter({ hasText: 'stop' });
    await expect(stopRow).toContainText('held');
    broker.orders[0].status = 'partially_filled'; broker.orders[0].filled_qty = '5';
    await page.getByRole('button', { name: 'Reconcile', exact: true }).click();
    await expect(stopRow).toContainText('held');
    broker.orders[0].status = 'filled'; broker.orders[0].filled_qty = '10';
    await page.getByRole('button', { name: 'Reconcile', exact: true }).click();
    await expect(stopRow).toContainText('new');
    await page.reload(); await unlock(page); await broker.ready(page);
    await openPortfolio(page,'Orders');
    await expect(stopRow).toContainText(side === 'buy' ? 'SELL' : 'BUY');
    await expect(stopRow).toContainText(`$${Number(stop).toFixed(2)}`);
    expect(broker.writes).toHaveLength(1);
    if (!standalone && side === 'buy') await page.screenshot({ path: info.outputPath('attached-stop.png'), fullPage: true });
    await stopRow.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(() => broker.writes.length).toBe(2);
    expect(broker.writes[1]).toMatchObject({ method: 'DELETE', path: '/v2/orders/order-1-stop' });
    await page.getByRole('button', { name: 'Reconcile', exact: true }).click();
    await expect(stopRow).toHaveCount(0);
    expect(broker.errors).toEqual([]);
  });
}

test('stops can be entered after hours and remain separate from extended-hours execution', async ({ page }) => {
  const broker = new BrokerFixture(); broker.now = Date.parse('2026-09-17T20:00:01Z');
  await broker.install(page); await broker.connected(page);
  await expect(page.getByLabel('Attach stop loss', { exact: true })).toBeEnabled();
  await page.getByLabel('Extended hours', { exact: true }).check();
  await page.getByLabel('Limit price', { exact: true }).fill('101.21');
  await page.locator('.buy-button').click();
  await expect.poll(() => broker.writes.length).toBe(1);
  expect(broker.writes[0].body).toMatchObject({ type: 'limit', extended_hours: true });
  expect(broker.writes[0].body).not.toHaveProperty('stop_loss');
  expect(broker.errors).toEqual([]);
});

test('a selected stop is never silently dropped as regular hours close, including hotkeys', async ({ page }) => {
  const broker = new BrokerFixture(); broker.now = Date.parse('2026-09-17T19:59:59Z');
  await broker.install(page); await broker.connected(page);
  await page.getByLabel('Attach stop loss', { exact: true }).check();
  await page.getByLabel('Stop loss price').fill('98');
  await page.getByLabel('Hotkeys: Alt+L / S / X').check();
  await broker.advance(page, 2000);
  await expect(page.locator('.buy-button')).toBeEnabled();
  await expect(page.getByLabel('Attach stop loss', { exact: true })).toBeChecked();
  await page.locator('[data-chart-id="chart-1"] .chart-symbol').click();
  await page.keyboard.press('Alt+l');
  await expect.poll(()=>broker.writes.length).toBe(1);
  expect(broker.writes[0].body).toMatchObject({extended_hours:false,order_class:'oto',stop_loss:{stop_price:'98'}});
  await page.getByLabel('Attach stop loss', { exact: true }).uncheck();
  await expect(page.getByLabel('Stop loss price')).toHaveCount(0);
  expect(broker.errors).toEqual([]);
});

test('invalid or blank stop prices cannot send an unprotected order', async ({ page }) => {
  const broker = new BrokerFixture(); await broker.install(page); await broker.connected(page);
  await page.getByLabel('Attach stop loss', { exact: true }).check();
  await page.locator('.buy-button').click();
  await expect(page.locator('.trade-feedback')).toContainText('positive stop price');
  await page.getByLabel('Stop loss price').fill('98.001'); await page.locator('.buy-button').click();
  await expect(page.locator('.trade-feedback')).toContainText('increments');
  await page.getByLabel('Stop loss price').fill('105'); await page.locator('.buy-button').click();
  await expect(page.locator('.trade-feedback')).toContainText('below the current market price');
  expect(broker.writes).toHaveLength(0);
  await page.getByLabel('Chart ticker', { exact: true }).fill('QQQ'); await page.getByLabel('Chart ticker', { exact: true }).press('Enter');
  await expect(page.getByLabel('Attach stop loss', { exact: true })).not.toBeChecked();
  expect(broker.errors).toEqual([]);
});

test('closing a position uses a plain exit even when the opening stop option is selected', async ({ page }) => {
  const broker = new BrokerFixture();
  broker.positions = [{ symbol: 'SPY', qty: '10', side: 'long', avg_entry_price: '100', current_price: '101.2', market_value: '1012', unrealized_pl: '12', unrealized_plpc: '.012' }];
  await broker.install(page); await broker.connected(page);
  await page.getByLabel('Attach stop loss', { exact: true }).check(); await page.getByLabel('Stop loss price').fill('98');
  await page.getByRole('button', { name: 'Close 100%', exact: true }).click();
  await expect.poll(() => broker.writes.length).toBe(1);
  expect(broker.writes[0].body).toMatchObject({ side: 'sell', qty: '10' });
  expect(broker.writes[0].body).not.toHaveProperty('order_class');
  expect(broker.writes[0].body).not.toHaveProperty('stop_loss');
  expect(broker.errors).toEqual([]);
});
