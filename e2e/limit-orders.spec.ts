import { expect, test } from '@playwright/test';
import { BrokerFixture } from './support/broker';

for (const standalone of [false, true]) for (const time of ['2026-09-17T22:00:00Z', '2026-09-18T02:00:00Z']) {
  test(`200 GIS at 30.50 uses the entered limit with a stale quote (${time}, standalone ${standalone})`, async ({ page }) => {
    const broker = new BrokerFixture();
    broker.now = Date.parse(time); broker.quoteTimestamp = new Date(broker.now - 300_000).toISOString();
    broker.tradePrice = 31; broker.bid = 30.9; broker.ask = 31.1;
    await broker.install(page, standalone); await broker.connected(page);
    await page.getByLabel('Chart ticker', { exact: true }).fill('GIS');
    await page.getByLabel('Chart ticker', { exact: true }).press('Enter');
    await expect(page.getByRole('region', { name: 'Quick trade' })).toContainText('Trade GIS');
    await page.getByLabel('Order quantity').fill('200');
    await page.getByLabel('Extended hours', { exact: true }).check();

    // A blank limit must not silently choose a price from a stale quote.
    await page.locator('.buy-button').click();
    await expect(page.locator('.trade-feedback')).toContainText('Enter a limit price manually.');
    expect(broker.writes).toHaveLength(0);

    await page.getByLabel('Limit price', { exact: true }).fill('30.5');
    await page.locator('.buy-button').click();
    await expect(page.locator('.trade-feedback')).toContainText('GIS: Buy 200');
    expect(broker.writes).toHaveLength(1);
    expect(broker.writes[0].body).toMatchObject({ symbol: 'GIS', qty: '200', side: 'buy', type: 'limit',
      limit_price: '30.5', time_in_force: 'day', extended_hours: true });
    expect(broker.writes[0].body).not.toHaveProperty('stop_loss');
    expect(broker.errors).toEqual([]);
  });
}
