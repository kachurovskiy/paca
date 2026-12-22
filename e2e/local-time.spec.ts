import { expect, test } from '@playwright/test';
import { BrokerFixture, OPEN } from './support/broker';
import { chartLabels } from './support/chart-labels';

for (const timezoneId of ['Europe/Berlin', 'America/Los_Angeles']) test.describe(timezoneId, () => {
  test.use({ timezoneId });
  for (const standalone of [false, true]) test(`local chart, quote, history and performance times (standalone ${standalone})`, async ({ page }) => {
    const broker = new BrokerFixture();
    broker.activities = ['buy', 'sell'].map((side, i) => ({ id: `local-${i}`, order_id: `local-${i}`, activity_type: 'FILL', type: 'fill', symbol: 'SPY',
      side, qty: '1', price: String(100 + i), transaction_time: `2026-09-16T${i ? '14' : '13'}:40:00Z` }));
    await broker.install(page, standalone);
    await page.route('https://data.alpaca.markets/v1beta1/options/snapshots/*?*', route => route.fulfill({ json: {
      snapshots: Object.fromEntries(['C', 'P'].map(type => [`SPY260918${type}00100000`, {
        impliedVolatility: .2, latestQuote: { bp: 1, ap: 1.1, t: new Date(broker.now).toISOString() },
      }])),
    } }));
    await broker.connected(page);
    await page.getByRole('button', { name: '1 chart', exact: true }).click();
    const pane = page.locator('[data-chart-id="chart-1"]');
    await expect(pane.locator('.chart-timezone')).toHaveText(timezoneId);
    await expect(pane.locator('.chart-overlay')).toHaveCount(0);
    const painted = await chartLabels(page);
    await page.getByRole('button', { name: 'Fit loaded history for SPY', exact: true }).click();
    const axisHour = timezoneId === 'Europe/Berlin' ? '16:' : '07:';
    await expect.poll(() => painted.evaluate((labels, prefix) => [...labels].some(label => label.startsWith(prefix)), axisHour)).toBe(true);
    const expected = await page.evaluate(({ open, now }) => {
      const format = (options: Intl.DateTimeFormatOptions, time: number) => new Intl.DateTimeFormat('en-US', options).format(time);
      return {
        crosshairs: Array.from({ length: 13 }, (_, i) => format({ month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }, open + i * 300_000)),
        quote: format({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }, now),
        current: format({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }, now),
        checked: format({ month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }, now),
        performance: format({ hour: '2-digit', minute: '2-digit', hour12: false }, now),
      };
    }, { open: OPEN, now: broker.now });
    await pane.locator('.chart-canvas').hover();
    await expect.poll(() => painted.evaluate((labels, candidates) => candidates.some(label => labels.has(label)), expected.crosshairs)).toBe(true);

    await page.getByLabel('Implied moves', { exact: true }).selectOption('1D');
    await pane.getByRole('button', { name: 'Implied move details', exact: true }).click();
    const details = pane.getByRole('region', { name: 'Implied move details' });
    await expect(details).toContainText(`Reference $101.20 · ${expected.quote}`);
    await expect(details).toContainText(`Quotes ${expected.quote}`);

    const history = page.getByRole('region', { name: 'Your trade history' });
    await history.getByRole('button', { name: 'Load history', exact: true }).click();
    await expect(history.getByRole('table', { name: 'Closed trade comparison' })).toContainText(`Now · ${expected.current}`);
    await expect(history).toContainText(`Checked ${expected.checked}`);

    await page.getByRole('link', { name: 'performance', exact: true }).click();
    await expect(page.locator('.chart-caption')).toContainText(timezoneId);
    await expect(page.locator('.performance-chart circle title')).toContainText(expected.performance);
    expect(broker.writes).toEqual([]); expect(broker.errors).toEqual([]);
  });
});
