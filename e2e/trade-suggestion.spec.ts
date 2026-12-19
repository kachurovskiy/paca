import { expect, test, type Page } from '@playwright/test';
import { BrokerFixture, MINUTE, OPEN, unlock } from './support/broker';

async function setupTrade(page: Page, standalone = false) {
  const broker = new BrokerFixture();
  broker.equity = 10_000;
  broker.bid = 99.98;
  broker.ask = 100.02;
  broker.tradePrice = 100;
  await broker.install(page, standalone);
  await page.route('**/v2/stocks/*/bars?*', route => {
    const url = new URL(route.request().url());
    const minutes = url.searchParams.get('timeframe') === '1Min' ? 1 : 5;
    const falling = minutes === 1 || url.pathname.includes('/QQQ/');
    const width = minutes === 1 ? 2 : 1;
    const bars = Array.from({ length: 30 }, (_, i) => {
      const close = 100 + (i - 29) * (falling ? -0.25 : 0.25);
      const time = OPEN + (60 + (i - 29) * minutes) * MINUTE;
      return { t: new Date(time).toISOString(), o: close, h: close + width, l: close - width, c: close, v: 500 };
    });
    return route.fulfill({ json: { bars, next_page_token: null } });
  });
  await broker.connected(page);
  const setup = page.getByRole('region', { name: 'Trade setup' });
  const fill = setup.getByRole('button', { name: 'Fill ticket' });
  const risk = page.getByLabel('Equity risk percent');
  const qty = page.getByLabel('Order quantity');
  const limit = page.getByLabel('Limit price', { exact: true });
  const stop = page.getByLabel('Stop loss price');
  await expect(fill).toBeEnabled();
  return { broker, setup, fill, risk, qty, limit, stop };
}

test('the active pane and timeframe drive an editable setup without sending orders', async ({ page }, info) => {
  const { broker, setup, fill, risk, qty, limit, stop } = await setupTrade(page, true);
  await expect(risk).toHaveValue('1');
  await expect(setup).toContainText('Setup · 5m');
  await expect(setup).toContainText('Long · 33 shares');
  await expect(setup).toContainText('$99.00 / $100.00');
  const requests = () => broker.requests.filter(url => url.pathname.endsWith('/bars')).length;
  const before = requests();
  await risk.fill('0');
  await expect(setup).toContainText('Enter 0.01');
  await expect(fill).toHaveCount(0);
  await risk.fill('0.5');
  await expect(setup).toContainText('Long · 16 shares');
  await expect(qty).toHaveValue('1');
  expect(requests()).toBe(before);
  await fill.click();
  await expect(qty).toHaveValue('16');
  await expect(limit).toHaveValue('100.02');
  await expect(stop).toHaveValue('97.02');
  await expect(page.getByLabel('Attach stop loss', { exact: true })).toBeChecked();
  await expect(page.locator('.sell-button')).toBeDisabled();
  await expect(page.locator('.buy-button')).toBeEnabled();
  await page.locator('.quick-trade').screenshot({ path: info.outputPath('setup.png') });
  broker.ask = 100.25;
  await broker.advance(page, 1000);
  await expect(setup).toContainText('$100.25');
  await expect(limit).toHaveValue('100.02');
  await expect(stop).toHaveValue('97.02');

  await page.locator('[data-chart-id="chart-2"] .chart-symbol').click();
  await expect(setup).toContainText('Short · 16 shares');
  await expect(qty).toHaveValue('1');
  await expect(stop).toHaveCount(0);
  await page.locator('[data-chart-id="chart-1"] .chart-symbol').click();
  await expect(setup).toContainText('Long · 16 shares');
  await page.getByRole('button', { name: '1m', exact: true }).click();
  await expect(setup).toContainText('Short · 8 shares');
  await expect(setup).toContainText('Setup · 1m');
  await fill.click();
  await expect(qty).toHaveValue('8');
  await expect(limit).toHaveValue('99.98');
  await expect(stop).toHaveValue('105.98');
  await expect(page.locator('.buy-button')).toBeDisabled();
  await page.locator('[data-chart-id="chart-1"]').getByRole('button', { name: 'Replay', exact: true }).click();
  await expect(setup).toContainText('Exit replay');
  await expect(fill).toHaveCount(0);
  await expect(stop).toHaveCount(0);
  await page.reload();
  await unlock(page);
  await broker.ready(page);
  await expect(risk).toHaveValue('0.5');
  await expect(setup).toContainText('Short · 8 shares');
  await expect(qty).toHaveValue('1');
  await page.setViewportSize({ width: 390, height: 844 });
  await setup.screenshot({ path: info.outputPath('setup-mobile.png') });
  expect(broker.writes).toEqual([]);
  expect(broker.errors).toEqual([]);
});

test('applying a plan is local and an explicit buy uses the existing attached-stop workflow', async ({ page }) => {
  const { broker, fill, setup } = await setupTrade(page);
  await fill.click();
  expect(broker.writes).toEqual([]);
  await page.locator('.buy-button').click();
  await expect(page.locator('.trade-feedback')).toContainText('new');
  expect(broker.writes).toHaveLength(1);
  expect(broker.writes[0].body).toMatchObject({ symbol: 'SPY', side: 'buy', type: 'limit', qty: '33',
    limit_price: '100.02', order_class: 'oto', stop_loss: { stop_price: '97.02' }, extended_hours: false });
  await expect(setup).toContainText('Resolve working orders');
  expect(broker.errors).toEqual([]);
});

test('stale quotes permit a chart-close preview only', async ({ page }) => {
  const { broker, setup, fill } = await setupTrade(page);
  broker.quoteTimestamp = new Date(broker.now).toISOString();
  await broker.advance(page, 35_000);
  await page.getByRole('button', { name: 'Reconcile' }).click();
  await expect(setup).toContainText('Chart close preview');
  await expect(fill).toBeDisabled();
  expect(broker.writes).toEqual([]);
});

test('a short plan uses the bid and a buy stop only after explicit submission', async ({ page }) => {
  const { broker, setup, fill } = await setupTrade(page);
  await page.getByRole('button', { name: '1m', exact: true }).click();
  await expect(setup).toContainText('Short · 16 shares');
  await fill.click();
  await page.locator('.hotkeys input').check();
  await page.locator('.hotkeys input').blur();
  await page.keyboard.press('Alt+l');
  await expect(page.locator('.workspace-notice')).toContainText('direction shown');
  expect(broker.writes).toEqual([]);
  await page.locator('.sell-button').click();
  await expect(page.locator('.trade-feedback')).toContainText('new');
  expect(broker.writes).toHaveLength(1);
  expect(broker.writes[0].body).toMatchObject({ symbol: 'SPY', side: 'sell', type: 'limit', qty: '16',
    limit_price: '99.98', order_class: 'oto', stop_loss: { stop_price: '105.98' }, extended_hours: false });
  expect(broker.orders[0].legs?.[0].side).toBe('buy');
  expect(broker.errors).toEqual([]);
});
