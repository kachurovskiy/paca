import { openPortfolio } from './support/portfolio';
import { expect, test, type Page } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';

async function protectedPosition(page: Page, standalone = false, side: 'buy' | 'sell' = 'buy') {
  const broker = new BrokerFixture();
  const holding = (qty: number) => qty ? [{ symbol: 'SPY', qty: String(side === 'buy' ? qty : -qty), side: side === 'buy' ? 'long' : 'short',
    avg_entry_price: '100', current_price: '101.2', market_value: String(qty * 101.2), unrealized_pl: '0', unrealized_plpc: '0' }] : [];
  await broker.install(page, standalone); await broker.connected(page);
  await page.getByLabel('Order quantity').fill('10');
  await page.getByLabel('Attach stop loss', { exact: true }).check();
  await page.getByLabel('Stop loss price').fill(side === 'buy' ? '98' : '105');
  await page.locator(side === 'buy' ? '.buy-button' : '.sell-button').click();
  await expect(page.locator('.trade-feedback')).toContainText('new');
  broker.orders[0].status = 'filled'; broker.orders[0].filled_qty = '10'; broker.positions = holding(10);
  await page.getByRole('button', { name: 'Reconcile', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Close 100%', exact: true })).toBeEnabled();
  return { broker, holding, stop: broker.orders[0].legs![0] };
}

for (const standalone of [false, true]) for (const side of ['buy', 'sell'] as const) {
  test(`${standalone ? 'standalone' : 'development'} fully closes a protected ${side} from ${standalone ? 'the sidebar' : 'Positions'}`, async ({ page }) => {
    const { broker, stop } = await protectedPosition(page, standalone, side);
    if(standalone)await page.getByRole('button', { name: 'Close 100%', exact: true }).dblclick();
    else {
      await openPortfolio(page);
      await page.locator('#portfolio-positions .portfolio-table').getByRole('button', { name: side === 'buy' ? 'Close' : 'Cover', exact: true }).click();
      await page.getByRole('dialog').getByRole('button',{name:side==='buy'?'Close position':'Cover position',exact:true}).dblclick();
    }
    await expect.poll(() => broker.writes.length).toBe(3);
    expect(broker.writes[1]).toMatchObject({ method: 'DELETE', path: `/v2/orders/${stop.id}` });
    expect(broker.writes[2]).toMatchObject({ method: 'POST', path: '/v2/orders', body: { side: side === 'buy' ? 'sell' : 'buy', qty: '10' } });
    expect(broker.writes[2].body).not.toHaveProperty('stop_loss');
    expect(stop.status).toBe('canceled');
    await expect(page.locator(standalone?'.trade-feedback':'.workspace-notice')).toContainText('new');
    await page.reload(); await unlock(page); await broker.ready(page);
    expect(broker.writes).toHaveLength(3); expect(broker.errors).toEqual([]);
  });
}

test('full-close hotkey waits for acknowledged cancellation and adjusts for a stop fill', async ({ page }) => {
  const { broker, holding, stop } = await protectedPosition(page);
  broker.deferCancellation = true;
  await page.getByLabel('Hotkeys: Alt+L / S / X').check();
  await page.locator('[data-chart-id="chart-1"] .chart-symbol').click(); await page.keyboard.press('Alt+x');
  await expect.poll(() => broker.writes.length).toBe(2);
  await page.waitForTimeout(350); expect(broker.writes).toHaveLength(2);
  stop.status = 'canceled'; stop.filled_qty = '4'; broker.positions = holding(6);
  await expect.poll(() => broker.writes.length).toBe(3);
  expect(broker.writes[2].body).toMatchObject({ side: 'sell', qty: '6' });
  await expect(page.locator('.trade-feedback')).toContainText('Sell 6');
  expect(broker.errors).toEqual([]);
});

test('unconfirmed stop cancellation survives reload without placing or resending a close', async ({ page }) => {
  const { broker, stop } = await protectedPosition(page, true); broker.deferCancellation = true;
  await page.getByRole('button', { name: 'Close 100%', exact: true }).click();
  await expect(page.locator('.trade-feedback')).toContainText('cancellation is not confirmed');
  expect(broker.writes).toHaveLength(2);
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(page.getByRole('button', { name: 'Close 100%', exact: true })).toBeDisabled();
  expect(broker.writes).toHaveLength(2);
  stop.status = 'canceled';
  await page.getByRole('button', { name: 'Reconcile', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Close 100%', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Close 100%', exact: true }).click();
  await expect.poll(() => broker.writes.length).toBe(3);
  expect(broker.writes[2].body).toMatchObject({ side: 'sell', qty: '10' });
  expect(broker.errors).toEqual([]);
});
