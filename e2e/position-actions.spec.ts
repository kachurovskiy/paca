import { expect, test, type Page } from '@playwright/test';
import { BrokerFixture } from './support/broker';
import { EXPLORER_NOW, explorerBars } from './support/explorer-bars';
import { openPortfolio } from './support/portfolio';

async function setup(page: Page, short = false, standalone = false, live = false, qty = 10) {
  const broker = new BrokerFixture(); broker.now = EXPLORER_NOW;
  broker.positions = [{symbol: 'SPY', qty: String(short ? -qty : qty), side: short ? 'short' : 'long', avg_entry_price: '100', current_price: '101.2', market_value: '1012', unrealized_pl: '12', unrealized_plpc: '.012'}];
  await broker.install(page, standalone);
  const daily = explorerBars('1Day');
  const bars = daily.bars.map(b => ({...b, o: 101, h: 102.2, l: 100.2, c: 101.2}));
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
    const schema = route.request().postDataJSON().response_format.json_schema.name; requests.push(schema);
    const opinion = schema === 'existing_position_opinion'
      ? {assessment: 'caution', summary: 'Synthetic actionable analysis.', trend: 'Range.', protection: 'Review protection.', invalidation: 'Beyond the range.', strengths: [], concerns: [], alerts: [], chartReferences: [],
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
  const analysis = page.getByRole('dialog', {name: 'SPY AI position analysis'});
  await analysis.getByRole('button', {name: 'Analyse position', exact: true}).click();
  await expect(analysis).toContainText('Synthetic actionable analysis.');
  const chart = analysis.getByRole('region', {name: 'SPY reviewed daily chart'});
  await expect(chart.locator('.tv-lightweight-charts')).toBeVisible();
  await expect(chart).toContainText('Suggested stop'); await expect(chart).toContainText('Suggested take profit');
  expect(broker.writes).toEqual([]);
  return {broker, analysis, requests};
}

for (const standalone of [false, true]) for (const short of [false, true]) test(`${standalone ? 'standalone' : 'development'} reviews and edits an AI stop for a ${short ? 'short' : 'long'} holding before submitting`, async ({page}, info) => {
  const {broker, analysis} = await setup(page, short, standalone);
  await analysis.getByRole('button', {name: 'Review stop', exact: true}).click();
  const ticket = page.getByRole('dialog', {name: 'Add stop for SPY'});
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
  const ticket = page.getByRole('dialog', {name: `${short ? 'Cover' : 'Close'} SPY position`});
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
  const {broker, analysis} = await setup(page, false, false, true);
  await analysis.getByRole('button', {name: 'Review stop', exact: true}).click();
  const stop = page.getByRole('dialog', {name: 'Add stop for SPY'});
  await expect(stop.getByRole('button', {name: 'Submit stop', exact: true})).toBeDisabled();
  await expect(stop).toContainText('Enable live trading');
  await stop.getByRole('button', {name: 'Cancel', exact: true}).click();
  await analysis.getByRole('button', {name: 'Close', exact: true}).click();
  await page.getByLabel('Enable live trading').check();
  await page.getByRole('button', {name: 'Analyse SPY position with AI'}).click();
  await analysis.getByRole('button', {name: 'Analyse position', exact: true}).click();
  await analysis.getByRole('button', {name: 'Review reduction', exact: true}).click();
  const exit = page.getByRole('dialog', {name: 'Close SPY position'});
  broker.positions[0].qty = '1';
  // Exercise the executor's fresh broker read even before the UI observes the reduced holding.
  await exit.getByRole('button', {name: 'Submit reduction', exact: true}).click();
  await expect(exit.getByRole('alert')).toContainText('Insufficient confirmed inventory');
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});

test('AI stop proposals route conflicts to existing orders and cannot stack protection', async ({page}) => {
  const {broker, analysis} = await setup(page);
  await analysis.getByRole('button', {name: 'Close', exact: true}).click();
  broker.orders = [{id: 'existing-stop', client_order_id: 'stop', symbol: 'SPY', side: 'sell', type: 'stop', qty: '10', filled_qty: '0', status: 'new', stop_price: '95', time_in_force: 'gtc', submitted_at: '', updated_at: ''}];
  await page.getByRole('button', {name: 'Reconcile', exact: true}).click();
  await expect(page.getByRole('button', {name: 'View stop', exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Analyse SPY position with AI'}).click();
  await analysis.getByRole('button', {name: 'Analyse position', exact: true}).click();
  await analysis.getByRole('button', {name: 'Review stop', exact: true}).click();
  const stop = page.getByRole('dialog', {name: 'Add stop for SPY'});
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
  const ticket = page.getByRole('dialog', {name: 'Add stop for SPY'});
  await expect(ticket).toContainText('0.5 shares');
  await expect(ticket.getByLabel('Stop duration')).toHaveValue('day');
  expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
});
