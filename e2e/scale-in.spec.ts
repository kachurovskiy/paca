import { expect, test } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';

for (const standalone of [false, true]) for (const side of ['buy', 'sell'] as const) {
  test(`${standalone ? 'standalone' : 'development'} adds to a protected ${side} position without canceling its stops`, async ({ page }) => {
    const broker = new BrokerFixture(), stopPrice = side === 'buy' ? '98' : '105';
    const holding = (qty: number) => [{ symbol: 'SPY', qty: String(side === 'buy' ? qty : -qty), side: side === 'buy' ? 'long' : 'short',
      avg_entry_price: '100', current_price: '101.2', market_value: String((side === 'buy' ? qty : -qty) * 101.2), unrealized_pl: '0', unrealized_plpc: '0' }];
    await broker.install(page, standalone); await broker.connected(page);
    const entry = page.locator(side === 'buy' ? '.buy-button' : '.sell-button');
    const opposite = page.locator(side === 'buy' ? '.sell-button' : '.buy-button');
    await page.getByLabel('Order quantity').fill('10');
    await page.getByLabel('Attach stop loss', { exact: true }).check();
    await page.getByLabel('Stop loss price').fill(stopPrice);
    await entry.click(); await expect(page.locator('.trade-feedback')).toContainText('new');
    await expect(entry).toBeDisabled();
    broker.orders[0].status = 'partially_filled'; broker.orders[0].filled_qty = '5'; broker.positions = holding(5);
    await page.getByRole('button', { name: 'Reconcile', exact: true }).click(); await expect(entry).toBeDisabled();
    await page.getByLabel('Hotkeys: Alt+L / S / X').check();
    await page.locator('[data-chart-id="chart-1"] .chart-symbol').click();
    await page.keyboard.press(side === 'buy' ? 'Alt+l' : 'Alt+s');
    await expect(page.locator('.trade-feedback')).toContainText('existing order');
    expect(broker.writes).toHaveLength(1);

    broker.orders[0].status = 'filled'; broker.orders[0].filled_qty = '10'; broker.positions = holding(10);
    await page.getByRole('button', { name: 'Reconcile', exact: true }).click(); await expect(entry).toBeEnabled();
    await expect(opposite).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Close 100%', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Close 25%', exact: true })).toBeDisabled();
    await expect(page.locator('.quick-trade')).toContainText('Existing stops keep their current quantities.');
    const originalStop = structuredClone(broker.orders[0].legs![0]);
    await page.reload(); await unlock(page); await broker.ready(page); await expect(entry).toBeEnabled();

    await page.getByLabel('Order quantity').fill('3');
    await page.getByLabel('Attach stop loss', { exact: true }).check();
    await page.getByLabel('Stop loss price').fill(stopPrice);
    await entry.click(); await expect(page.locator('.trade-feedback')).toContainText('new');
    expect(broker.writes).toHaveLength(2);
    expect(broker.writes[1].body).toMatchObject({ side, qty: '3', order_class: 'oto', stop_loss: { stop_price: stopPrice } });
    expect(broker.orders[0].legs![0]).toEqual(originalStop);
    expect(broker.orders[1].legs![0].qty).toBe('3');
    await expect(entry).toBeDisabled();

    broker.orders[1].status = 'filled'; broker.orders[1].filled_qty = '3'; broker.positions = holding(13);
    await page.getByRole('button', { name: 'Reconcile', exact: true }).click(); await expect(entry).toBeEnabled();
    await page.getByLabel('Order quantity').fill('2');
    await page.getByLabel('Attach stop loss', { exact: true }).uncheck();
    await page.getByLabel('Hotkeys: Alt+L / S / X').check();
    await page.locator('[data-chart-id="chart-1"] .chart-symbol').click();
    await page.keyboard.press(side === 'buy' ? 'Alt+l' : 'Alt+s');
    await expect(page.locator('.trade-feedback')).toContainText('new');
    await expect.poll(() => broker.writes.length).toBe(3);
    expect(broker.writes[2].body).toMatchObject({ side, qty: '2' });
    expect(broker.writes[2].body).not.toHaveProperty('stop_loss');
    expect(broker.writes.every(write => write.method === 'POST')).toBe(true);
    expect(broker.orders[0].legs![0]).toEqual(originalStop);
    expect(broker.errors).toEqual([]);
  });
}
