import { expect, test, type Page } from '@playwright/test';
import { BrokerFixture, MINUTE, unlock } from './support/broker';

async function setupTrade(page: Page, standalone = false, count = 30, configure?: (broker: BrokerFixture) => void) {
  const broker = new BrokerFixture();
  broker.equity = 10_000;
  broker.bid = 99.98;
  broker.ask = 100.02;
  broker.tradePrice = 100;
  configure?.(broker);
  const latest = broker.quoteTimestamp ? Date.parse(broker.quoteTimestamp) : broker.now;
  await broker.install(page, standalone);
  await page.route('**/v2/stocks/*/bars?*', route => {
    const url = new URL(route.request().url());
    const minutes = url.searchParams.get('timeframe') === '1Min' ? 1 : 5;
    const falling = minutes === 1 || url.pathname.includes('/QQQ/');
    const width = minutes === 1 ? 2 : 1;
    const bars = Array.from({ length: count }, (_, i) => {
      const close = 100 + (i - count + 1) * (falling ? -0.25 : 0.25);
      const time = (Math.floor(latest / MINUTE / minutes) + i - count + 1) * minutes * MINUTE;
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
  await expect(setup).toHaveCount(0);
  await expect(page.getByRole('img', { name: /Proposed trade/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await expect(setup).toContainText('Choose Long or Short');
  await expect(fill).toHaveCount(0);
  await expect(page.getByRole('img', { name: /Proposed trade/ })).toHaveCount(0);
  await setup.getByRole('button', { name: 'Long', exact: true }).click();
  await expect(fill).toBeEnabled();
  return { broker, setup, fill, risk, qty, limit, stop };
}

test('the ticket compares actual trades by direction, time and symbol without changing the order', async ({page},info) => {
  const {broker,setup,fill,qty} = await setupTrade(page,true);
  const history = page.getByRole('region',{name:'Your trade history'});
  const requests = () => broker.requests.filter(url=>url.pathname.endsWith('/activities/FILL'));
  const comparison = history.getByRole('table',{name:'Closed trade comparison'});
  const traits = history.getByRole('table',{name:'Matching entry traits'});
  const sample = (i:number, day:number, hour:number) => [0,1].map(exit=>({
    activity_type:'FILL', type:'fill', id:i+'-'+exit, order_id:i+'-'+exit, symbol:'SPY',
    side:i%2===exit?'buy':'sell', qty:'1', price:exit?'102':'100',
    transaction_time:new Date(Date.UTC(2026,8,day,hour,2*i%40+exit)).toISOString(),
  }));
  broker.activities = Array.from({length:30},(_,i)=>sample(i,i<20?14:i<25?15:16,15)).flat();
  await expect(setup.getByRole('region',{name:'Your trade history'})).toBeVisible();
  expect(requests()).toHaveLength(0);
  await history.getByRole('button',{name:'Load history'}).click();
  await expect(comparison.locator('tbody tr')).toHaveText([
    'SPY · Long100% 15/15+$2.00','10:30–14:00 ET50% 15/30$0.00','All longs100% 15/15+$2.00','All trades50% 15/30$0.00',
  ]);
  await expect(qty).toHaveValue('1');
  await page.screenshot({path:info.outputPath('setup-history.png')});
  await history.locator('summary').click();
  await expect(traits.locator('tbody tr')).toHaveCount(8);
  await expect(traits.locator('tbody tr').first()).toContainText('DirectionLong100% 15/15+');
  await expect(history).toContainText('10 later trades');
  await setup.getByRole('button',{name:'Short',exact:true}).click();
  await expect(comparison.locator('tbody tr').first()).toHaveText('SPY · Short0% 0/15-$2.00');
  await expect(traits.locator('tbody tr').first()).toContainText('DirectionShort0% 0/15+');
  await fill.click();
  await setup.getByRole('button',{name:'Close setup'}).click();
  await history.getByRole('button',{name:/History · SPY · Short.*0\/15 wins/}).click();
  await expect(comparison.locator('tbody tr').first()).toContainText('SPY · Short');
  await expect(qty).toHaveValue('33');
  await page.getByRole('button',{name:'Reset ticket'}).click();
  await expect(comparison.locator('tbody tr').first()).toHaveText('SPY50% 15/30$0.00');
  await page.reload();
  await unlock(page);
  await broker.ready(page);
  await expect(history.getByRole('button',{name:/History · SPY.*15\/30 wins/})).toBeVisible();
  await page.screenshot({path:info.outputPath('manual-history.png')});
  await history.getByRole('button',{name:/History · SPY/}).click();
  await expect(comparison.locator('tbody tr').first()).toHaveText('SPY50% 15/30$0.00');
  expect(requests()).toHaveLength(1);
  await broker.advance(page,210*MINUTE);
  await expect(comparison).toContainText('14:00–16:00 ETNo closes');
  broker.activities.push(...sample(30,17,14));
  await history.getByRole('button',{name:'Refresh'}).click();
  await expect(comparison).toContainText('16/31');
  expect(requests().map(url=>url.searchParams.get('page_token'))).toEqual([null,'29-1']);
  const ticker = page.getByLabel('Chart ticker');
  await ticker.fill('QQQ');
  await ticker.press('Enter');
  await expect(comparison.locator('tbody tr').first()).toHaveText('QQQNo closes');
  await history.locator('summary').click();
  await expect(traits).toContainText('Previous exitWin');
  await expect(traits).toContainText('Entry orderSecond or third');
  await page.setViewportSize({width:390,height:844});
  await history.screenshot({path:info.outputPath('ticket-history-mobile.png')});
  expect(await history.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(requests()).toHaveLength(2);
  expect(broker.writes).toEqual([]);
  expect(broker.errors).toEqual([]);
});

test('a failed comparison leaves primary analysis available and clears when removed', async ({page}) => {
  const {broker, fill} = await setupTrade(page);
  const primary = page.locator('[data-chart-id="chart-1"]');
  const plot = primary.getByRole('img', {name: /Proposed trade for SPY/});
  await expect(plot).toHaveCount(1);
  await page.route('**/v2/stocks/IWM/bars?*', route =>
    route.fulfill({status:422, json:{message:'Comparison unavailable'}}));
  await page.getByLabel('Compare symbol').fill('IWM');
  await page.getByRole('button', {name:'Compare', exact:true}).click();
  const warning = primary.locator('.chart-error');
  await expect(warning).toContainText('Compare');
  await expect(plot).toHaveCount(1);
  await expect(fill).toBeEnabled();
  await page.getByRole('button', {name:'Remove comparison'}).click();
  await expect(warning).toHaveCount(0);
  await expect(plot).toHaveCount(1);
  expect(broker.errors).toEqual([]);
});

test('an export failure preserves analysis but a failed primary history request blocks it', async ({page}) => {
  const {broker, setup} = await setupTrade(page);
  const primary = page.locator('[data-chart-id="chart-1"]');
  const plot = primary.getByRole('img', {name: /Proposed trade for SPY/});
  await expect(plot).toHaveCount(1);
  await page.evaluate(() => {
    HTMLCanvasElement.prototype.toDataURL = () => { throw new Error('Export unavailable'); };
  });
  await primary.getByRole('button', {name: 'Save SPY chart'}).click();
  await expect(page.locator('.workspace-notice')).toContainText('Export unavailable');
  await expect(plot).toHaveCount(1);

  await page.route('**/v2/stocks/SPY/bars?*', route =>
    route.fulfill({status:422, json:{message:'Chart unavailable'}}));
  await page.getByLabel('Chart timeframe').selectOption('1Min');
  await expect(primary.locator('.chart-error')).toBeVisible();
  await expect(plot).toHaveCount(0);
  await expect(setup).toContainText('Waiting for chart data');
  expect(broker.writes).toEqual([]);
  expect(broker.errors).toEqual([]);
});

test('the active pane and timeframe drive an editable setup without sending orders', async ({ page }, info) => {
  const { broker, setup, fill, risk, qty, limit, stop } = await setupTrade(page, true);
  await expect(risk).toHaveValue('1');
  await expect(setup).toContainText('At least 52 bars needed');
  const chart1 = page.locator('[data-chart-id="chart-1"]');
  const chart2 = page.locator('[data-chart-id="chart-2"]');
  const plot = chart1.getByRole('img', { name: /Proposed trade/ });
  await expect(plot).toHaveAccessibleName('Proposed trade for SPY. Long setup · 33 @ $100.02. Stop $97.02 · $99.00 risk.');
  await expect(setup).toContainText('Setup · 5m');
  await expect(setup).toContainText('Long · 33 shares');
  await expect(setup).toContainText('$99.00 / $100.00');
  const requests = () => broker.requests.filter(url => url.pathname.endsWith('/bars')).length;
  const before = requests();
  await risk.fill('0');
  await expect(setup).toContainText('Enter 0.01');
  await expect(fill).toHaveCount(0);
  await expect(plot).toHaveCount(0);
  await risk.fill('0.5');
  await expect(setup).toContainText('Long · 16 shares');
  await expect(plot).toHaveAccessibleName(/Long setup · 16 @ \$100.02. Stop \$97.02 · \$48.00 risk/);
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
  await expect(plot).toHaveAccessibleName(/16 @ \$100.25. Stop \$97.25/);
  await expect(limit).toHaveValue('100.02');
  await expect(stop).toHaveValue('97.02');

  await page.locator('[data-chart-id="chart-2"] .chart-symbol').click();
  await expect(setup).toContainText('Long · 16 shares');
  await expect(setup).toContainText('EMA 9 < EMA 21');
  await setup.getByRole('button', { name: 'Short', exact: true }).click();
  await expect(plot).toHaveCount(0);
  await expect(chart2.getByRole('img', { name: /Proposed trade for QQQ. Short setup · 16/ })).toHaveCount(1);
  await expect(qty).toHaveValue('1');
  await expect(stop).toHaveCount(0);
  await page.locator('[data-chart-id="chart-1"] .chart-symbol').click();
  await expect(setup).toContainText('Short · 16 shares');
  await page.getByRole('button', { name: '1m', exact: true }).click();
  await expect(setup).toContainText('Short · 8 shares');
  await expect(setup).toContainText('Setup · 1m');
  await expect(plot).toHaveAccessibleName(/Short setup · 8 @ \$99.98. Stop \$105.98/);
  await fill.click();
  await expect(qty).toHaveValue('8');
  await expect(limit).toHaveValue('99.98');
  await expect(stop).toHaveValue('105.98');
  await expect(page.locator('.buy-button')).toBeDisabled();
  await page.locator('[data-chart-id="chart-1"]').getByRole('button', { name: 'Replay', exact: true }).click();
  await expect(setup).toContainText('Exit replay');
  await expect(plot).toHaveCount(0);
  await expect(fill).toHaveCount(0);
  await expect(stop).toHaveCount(0);
  await page.reload();
  await unlock(page);
  await broker.ready(page);
  await expect(setup).toHaveCount(0);
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await setup.getByRole('button', { name: 'Short', exact: true }).click();
  await expect(risk).toHaveValue('0.5');
  await expect(setup).toContainText('Short · 8 shares');
  await expect(qty).toHaveValue('1');
  await page.setViewportSize({ width: 390, height: 844 });
  await setup.screenshot({ path: info.outputPath('setup-mobile.png') });
  await chart1.screenshot({ path: info.outputPath('setup-chart-mobile.png') });
  expect(broker.writes).toEqual([]);
  expect(broker.errors).toEqual([]);
});

test('changing direction clears the copied plan and closing setup leaves the ticket editable', async ({ page }, info) => {
  const { setup, broker, qty, fill, stop } = await setupTrade(page);
  const position = await setup.boundingBox();
  expect(position!.x + position!.width).toBeLessThanOrEqual((await page.locator('.quick-trade').boundingBox())!.x);
  await page.screenshot({path: info.outputPath('setup-wide.png')});
  await fill.click();
  await setup.getByRole('button', {name:'Short', exact:true}).click();
  await expect(qty).toHaveValue('1');
  await expect(stop).toHaveCount(0);
  await expect(setup).toContainText('Short · 33 shares');
  await fill.click();
  await setup.getByRole('button', {name:'Close setup'}).click();
  await expect(setup).toHaveCount(0);
  await expect(page.getByRole('img', {name:/Proposed trade/})).toHaveCount(0);
  await expect(stop).toHaveValue('102.98');
  await expect(page.locator('.buy-button')).toBeDisabled();
  await page.getByRole('button', {name:'Reset ticket'}).click();
  await expect(qty).toHaveValue('1');
  await expect(stop).toHaveCount(0);
  expect(broker.writes).toEqual([]);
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
  await expect(page.getByRole('img', { name: /Long preview · 33 @ \$100.00. Stop \$97.00/ })).toHaveCount(1);
  await expect(fill).toBeDisabled();
  expect(broker.writes).toEqual([]);
});

for (const [phase, time, short] of [
  ['premarket', '2026-09-17T12:30:06Z', false],
  ['after-hours', '2026-09-17T20:30:06Z', true],
  ['overnight', '2026-09-18T02:00:06Z', false],
] as const) {
  test(`${phase} supports a stop draft and an explicit extended limit without a stop`, async ({ page }) => {
    const { broker, setup, fill, qty, limit, stop } = await setupTrade(page, short, 30, broker => {
      broker.now = Date.parse(time);
      broker.regtBuyingPower = 1050;
    });
    if (short) await setup.getByRole('button', { name: 'Short', exact: true }).click();
    const extended = page.getByLabel('Extended hours', {exact: true});
    const unprotected = setup.getByRole('button', {name:'Fill extended limit without stop'});
    await expect(unprotected).toBeVisible();
    await expect(setup).toContainText('Size capped by buying power');
    await fill.click();
    await expect(qty).toHaveValue('10');
    await expect(limit).toHaveValue(short ? '99.98' : '100.02');
    await expect(stop).toHaveValue(short ? '102.98' : '97.02');
    await expect(extended).not.toBeChecked();
    await expect(page.locator(short ? '.sell-button' : '.buy-button')).toBeEnabled();
    await expect(page.locator(short ? '.buy-button' : '.sell-button')).toBeDisabled();
    await expect(page.locator('.quick-trade')).toContainText('Submit to Alpaca now');
    expect(broker.writes).toEqual([]);

    await unprotected.click();
    await expect(extended).toBeChecked();
    await expect(page.getByLabel('Attach stop loss', {exact:true})).not.toBeChecked();
    await expect(stop).toHaveCount(0);
    await expect(page.locator('.quick-trade')).toContainText('No stop attached');
    await expect(page.locator(short ? '.buy-button' : '.sell-button')).toBeDisabled();
    expect(broker.writes).toEqual([]);
    await page.locator(short ? '.sell-button' : '.buy-button').click();
    await expect(page.locator('.trade-feedback')).toContainText('new');
    expect(broker.writes).toHaveLength(1);
    expect(broker.writes[0].body).toMatchObject({ side: short ? 'sell' : 'buy', type: 'limit', qty: '10',
      limit_price: short ? '99.98' : '100.02', extended_hours: true });
    expect(broker.writes[0].body).not.toHaveProperty('stop_loss');
    expect(broker.errors).toEqual([]);
  });
}

test('a premarket stop draft remains editable across the open and never auto-submits', async ({page}) => {
  const { broker, setup, fill, stop, limit } = await setupTrade(page, false, 30, broker => {
    broker.now = Date.parse('2026-09-17T13:29:55Z');
  });
  await expect(setup.getByRole('button', {name:'Fill extended limit without stop'})).toBeVisible();
  await fill.click();
  await expect(page.locator('.buy-button')).toBeEnabled();
  broker.ask = 100.12;
  await broker.advance(page, 10_000);
  await page.getByRole('button', {name:'Reconcile'}).click();
  await expect(setup.getByRole('button', {name:'Fill extended limit without stop'})).toHaveCount(0);
  await expect(page.locator('.buy-button')).toBeEnabled();
  await expect(setup).toContainText('$100.12');
  await expect(limit).toHaveValue('100.02');
  await expect(stop).toHaveValue('97.02');
  expect(broker.writes).toEqual([]);
  await page.locator('.buy-button').click();
  await expect(page.locator('.trade-feedback')).toContainText('new');
  expect(broker.writes).toHaveLength(1);
  expect(broker.writes[0].body).toMatchObject({ extended_hours: false, order_class: 'oto',
    limit_price: '100.02', stop_loss: { stop_price: '97.02' } });
  expect(broker.errors).toEqual([]);
});

for (const [phase, time] of [['weekend', '2026-09-19T13:00:00Z'], ['after hours with stale quotes', '2026-09-17T21:00:00Z']]) {
  test(`${phase} lets you submit a last-close draft with its stop to Alpaca`, async ({page}) => {
    const { broker, setup, fill, limit, qty, stop } = await setupTrade(page, false, 30, broker => {
      broker.now = Date.parse(time);
      broker.quoteTimestamp = '2026-09-17T19:55:00Z';
    });
    await page.route('**/v2/clock',route=>route.fulfill({json:{is_open:false,timestamp:new Date(broker.now).toISOString(),next_open:'2026-09-21T13:30:00Z',next_close:'2026-09-21T20:00:00Z'}}));
    await expect(setup).toContainText('Using the last chart close');
    await expect(setup.getByRole('button', { name: 'Fill extended limit without stop' })).toHaveCount(0);
    await expect(page.getByRole('img', { name: /Long draft · 33 @ \$100.00. Stop \$97.00/ })).toHaveCount(1);
    await fill.click();
    await expect(qty).toHaveValue('33');
    await expect(limit).toHaveValue('100');
    await expect(stop).toHaveValue('97');
    await expect(page.locator('.buy-button')).toBeEnabled();
    await expect(page.locator('.sell-button')).toBeDisabled();
    await page.getByLabel('Hotkeys: Alt+L / S / X').check();
    await page.locator('.hotkeys input').blur();
    await page.keyboard.press('Alt+l');
    await expect.poll(()=>broker.writes.length).toBe(1);
    expect(broker.writes[0].body).toMatchObject({extended_hours:false,order_class:'oto',stop_loss:{stop_price:'97'}});
    expect(broker.errors).toEqual([]);
  });
}

test('a short plan uses the bid and a buy stop only after explicit submission', async ({ page }) => {
  const { broker, setup, fill } = await setupTrade(page);
  await page.getByRole('button', { name: '1m', exact: true }).click();
  await expect(setup).toContainText('Long · 16 shares');
  await setup.getByRole('button', { name: 'Short', exact: true }).click();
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

test('plotting the proposed risk area survives focus mode, chart changes and PNG export', async ({page}, info) => {
  const { broker } = await setupTrade(page);
  const chart = page.locator('[data-chart-id="chart-1"]');
  const plot = chart.getByRole('img', { name: /Proposed trade/ });
  const ink = () => chart.locator('.chart-canvas canvas').evaluateAll(elements => {
    let entry = 0, stop = 0;
    for (const canvas of elements as HTMLCanvasElement[]) {
      if (!canvas.width || !canvas.height) continue;
      const ctx = canvas.getContext('2d')!;
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === 30 && data[i + 1] === 84 && data[i + 2] === 204) entry++;
        if (data[i] === 188 && data[i + 1] === 41 && data[i + 2] === 69) stop++;
      }
    }
    return [entry > 50, stop > 50];
  });
  await expect.poll(ink).toEqual([true, true]);
  await chart.screenshot({path: info.outputPath('setup-pane.png')});
  await page.getByRole('button', {name:'Focus charts'}).click();
  await expect(page.getByRole('region', {name:'Trade setup'})).toHaveCount(0);
  await expect(plot).toHaveCount(1);
  await page.getByLabel('Chart type', {exact:true}).selectOption('Line');
  await expect.poll(ink).toEqual([true, true]);
  const download = page.waitForEvent('download');
  await chart.getByRole('button', { name:'Save SPY chart' }).click();
  await (await download).saveAs(info.outputPath('setup-chart.png'));
  const toggle = async () => {
    await page.getByRole('button', {name:'Hide options'}).click();
    await page.getByText('Hide trade setup', {exact:true}).click();
  };
  await toggle();
  await expect(plot).toHaveCount(0);
  await expect.poll(ink).toEqual([false, false]);
  await toggle();
  await expect.poll(ink).toEqual([true, true]);
  await page.getByRole('button', {name:'1m', exact:true}).click();
  await expect(plot).toHaveAccessibleName(/Long setup/);
  await expect.poll(ink).toEqual([true, true]);
  await chart.screenshot({path: info.outputPath('setup-line.png')});
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});

test('historical simulations mark the active chart and navigate without touching the order ticket', async ({page}, info) => {
  const { setup, broker, qty, stop } = await setupTrade(page, true, 150);
  const chart = page.locator('[data-chart-id="chart-1"]');
  const matches = setup.getByRole('region', {name:'Similar setups'});
  const examples = matches.getByTitle('Show on chart');
  const pins = page.getByRole('img', {name:/Similar setup/});
  await expect(examples).toHaveCount(4);
  await expect(pins).toHaveCount(4);
  await expect(pins.first()).toHaveAccessibleName('Similar setup 1 for SPY. Simulated +2.43% over 10 bars.');
  await expect(examples.first()).toContainText('$92.50 → $94.75 · Stop $89.50');
  await expect(examples.first()).toContainText('+2.43%');
  const ink = () => chart.locator('.chart-canvas canvas').evaluateAll(elements => {
    let win = 0, loss = 0, live = 0;
    for (const canvas of elements as HTMLCanvasElement[]) {
      if (!canvas.width || !canvas.height) continue;
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === 8 && data[i + 1] === 118 && data[i + 2] === 98) win++;
        if (data[i] === 182 && data[i + 1] === 33 && data[i + 2] === 67) loss++;
        if (data[i] === 30 && data[i + 1] === 84 && data[i + 2] === 204) live++;
      }
    }
    return [win > 20, loss > 20, live > 50];
  });
  await expect.poll(ink).toEqual([true, false, true]);
  await page.screenshot({path: info.outputPath('matches-overview.png')});
  await examples.last().click();
  await expect.poll(ink).toEqual([true, false, false]);
  await chart.screenshot({path: info.outputPath('matches-detail.png')});
  broker.tradePrice = 100.01;
  await broker.advance(page, 1000);
  await expect(chart.locator('.chart-live-price')).toContainText('100.01');
  await expect.poll(ink).toEqual([true, false, false]);
  await setup.getByRole('button', {name:'Short', exact:true}).click();
  await expect(examples.first()).toContainText('Stopped · 9 bars');
  await expect(pins.first()).toHaveAccessibleName('Similar setup 1 for SPY. Simulated -3.24% over 9 bars.');
  await expect.poll(ink).toEqual([false, true, false]);
  await matches.getByRole('button', {name:'Return to latest candle'}).click();
  await expect.poll(ink).toEqual([false, true, true]);
  await chart.screenshot({path: info.outputPath('matches-return.png')});
  await page.getByRole('button', {name:'Hide options'}).click();
  await page.getByText('Hide trade setup', {exact:true}).click();
  await expect(pins).toHaveCount(0);
  await expect.poll(ink).toEqual([false, false, false]);
  await page.getByRole('button', {name:'Hide options'}).click();
  await page.getByText('Hide trade setup', {exact:true}).click();
  await expect(pins).toHaveCount(4);
  await page.setViewportSize({width:390, height:844});
  await examples.last().click();
  await expect(chart.locator('.chart-canvas')).toBeInViewport();
  await expect.poll(ink).toEqual([false, true, false]);
  await chart.screenshot({path: info.outputPath('matches-mobile.png')});
  await setup.getByRole('button', {name:'Close setup'}).click();
  await expect(pins).toHaveCount(0);
  await expect(qty).toHaveValue('1');
  await expect(stop).toHaveCount(0);
  expect(broker.errors).toEqual([]);
  expect(broker.writes).toEqual([]);
});
