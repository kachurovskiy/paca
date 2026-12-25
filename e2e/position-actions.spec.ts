import { expect, test, type Page } from '@playwright/test';
import { BrokerFixture } from './support/broker';
import { EXPLORER_NOW, explorerBars } from './support/explorer-bars';
import { openPortfolio } from './support/portfolio';

async function setup(page: Page, short = false, standalone = false, live = false, qty = 10, dense = false) {
  const broker = new BrokerFixture(); broker.now = EXPLORER_NOW;
  broker.positions = [{symbol: 'SPY', qty: String(short ? -qty : qty), side: short ? 'short' : 'long', avg_entry_price: '100', current_price: '101.2', market_value: '1012', unrealized_pl: '12', unrealized_plpc: '.012'}];
  await broker.install(page, standalone);
  const daily = explorerBars('1Day');
  const bars = daily.bars.map((b, i) => ({...b, o: 101, h: dense && i % 9 === 0 ? 112 : 102.2, l: dense && i % 7 === 0 ? 94 : 100.2, c: 101.2}));
  await page.route('**/v2/calendar?*', route => {
    const q = new URL(route.request().url()).searchParams;
    return route.fulfill({json: daily.sessions.filter(s => s.date >= (q.get('start') ?? '') && s.date <= (q.get('end') ?? '9999'))
      .map(s => ({date: s.date, open: '09:30', close: '16:00'}))});
  });
  await page.route('**/v2/stocks/bars?*', route => route.fulfill({json: {bars: {SPY: bars}, next_page_token: null}}));
  // Stop tickets subscribe to the same daily candle service; a later ATR must not overwrite the AI level.
  await page.route('**/v2/stocks/SPY/bars?*', route => new URL(route.request().url()).searchParams.get('timeframe') === '1Day'
    ? route.fulfill({json: {bars, next_page_token: null}}) : route.fallback());
  const requests: string[] = [];
  await page.route('https://openrouter.ai/api/v1/chat/completions', route => {
    const body = route.request().postDataJSON(), schema = body.response_format.json_schema.name; requests.push(schema);
    const candles = JSON.parse(body.messages[1].content[0].text).candles;
    const opinion = schema === 'existing_position_opinion'
      ? {assessment: 'caution', summary: 'Synthetic actionable analysis.' + (dense ? ' SPY remains near the bottom of its recent daily range after several rejected rebounds, with support below the reference close and overhead resistance near the proposed target; review protection and reassess the setup if the next rebound fails.' : ''),
        trend: 'Range.', protection: 'Review protection.', invalidation: 'Beyond the range.', strengths: [], concerns: [], alerts: [],
        chartReferences: dense ? Array.from({length: 8}, (_, i) => ({label: `Prior range rejection ${i + 1}`, price: candles[i * 10][2], date: candles[i * 10][0]})) : [],
        plan: {stop: short ? 105 : 95, target: short ? 90 : 110, horizonSessions: 20, reviewAfterSessions: 5},
        actions: [{type: 'set_stop', price: short ? 105 : 95, fraction: null, reason: 'Beyond the range edge.'},
          {type: 'take_profit', price: short ? 90 : 110, fraction: .5, reason: 'At the next range boundary.'},
          {type: 'reduce', price: null, fraction: .25, reason: 'Reduce exposure while the thesis is uncertain.'}]}
      : {verdict: 'caution', summary: 'Synthetic pending order review.', entry: 'Exit.', protection: 'Review stops.', timing: 'Daily data only.', invalidation: 'Range.', strengths: [], concerns: []};
    return route.fulfill({json: {choices: [{finish_reason: 'stop', message: {content: JSON.stringify(opinion)}}], usage: {cost: .002}}});
  });
  if (live) {await broker.connect(page, 'live'); await broker.ready(page, 'live');} else await broker.connected(page);
  await page.getByRole('navigation').getByRole('link', {name: 'settings', exact: true}).click();
  const settings = page.getByRole('region', {name: 'Settings', exact: true});
  await settings.getByLabel('OpenRouter API key', {exact: true}).fill('synthetic-openrouter-key');
  await settings.getByLabel('OpenRouter model', {exact: true}).fill('test/vision');
  await settings.getByRole('button', {name: 'Save AI settings'}).click(); await expect(settings.getByRole('status')).toContainText('saved');
  await openPortfolio(page); await page.getByRole('button', {name: 'Analyse SPY position with AI'}).click();
  const analysis = page.getByRole('region', {name: 'SPY AI position analysis'});
  await analysis.getByRole('button', {name: 'Analyse position', exact: true}).click();
  await expect(analysis).toContainText('Synthetic actionable analysis.');
  const chart = analysis.getByRole('region', {name: 'SPY reviewed daily chart'});
  await expect(chart.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(chart).toContainText('Suggested stop'); await expect(chart).toContainText('Suggested take profit');
  const metrics = analysis.getByRole('region', {name: 'Position levels and risk'});
  await expect(metrics).toContainText('20 sessions'); await expect(metrics).toContainText('5 sessions');
  await expect(metrics).toContainText(short ? '2.95 : 1' : '1.42 : 1');
  if (qty === 10) await expect(metrics).toContainText(short ? '$38.00 exposure' : '$62.00 exposure');
  expect(broker.writes).toEqual([]);
  return {broker, analysis, requests};
}

for (const standalone of [false, true]) for (const short of [false, true]) test(`${standalone ? 'standalone' : 'development'} reviews and edits an AI stop for a ${short ? 'short' : 'long'} holding before submitting`, async ({page}, info) => {
  const {broker, analysis} = await setup(page, short, standalone);
  await analysis.getByRole('button', {name: 'Review stop', exact: true}).click();
  const ticket = page.getByRole('form', {name: 'Add stop for SPY'});
  await expect(ticket).toContainText('AI suggestion');
  await expect(ticket).toContainText('14-day average true range');
  await expect(ticket.getByLabel('Stop price')).toHaveValue(short ? '105' : '95');
  expect(broker.writes).toEqual([]);
  await ticket.getByRole('button', {name: 'Cancel', exact: true}).click();
  await expect(analysis).toContainText('Synthetic actionable analysis.');
  await analysis.getByRole('button', {name: 'Review stop', exact: true}).click();
  await ticket.getByLabel('Stop price').fill(short ? '104' : '96');
  await ticket.screenshot({path: info.outputPath('ai-stop-ticket.png')});
  await ticket.getByRole('button', {name: 'Submit stop', exact: true}).evaluate(button => {(button as HTMLButtonElement).click(); (button as HTMLButtonElement).click();});
  await expect(ticket).toHaveCount(0);
  expect(broker.writes).toHaveLength(1);
  expect(broker.writes[0].body).toMatchObject({symbol: 'SPY', side: short ? 'buy' : 'sell', type: 'stop', qty: '10', stop_price: short ? '104' : '96', time_in_force: 'gtc'});
  expect(broker.errors).toEqual([]);
});

for (const short of [false, true]) test(`AI ${short ? 'short' : 'long'} exit proposals use editable closing quantities and limit prices`, async ({page}, info) => {
  const {broker, analysis} = await setup(page, short, true);
  await analysis.screenshot({path: info.outputPath('position-actions.png')});
  await analysis.getByRole('button', {name: 'Review reduction', exact: true}).click();
  const ticket = page.getByRole('form', {name: `${short ? 'Cover' : 'Close'} SPY position`});
  await expect(ticket.getByLabel('Shares', {exact: true})).toHaveValue('2');
  await expect(ticket.getByLabel('Order type')).toHaveValue('market');
  await ticket.getByLabel('Shares', {exact: true}).fill('11');
  await expect(ticket.getByRole('button', {name: 'Submit reduction', exact: true})).toBeDisabled();
  await ticket.getByRole('button', {name: 'Cancel', exact: true}).click();
  await analysis.getByRole('button', {name: 'Review take profit', exact: true}).click();
  await expect(ticket.getByLabel('Shares', {exact: true})).toHaveValue('5');
  await expect(ticket.getByLabel('Order type')).toHaveValue('limit');
  await expect(ticket.getByLabel('Limit price')).toHaveValue(short ? '90' : '110');
  await ticket.getByLabel('Shares', {exact: true}).fill('3');
  await ticket.getByLabel('Limit price').fill(short ? '91' : '109');
  expect(broker.writes).toEqual([]);
  await ticket.getByRole('button', {name: 'Submit reduction', exact: true}).click();
  await expect(ticket).toHaveCount(0);
  expect(broker.writes).toHaveLength(1);
  expect(broker.writes[0].body).toMatchObject({side: short ? 'buy' : 'sell', qty: '3', type: 'limit', limit_price: short ? '91' : '109', time_in_force: 'day', extended_hours: false});
  expect(broker.errors).toEqual([]);
});

test('AI tickets respect live arming and reject stale holdings without submitting', async ({page}) => {
  const {broker, analysis, requests} = await setup(page, false, false, true);
  await analysis.getByRole('button', {name: 'Review stop', exact: true}).click();
  const stop = page.getByRole('form', {name: 'Add stop for SPY'});
  await expect(stop.getByRole('button', {name: 'Submit stop', exact: true})).toBeDisabled();
  await expect(stop).toContainText('Enable live trading');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await stop.getByLabel('Enable live trading').check();
  await expect(page.getByLabel('Enable live trading').first()).toBeChecked();
  await expect(stop.getByRole('button', {name: 'Submit stop', exact: true})).toBeEnabled();
  await expect(analysis).toContainText('Synthetic actionable analysis.');
  expect(requests.filter(s => s === 'existing_position_opinion')).toHaveLength(1);
  expect(broker.writes).toEqual([]);
  await stop.getByRole('button', {name: 'Cancel', exact: true}).click();
  await analysis.getByRole('button', {name: 'Review reduction', exact: true}).click();
  const exit = page.getByRole('form', {name: 'Close SPY position'});
  broker.positions[0].qty = '1';
  // Exercise the executor's fresh broker read even before the UI observes the reduced holding.
  await exit.getByRole('button', {name: 'Submit reduction', exact: true}).click();
  await expect(exit.getByRole('alert')).toContainText('Insufficient confirmed inventory');
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});

test('AI stop proposals route conflicts to existing orders and cannot stack protection', async ({page}) => {
  const {broker, analysis} = await setup(page);
  await analysis.getByRole('button', {name: 'Hide analysis', exact: true}).click();
  broker.orders = [{id: 'existing-stop', client_order_id: 'stop', symbol: 'SPY', side: 'sell', type: 'stop', qty: '10', filled_qty: '0', status: 'new', stop_price: '95', time_in_force: 'gtc', submitted_at: '', updated_at: ''}];
  await page.getByRole('button', {name: 'Reconcile', exact: true}).click();
  await expect(page.getByRole('button', {name: 'View stop', exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Analyse SPY position with AI'}).click();
  await expect(analysis.getByRole('button', {name: 'Review stop', exact: true})).toBeDisabled();
  await analysis.getByRole('button', {name: 'Refresh analysis', exact: true}).click();
  await analysis.getByRole('button', {name: 'Review stop', exact: true}).click();
  const stop = page.getByRole('form', {name: 'Add stop for SPY'});
  await expect(stop.getByRole('button', {name: 'Submit stop', exact: true})).toBeDisabled();
  await stop.getByRole('button', {name: 'Review working orders', exact: true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Portfolio symbol')).toHaveValue('SPY');
  await expect(page.locator('#portfolio-orders').getByRole('heading')).toBeFocused();
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});

test('small fractional holdings do not round AI partial exits up to the whole position', async ({page}) => {
  const {broker, analysis} = await setup(page, false, false, false, .5);
  await expect(analysis.getByRole('button', {name: 'Review reduction', exact: true})).toBeDisabled();
  await expect(analysis.getByRole('button', {name: 'Review take profit', exact: true})).toBeDisabled();
  await analysis.getByRole('button', {name: 'Review stop', exact: true}).click();
  const ticket = page.getByRole('form', {name: 'Add stop for SPY'});
  await expect(ticket).toContainText('0.5 shares');
  await expect(ticket.getByLabel('Stop duration')).toHaveValue('day');
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});

test('a failed refresh retains the saved analysis while changed holdings keep its actions disabled', async ({page}) => {
  const {broker, analysis, requests} = await setup(page);
  broker.positions[0].qty = '9';
  await page.getByRole('button', {name: 'Reconcile', exact: true}).click();
  await expect(analysis).toContainText('changed since this saved review');
  await expect(analysis.getByRole('button', {name: 'Review stop', exact: true})).toBeDisabled();
  await page.route('https://openrouter.ai/api/v1/chat/completions', route => route.fulfill({status: 503, json: {error: {message: 'Synthetic outage'}}}));
  await analysis.getByRole('button', {name: 'Refresh analysis', exact: true}).click();
  await expect(analysis.getByRole('alert')).toContainText('503');
  await expect(analysis).toContainText('Synthetic actionable analysis.');
  await expect(analysis.getByRole('button', {name: 'Review stop', exact: true})).toBeDisabled();
  await analysis.getByRole('button', {name: 'Hide analysis', exact: true}).click();
  await page.getByRole('button', {name: 'Analyse SPY position with AI'}).click();
  await expect(analysis).toContainText('Synthetic actionable analysis.');
  await expect(analysis.getByRole('region', {name: 'SPY reviewed daily chart'}).locator('.tv-lightweight-charts')).toBeVisible();
  expect(requests.filter(s => s === 'existing_position_opinion')).toHaveLength(1);
  expect(broker.writes).toEqual([]);
});

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} position analysis fits desktop screens with long evidence and stays usable on mobile`, async ({page}, info) => {
  const {broker, analysis, requests} = await setup(page, false, standalone, false, 10, true);
  broker.positions[0].qty = '9';
  await page.getByRole('button', {name: 'Reconcile', exact: true}).click();
  await expect(analysis).toContainText('changed since this saved review');
  const chart = analysis.getByRole('region', {name: 'SPY reviewed daily chart'});
  await expect(chart.getByLabel('Analysis chart references')).toBeHidden();
  for (const [width, height] of [[3840, 2160], [2560, 1440], [1920, 1080], [1440, 900]]) {
    await page.setViewportSize({width, height});
    await analysis.evaluate(el => el.scrollIntoView({block: 'start'}));
    await expect.poll(() => analysis.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= window.innerHeight && el.scrollWidth <= el.clientWidth;
    })).toBe(true);
    await expect(analysis.getByRole('button', {name: 'Review take profit', exact: true})).toBeInViewport();
    await expect(chart.locator('.tv-lightweight-charts')).toBeInViewport();
    await page.screenshot({path: info.outputPath(`position-overview-${width}.png`)});
  }
  await page.setViewportSize({width: 390, height: 844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await chart.locator('summary').filter({hasText: 'Levels and dates'}).click();
  await chart.getByRole('button', {name: /Prior range rejection 8/}).click();
  await expect(chart.getByRole('status')).toContainText('Prior range rejection 8');
  await expect(chart.getByLabel('Analysis chart references')).toBeVisible();
  expect(await analysis.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(requests.filter(s => s === 'existing_position_opinion')).toHaveLength(1);
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});
