import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { BrokerFixture, mockWeekdayCalendar, unlock } from './support/broker';
import { explorerBars, EXPLORER_NOW } from './support/explorer-bars';
import { calendarTimeToUtc, nextDate } from '../src/core/exchange-session';

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} entry evaluation retains snapshots and scores future prices without AI or broker writes`, async ({page}, info) => {
  const broker = new BrokerFixture(); broker.now = EXPLORER_NOW;
  broker.orders = [{id: 'entry-one', client_order_id: 'private-broker-id', symbol: 'SPY', side: 'buy', type: 'limit', qty: '3', filled_qty: '0', status: 'new',
    limit_price: '95', time_in_force: 'day', submitted_at: new Date(broker.now).toISOString(), updated_at: new Date(broker.now).toISOString()}];
  await broker.install(page, standalone); await mockWeekdayCalendar(page);
  const history = explorerBars('1Day', true).bars;
  for (let date = '2026-09-18'; date <= '2026-10-30'; date = nextDate(date, 1)) {
    if ([0, 6].includes(new Date(date).getUTCDay())) continue;
    history.push({t: new Date(calendarTimeToUtc(date, '00:00')).toISOString(), o: 100, h: 103, l: 99, c: 102, v: 1000});
  }
  await page.route('**/v2/stocks/bars?*', route => {
    const q = new URL(route.request().url()).searchParams;
    const bars = history.filter(b => Date.parse(b.t) >= Date.parse(q.get('start')!) && Date.parse(b.t) <= Date.parse(q.get('end')!));
    return route.fulfill({json: {bars: Object.fromEntries(q.get('symbols')!.split(',').map(s => [s, bars])), next_page_token: null}});
  });
  let calls = 0;
  await page.route('https://openrouter.ai/api/v1/chat/completions', route => {
    calls++;
    return route.fulfill({json: {choices: [{finish_reason: 'stop', message: {content: JSON.stringify({verdict: 'supports', summary: 'Synthetic entry review.',
      entry: 'Near support.', protection: 'No known stop.', timing: 'Daily horizon.', invalidation: 'Below support.', strengths: ['Trend'], concerns: []})}}], usage: {cost: .002}}});
  });
  await broker.connected(page); await page.getByRole('link', {name: 'performance', exact: true}).click();
  const evaluation = page.getByRole('region', {name: 'AI trade evaluation', exact: true});
  await expect(evaluation).toContainText('No new-entry reviews recorded yet.');
  await page.getByRole('link', {name: 'settings', exact: true}).click();
  await page.getByLabel('OpenRouter API key', {exact: true}).fill('synthetic-openrouter-key');
  await page.getByLabel('OpenRouter model', {exact: true}).fill('test/vision');
  await page.getByRole('button', {name: 'Save AI settings'}).click();
  await page.getByRole('link', {name: 'portfolio', exact: true}).click();
  await expect(page.locator('[data-order-review="entry-one"]')).toContainText('Synthetic entry review.');
  await page.getByRole('link', {name: 'performance', exact: true}).click();
  await expect(evaluation).toContainText('1 waiting or missing prices'); await expect(evaluation).toContainText('Inconclusive'); expect(calls).toBe(1);
  await page.screenshot({path: info.outputPath('ai-evaluation-waiting.png'), fullPage: true});
  broker.orders = []; broker.now = Date.parse('2026-10-31T12:00:00Z');
  await page.clock.setFixedTime(new Date(broker.now)); await page.reload(); await unlock(page); await broker.ready(page);
  await expect(evaluation).toContainText('1 waiting or missing prices');
  await evaluation.getByRole('button', {name: 'Refresh outcomes', exact: true}).click();
  await expect(evaluation).toContainText('1 scored'); await expect(evaluation).toContainText('0 filled · 1 unfilled');
  const baselines = evaluation.getByRole('region', {name: 'Entry signal baselines', exact: true});
  await expect(baselines.getByRole('row').filter({hasText: 'AI supports only'})).toContainText('1.80%');
  await expect(evaluation).toContainText('Inconclusive'); expect(calls).toBe(1);
  await page.screenshot({path: info.outputPath('ai-evaluation-scored.png'), fullPage: true});
  await page.setViewportSize({width: 390, height: 844});
  await page.screenshot({path: info.outputPath('ai-evaluation-mobile.png'), fullPage: true});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const downloading = page.waitForEvent('download'); await evaluation.getByRole('button', {name: 'Export evaluation'}).click();
  const download = await downloading, exported = JSON.parse(await readFile((await download.path())!, 'utf8'));
  expect(exported.rules.primary).toBe(5); expect(exported.records).toHaveLength(1);
  expect(exported.records[0].bars).toHaveLength(117); expect(Object.keys(exported.records[0].outcomes)).toEqual(['1', '5', '20']);
  expect(JSON.stringify(exported)).not.toContain('private-broker-id'); expect(JSON.stringify(exported)).not.toContain('synthetic-openrouter-key');
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(evaluation).toContainText('1 scored'); expect(calls).toBe(1);
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});
