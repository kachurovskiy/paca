import { expect, test, type Page } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';
import { EXPLORER_NOW, explorerBars } from './support/explorer-bars';

const opinion = {verdict: 'caution', summary: 'Synthetic review: wait for confirmation.', entry: 'Near resistance.', protection: 'No attached stop supplied.',
  timing: 'Daily bars cannot establish the current spread.', invalidation: 'Below support.', strengths: ['Consolidation'], concerns: ['No breakout yet']};
async function setup(page: Page, standalone = false) {
  const broker = new BrokerFixture(); broker.now = EXPLORER_NOW;
  broker.orders = [{id: 'pending-one', client_order_id: 'private-broker-identifier', symbol: 'SPY', side: 'buy', type: 'limit', qty: '3', filled_qty: '0',
    status: 'new', limit_price: '101', time_in_force: 'day', submitted_at: new Date(broker.now).toISOString(), updated_at: new Date(broker.now).toISOString()}];
  await broker.install(page, standalone);
  const daily = explorerBars('1Day');
  await page.route('**/v2/calendar?*', route => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({json: daily.sessions.filter(s => s.date >= (query.get('start') ?? '') && s.date <= (query.get('end') ?? '9999'))
      .map(s => ({date: s.date, open: '09:30', close: '16:00'}))});
  });
  await page.route('**/v2/stocks/bars?*', route => {
    const symbols = new URL(route.request().url()).searchParams.get('symbols')!.split(',');
    return route.fulfill({json: {bars: Object.fromEntries(symbols.map(symbol => [symbol, daily.bars])), next_page_token: null}});
  });
  return broker;
}
async function configure(page: Page) {
  await page.getByRole('link', {name: 'settings', exact: true}).click();
  const settings = page.getByRole('region', {name: 'Settings', exact: true});
  await settings.getByLabel('OpenRouter API key', {exact: true}).fill('synthetic-openrouter-key');
  await settings.getByLabel('OpenRouter model', {exact: true}).fill('test/vision');
  await settings.getByRole('button', {name: 'Save AI settings'}).click();
  await expect(settings.getByRole('status')).toContainText('saved');
  return settings;
}
for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} settings enable cached order opinions and explicit ticket reviews without broker writes`, async ({page}, info) => {
  const broker = await setup(page, standalone), requests: any[] = [];
  await page.route('https://openrouter.ai/api/v1/chat/completions', async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    expect(body.response_format.json_schema.name).toBe('pending_trade_opinion');
    expect(JSON.stringify(body)).not.toContain('private-broker-identifier'); expect(JSON.stringify(body)).not.toContain(broker.accountId);
    const data = JSON.parse(body.messages[1].content[0].text);
    expect(data.candles.length).toBeGreaterThanOrEqual(60); expect(data.candles.at(-1)[0]).toBe('2026-09-17');
    await route.fulfill({json: {choices: [{finish_reason: 'stop', message: {content: JSON.stringify(opinion)}}], usage: {cost: .002}}});
  });
  // Settings is usable before connecting a brokerage account.
  const settings = await configure(page); expect(requests).toHaveLength(0);
  await page.screenshot({path: info.outputPath('ai-settings.png'), fullPage: true});
  await broker.connected(page);
  await page.getByRole('link', {name: 'portfolio', exact: true}).click();
  const row = page.locator('[data-order-review="pending-one"]');
  await expect(row.locator('.trade-opinion summary')).toContainText('Caution');
  await row.locator('.trade-opinion summary').click();
  await expect(row).toContainText('Daily candles through 2026-09-17'); await expect(row).toContainText('No breakout yet');
  await page.screenshot({path: info.outputPath('ai-working-order.png'), fullPage: true});
  expect(requests).toHaveLength(1);
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(row.locator('.trade-opinion summary')).toContainText('Caution'); expect(requests).toHaveLength(1);
  await page.getByRole('link', {name: 'terminal', exact: true}).click();
  const ticket = page.getByRole('region', {name: 'Quick trade', exact: true});
  await ticket.getByRole('button', {name: 'Limit', exact: true}).click();
  await ticket.getByLabel('Limit price', {exact: true}).fill('104');
  await ticket.getByLabel('Order quantity').fill('9');
  await ticket.getByRole('button', {name: 'Review long ticket'}).click();
  await expect(ticket.locator('.trade-opinion summary')).toContainText('Caution'); expect(requests).toHaveLength(2);
  await ticket.locator('.trade-opinion summary').click(); await expect(ticket).toContainText('Reviewed buy 9 SPY');
  await ticket.getByLabel('Order quantity').fill('10'); await expect(ticket.locator('.trade-opinion')).toHaveCount(0);
  await ticket.getByRole('button', {name: 'Review short ticket'}).click();
  await expect(ticket.locator('.trade-opinion summary')).toContainText('Caution'); expect(requests).toHaveLength(3);
  expect(JSON.parse(requests[2].messages[1].content[0].text).trade).toMatchObject({side: 'sell', purpose: 'entry', quantity: 10});
  await page.screenshot({path: info.outputPath('ai-ticket-opinion.png'), fullPage: true});
  await page.getByRole('link', {name: 'settings', exact: true}).click();
  await settings.getByLabel('AI trade opinions', {exact: true}).uncheck();
  await settings.getByRole('button', {name: 'Save AI settings'}).click(); await expect(settings.getByRole('status')).toContainText('saved');
  await page.getByRole('link', {name: 'terminal', exact: true}).click();
  await expect(ticket.getByRole('button', {name: 'Review long ticket'})).toHaveCount(0);
  await page.getByRole('link', {name: 'portfolio', exact: true}).click(); await expect(row.locator('.trade-opinion')).toHaveCount(0);
  expect(requests).toHaveLength(3); expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('synthetic-openrouter-key');
});

test('failed automatic opinions pause until explicit retry and canceled orders lose their review', async ({page}) => {
  const broker = await setup(page); let calls = 0;
  await page.route('https://openrouter.ai/api/v1/chat/completions', route => {
    calls++;
    return calls === 1 ? route.fulfill({status: 429, json: {error: {message: 'private provider diagnostic'}}})
      : route.fulfill({json: {choices: [{finish_reason: 'stop', message: {content: JSON.stringify(opinion)}}]}});
  });
  await configure(page); await broker.connected(page); await page.getByRole('link', {name: 'portfolio', exact: true}).click();
  const orders = page.getByRole('region', {name: 'Stock orders', exact: true});
  await expect(orders.getByRole('alert')).toContainText('rate limit');
  await orders.getByRole('button', {name: 'Refresh', exact: true}).click();
  expect(calls).toBe(1); await expect(orders).not.toContainText('private provider diagnostic');
  await orders.getByRole('button', {name: 'Retry opinions'}).click(); await expect(orders.locator('.trade-opinion')).toHaveCount(1);
  broker.orders[0].status = 'canceled'; await orders.getByRole('button', {name: 'Refresh', exact: true}).click();
  await expect(orders.locator('.trade-opinion')).toHaveCount(0); expect(calls).toBe(2);
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});
