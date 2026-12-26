import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { BrokerFixture, unlock } from './support/broker';
import { explorerBars, EXPLORER_NOW } from './support/explorer-bars';

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} AI activity shows costs across features without double-counting cache or reloads`, async ({page}, info) => {
  const broker = new BrokerFixture(); broker.now = EXPLORER_NOW;
  broker.positions = [{symbol: 'SPY', qty: '10', side: 'long', avg_entry_price: '100', current_price: '101.2', market_value: '1012', unrealized_pl: '12', unrealized_plpc: '.012'}];
  await broker.install(page, standalone); const daily = explorerBars('1Day', true);
  await page.route('**/v2/calendar?*', route => {
    const q = new URL(route.request().url()).searchParams;
    return route.fulfill({json: daily.sessions.filter(s => s.date >= (q.get('start') ?? '') && s.date <= (q.get('end') ?? '9999')).map(s => ({date: s.date, open: '09:30', close: '16:00'}))});
  });
  await page.route('**/v2/stocks/bars?*', route => route.fulfill({json: {bars: {SPY: daily.bars}, next_page_token: null}}));
  let calls = 0, trades = 0;
  await page.route('https://openrouter.ai/api/v1/chat/completions', route => {
    calls++; const name = route.request().postDataJSON().response_format.json_schema.name;
    let value: unknown, cost: number | undefined;
    if (name === 'pending_trade_opinion') {
      trades++; cost = trades === 1 ? .002 : trades === 2 ? .004 : undefined;
      value = {verdict: 'supports', summary: 'Synthetic trade review.', entry: 'Near support.', protection: 'No known stop.', timing: 'Daily horizon.', invalidation: 'Below support.', strengths: [], concerns: []};
    } else if (name === 'daily_trade_setup') {
      cost = .001; value = {direction: 'none', pattern: 'Range', summary: 'Synthetic alert analysis.', trigger: 'No trigger.', invalidation: 'No setup.', entry: null, stop: null, target: null, alerts: []};
    } else {
      expect(name).toBe('existing_position_opinion'); cost = .003;
      value = {assessment: 'caution', summary: 'Synthetic position analysis.', trend: 'Range.', protection: 'No known stop.', invalidation: 'Below support.', strengths: [], concerns: [], alerts: [],
        actions: [{type: 'hold', price: null, fraction: null, reason: 'Observe the range.'}], chartReferences: [{label: 'Range low', price: 99.8, date: '2026-09-17'}],
        plan: {stop: 95, target: 110, horizonSessions: 20, reviewAfterSessions: 5}};
    }
    return route.fulfill({json: {id: `gen-synthetic-${calls}`, choices: [{finish_reason: 'stop', message: {content: name === 'pending_trade_opinion' && trades === 2 ? 'invalid JSON' : JSON.stringify(value)}}],
      usage: {cost, prompt_tokens: 1200, completion_tokens: 60}}});
  });
  await broker.connected(page); await page.getByRole('link', {name: 'settings', exact: true}).click();
  const activity = page.getByRole('region', {name: 'AI activity', exact: true}); await expect(activity).toContainText('No AI activity recorded yet.');
  await page.getByLabel('OpenRouter API key', {exact: true}).fill('synthetic-openrouter-key');
  await page.getByLabel('OpenRouter model', {exact: true}).fill('test/vision'); await page.getByRole('button', {name: 'Save AI settings'}).click();
  await page.getByRole('link', {name: 'terminal', exact: true}).click(); const ticket = page.getByRole('region', {name: 'Quick trade', exact: true});
  await ticket.getByRole('button', {name: 'Limit', exact: true}).click(); await ticket.getByLabel('Limit price', {exact: true}).fill('100');
  await ticket.getByLabel('Order quantity').fill('3'); await ticket.getByRole('button', {name: 'Review long ticket'}).click();
  await expect(ticket).toContainText('Synthetic trade review.'); await ticket.getByRole('button', {name: 'Review long ticket'}).click();
  await expect(ticket).toContainText('Synthetic trade review.'); expect(calls).toBe(1);
  await ticket.getByLabel('Order quantity').fill('4'); await ticket.getByRole('button', {name: 'Review long ticket'}).click();
  await expect(ticket.getByRole('alert')).toContainText('invalid JSON');
  await ticket.getByLabel('Order quantity').fill('5'); await ticket.getByRole('button', {name: 'Review long ticket'}).click(); await expect(ticket).toContainText('Synthetic trade review.');
  await page.getByRole('button', {name: 'AI alerts', exact: true}).click(); const alerts = page.getByRole('dialog', {name: 'SPY AI alerts'});
  await alerts.getByRole('button', {name: 'Suggest alert levels'}).click(); await expect(alerts).toContainText('Synthetic alert analysis.'); await alerts.getByRole('button', {name: 'Close', exact: true}).click();
  await page.getByRole('link', {name: 'portfolio', exact: true}).click(); await page.getByRole('button', {name: 'Analyse SPY position with AI'}).click();
  const position = page.getByRole('region', {name: 'SPY AI position analysis'}); await position.getByRole('button', {name: 'Analyse position', exact: true}).click();
  await expect(position).toContainText('Synthetic position analysis.'); expect(calls).toBe(5);
  await page.getByRole('link', {name: 'settings', exact: true}).click();
  const totals = activity.getByLabel('AI cost totals'); await expect(totals).toContainText('$0.0100'); await expect(totals).toContainText('1 of 5 requests');
  const log = activity.getByRole('region', {name: 'AI request log', exact: true}); await expect(log.getByRole('row')).toHaveCount(6);
  await expect(log).toContainText('1,200 / 60'); await expect(log).toContainText('Failed'); await expect(log).toContainText('Unknown');
  await page.screenshot({path: info.outputPath('ai-activity.png'), fullPage: true});
  await activity.getByLabel('AI action', {exact: true}).selectOption('trade'); await expect(totals).toContainText('$0.0060');
  await activity.getByLabel('AI request status', {exact: true}).selectOption('failed'); await expect(log.getByRole('row')).toHaveCount(2); await expect(totals).toContainText('$0.0040');
  await activity.getByLabel('AI action', {exact: true}).selectOption(''); await activity.getByLabel('AI request status', {exact: true}).selectOption('');
  const downloading = page.waitForEvent('download'); await activity.getByRole('button', {name: 'Export AI log'}).click();
  const exported = JSON.parse(await readFile((await (await downloading).path())!, 'utf8'));
  expect(exported.entries).toHaveLength(5); expect(exported.entries.reduce((sum: number, e: {cost: number | null}) => sum + (e.cost ?? 0), 0)).toBeCloseTo(.01);
  expect(JSON.stringify(exported)).not.toContain('synthetic-openrouter-key'); expect(JSON.stringify(exported)).not.toContain(broker.accountId);
  await page.reload(); await unlock(page); await broker.ready(page); await expect(totals).toContainText('1 of 5 requests'); await expect(totals).toContainText('$0.0100');
  await expect(log.getByRole('row')).toHaveCount(6); expect(calls).toBe(5);
  await page.setViewportSize({width: 390, height: 844}); await page.screenshot({path: info.outputPath('ai-activity-mobile.png'), fullPage: true});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});
