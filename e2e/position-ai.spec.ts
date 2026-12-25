import { expect, test } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';
import { EXPLORER_NOW, explorerBars } from './support/explorer-bars';
import { openPortfolio, openTerminal } from './support/portfolio';

for (const standalone of [false, true]) for (const short of [false, true]) test(`${standalone ? 'standalone' : 'development'} reviews an existing ${short ? 'short' : 'long'} position and adds only reviewed AI alerts`, async ({page}, info) => {
  const broker = new BrokerFixture(); broker.now = EXPLORER_NOW;
  broker.positions = [{symbol: 'SPY', qty: short ? '-10' : '10', side: short ? 'short' : 'long', avg_entry_price: '100', current_price: '101.2', market_value: '1012', unrealized_pl: '12', unrealized_plpc: '.012'}];
  broker.orders = [{id: 'private-stop', client_order_id: 'private-stop-client', symbol: 'SPY', side: short ? 'buy' : 'sell', type: 'stop', qty: '5', filled_qty: '0', status: 'held', stop_price: short ? '105' : '95', submitted_at: '', updated_at: ''}];
  await broker.install(page, standalone);
  const daily = explorerBars('1Day');
  await page.route('**/v2/calendar?*', route => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({json: daily.sessions.filter(s => s.date >= (query.get('start') ?? '') && s.date <= (query.get('end') ?? '9999'))
      .map(s => ({date: s.date, open: '09:30', close: '16:00'}))});
  });
  await page.route('**/v2/stocks/bars?*', route => route.fulfill({json: {bars: {SPY: daily.bars}, next_page_token: null}}));
  const requests: any[] = []; let evidenceDate = '', evidencePrice = 0, evidenceClose = 0, firstCandle = '', candleCount = 0;
  await page.route('https://openrouter.ai/api/v1/chat/completions', route => {
    const body = route.request().postDataJSON(); requests.push(body);
    expect(body.response_format.json_schema.name).toBe('existing_position_opinion');
    const data = JSON.parse(body.messages[1].content[0].text);
    evidenceDate = data.candles[10][0]; evidencePrice = data.candles[10][2]; evidenceClose = data.candles[10][4];
    firstCandle = data.candles[0][0]; candleCount = data.candles.length;
    expect(data.position).toMatchObject({symbol: 'SPY', side: short ? 'short' : 'long', quantity: requests.length === 1 ? 10 : 9,
      averageEntry: 100, stops: [{quantity: 5, stopPrice: short ? 105 : 95, status: 'held'}]});
    expect(data.trade).toBeUndefined(); expect(data.candles.at(-1)[0]).toBe('2026-09-17');
    expect(JSON.stringify(body)).not.toContain('private-stop'); expect(JSON.stringify(body)).not.toContain(broker.accountId);
    return route.fulfill({json: {choices: [{finish_reason: 'stop', message: {content: JSON.stringify({assessment: 'caution',
      summary: 'Synthetic existing-position analysis.', trend: short ? 'A rebound threatens the short.' : 'The long is near resistance.',
      protection: 'The known stop is held and covers only part of the position.', invalidation: 'Watch the range boundary.',
      actions: [{type: 'hold', price: null, fraction: null, reason: 'Review the existing protection before changing it.'}],
      plan: {stop: short ? 105 : 95, target: short ? 90 : 110, horizonSessions: 20, reviewAfterSessions: 5},
      chartReferences: [{label: 'Cited swing high', price: evidencePrice, date: evidenceDate}, {label: 'Volume event', price: null, date: evidenceDate}],
      strengths: [], concerns: ['Partial protection'], alerts: [{price: short ? 105 : 95, direction: short ? 'up' : 'down', label: 'Range boundary', reason: 'Prior range edge.'}]})}}], usage: {cost: .002}}});
  });
  await broker.connected(page); await openPortfolio(page);
  const open = page.getByRole('button', {name: 'Analyse SPY position with AI'}), dialog = page.getByRole('region', {name: 'SPY AI position analysis'});
  await open.click(); await expect(dialog.getByRole('button', {name: 'Analyse position', exact: true})).toBeDisabled(); expect(requests).toHaveLength(0);
  await dialog.getByRole('link', {name: 'Settings', exact: true}).click();
  const settings = page.getByRole('region', {name: 'Settings', exact: true});
  await settings.getByLabel('OpenRouter API key', {exact: true}).fill('synthetic-openrouter-key');
  await settings.getByLabel('OpenRouter model', {exact: true}).fill('test/vision');
  await settings.getByRole('button', {name: 'Save AI settings'}).click(); await expect(settings.getByRole('status')).toContainText('saved');
  await openPortfolio(page); await open.click(); expect(requests).toHaveLength(0);
  await dialog.getByRole('button', {name: 'Analyse position', exact: true}).click();
  await expect(dialog).toContainText('Synthetic existing-position analysis.');
  await expect(dialog).toContainText('Partial protection'); expect(requests).toHaveLength(1);
  const chart = dialog.getByRole('region', {name: 'SPY reviewed daily chart'});
  await expect(chart.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(chart).toContainText(`${candleCount} completed daily candles`);
  await expect(chart).toContainText('Average entry'); await expect(chart).toContainText('Broker snapshot'); await expect(chart).toContainText('held');
  await chart.locator('summary').filter({hasText: 'Levels and dates'}).click();
  await chart.getByRole('button', {name: /Cited swing high/}).click();
  await expect(chart.getByRole('status')).toContainText(evidenceDate);
  await expect(chart.getByLabel('Selected daily candle')).toContainText(evidenceDate);
  await expect(chart.getByLabel('Selected daily candle')).toContainText(`C $${evidenceClose.toFixed(2)}`);
  await chart.screenshot({path: info.outputPath('position-analysis-chart.png')});
  await chart.getByRole('button', {name: /Volume event/}).click();
  await expect(chart.getByRole('status')).toContainText(evidenceDate);
  await chart.getByRole('button', {name: 'Fit chart', exact: true}).click();
  expect(firstCandle < evidenceDate).toBe(true); expect(requests).toHaveLength(1);
  await openTerminal(page); await openPortfolio(page);
  await expect(chart.locator('.tv-lightweight-charts')).toBeVisible(); expect(requests).toHaveLength(1);
  await dialog.locator('summary').filter({hasText: 'Suggested alerts'}).click();
  const suggestions = dialog.getByRole('region', {name: 'SPY AI alert suggestions'});
  await expect(page.locator('#portfolio-alerts')).toContainText('0 active');
  await suggestions.getByRole('button', {name: 'Review alert'}).click();
  await suggestions.getByLabel('Alert price', {exact: true}).fill(short ? '106' : '94');
  if (!standalone && !short) await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'paca.vault.1.workspace') {
        Storage.prototype.setItem = write;
        throw new DOMException('Synthetic storage full', 'QuotaExceededError');
      }
      return write.call(this, key, value);
    };
  });
  await suggestions.getByRole('button', {name: 'Create alert', exact: true}).evaluate(button => {
    (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click();
  });
  if (!standalone && !short) {
    await expect(suggestions.getByRole('alert')).toContainText('could not be saved');
    await expect(suggestions.getByLabel('Alert price', {exact: true})).toBeDisabled();
    await suggestions.getByRole('button', {name: 'Retry save', exact: true}).click();
  }
  await expect(page.locator('#portfolio-alerts')).toContainText('1 active');
  await expect(page.locator('#portfolio-alerts')).toContainText(short ? '$106' : '$94');
  await suggestions.getByRole('button', {name: 'Review alert'}).click();
  await suggestions.getByLabel('Alert price', {exact: true}).fill(short ? '106' : '94');
  await expect(suggestions.getByRole('button', {name: 'Create alert', exact: true})).toBeDisabled();
  await suggestions.getByRole('button', {name: 'Cancel', exact: true}).click();
  await dialog.screenshot({path: info.outputPath('position-ai.png')});
  await dialog.getByRole('button', {name: 'Hide analysis', exact: true}).click();
  await page.reload(); await unlock(page); await broker.ready(page); await openPortfolio(page); await open.click();
  await expect(dialog).toContainText('Synthetic existing-position analysis.'); expect(requests).toHaveLength(1);
  await expect(chart.locator('.tv-lightweight-charts')).toBeVisible();
  await chart.locator('summary').filter({hasText: 'Levels and dates'}).click();
  await chart.getByRole('button', {name: /Cited swing high/}).click(); await expect(chart.getByRole('status')).toContainText(evidenceDate);
  if (standalone && !short) {
    await page.setViewportSize({width: 390, height: 844});
    await expect(chart.locator('.tv-lightweight-charts')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await chart.getByLabel('Analysis chart references').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await chart.getByRole('button', {name: /Cited swing high/}).click();
    await expect(chart.getByLabel('Selected daily candle')).toContainText(evidenceDate);
    await chart.screenshot({path: info.outputPath('position-analysis-chart-mobile.png')});
    await page.setViewportSize({width: 1440, height: 1100});
  }
  await dialog.getByRole('button', {name: 'Hide analysis', exact: true}).click();
  broker.positions[0].qty = short ? '-9' : '9';
  await page.getByRole('button', {name: 'Reconcile', exact: true}).click();
  await open.click(); await expect(dialog).toContainText('9 shares');
  await expect(dialog).toContainText('changed since this saved review');
  await dialog.getByRole('button', {name: 'Refresh analysis', exact: true}).click();
  await expect.poll(() => requests.length).toBe(2);
  await expect(dialog).toContainText('Synthetic existing-position analysis.'); expect(requests).toHaveLength(2);
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});
