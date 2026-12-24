import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { BrokerFixture } from './support/broker';

const fill = (id: string, side: 'buy' | 'sell', qty: number, symbol: string, date = '2026-03-02') => ({
  activity_type: 'FILL', type: 'fill', id, order_id: id, side, qty: String(qty), price: '100', symbol, transaction_time: `${date}T15:00:00Z`,
});

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} support draft copies, downloads and follows the selected year/account`, async ({ page }, info) => {
  const broker = new BrokerFixture();
  broker.activities = [fill('old-year-sale', 'sell', 1, 'PAST', '2025-03-02'), fill('partial-buy', 'buy', 2, 'EXM0', '2026-03-01'),
    ...Array.from({ length: 6 }, (_, i) => fill(`sale-${i}`, 'sell', 5, `EXM${i}`))];
  await broker.install(page, standalone); await broker.connected(page);
  await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await expect(page.locator('.history-sync')).toContainText('8 fills saved');
  await page.getByText('Message for Alpaca support', { exact: true }).click();
  const draft = page.getByLabel('Support email draft');
  await expect(draft).toHaveValue(/import marked complete/);
  const message = await draft.inputValue();
  expect(message).toContain('6 sell entries'); expect(message).toContain('EXM0: 3 unmatched shares');
  expect(message).toContain('Showing 5 of 6 entries'); expect(message).not.toContain('PAST'); expect(message).not.toContain('EXM5:');
  expect(message).toContain(broker.accountId); expect(message).toContain('(PAPER)');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (value: string) => { (window as unknown as { copiedSupportDraft: string }).copiedSupportDraft = value; },
  } }));
  await page.getByRole('button', { name: 'Copy message', exact: true }).click();
  await expect(page.getByText('Message copied.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { copiedSupportDraft: string }).copiedSupportDraft)).toBe(message);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('Permission denied'); } } }));
  await page.getByRole('button', { name: 'Copy message', exact: true }).click();
  await expect(page.getByText('Clipboard unavailable.', { exact: false })).toBeVisible();
  expect(await draft.evaluate((node: HTMLTextAreaElement) => node.value.slice(node.selectionStart, node.selectionEnd))).toBe(message);
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download TXT', exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('paca-alpaca-support-2026-paper.txt');
  expect(await readFile((await download.path())!, 'utf8')).toBe(message);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('.tax-support').screenshot({ path: info.outputPath('support-draft-mobile.png') });
  await page.getByLabel('Tax year', { exact: true }).selectOption('2025');
  await expect(draft).toHaveValue(/old-year-sale/); await expect(draft).not.toHaveValue(/sale-0/);
  await expect(page.getByText('Clipboard unavailable.', { exact: false })).toHaveCount(0);
  await page.getByLabel('Tax year', { exact: true }).selectOption('2024');
  await expect(page.locator('.tax-support')).toHaveCount(0);
  await page.getByLabel('Tax year', { exact: true }).selectOption('2026');
  await expect(page.locator('.tax-support')).toHaveCount(1);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  broker.accountId = 'different-support-account'; broker.activities = [];
  await broker.connected(page);
  await expect(page.getByRole('heading', { name: 'Taxes', exact: true })).toBeVisible();
  await expect(page.locator('.tax-support')).toHaveCount(0);
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});

test('a failed history import offers an honest draft which disappears after a successful retry', async ({ page }) => {
  const broker = new BrokerFixture(); await broker.install(page);
  let failed = true;
  await page.route('**/v2/account/activities/FILL?*', route => failed
    ? route.fulfill({ status: 503, json: { message: 'Temporary failure' } }) : route.fallback());
  await broker.connected(page); await page.getByRole('link', { name: 'taxes', exact: true }).click();
  await page.getByText('Message for Alpaca support', { exact: true }).click();
  await expect(page.getByLabel('Support email draft')).toHaveValue(/import incomplete/);
  await expect(page.getByLabel('Support email draft')).toHaveValue(/latest import\/refresh failed for: trading history/);
  failed = false;
  await page.getByRole('button', { name: 'Resume import', exact: true }).click();
  await expect(page.locator('.tax-support')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Refresh history', exact: true })).toBeVisible();
  expect(broker.errors).toEqual([]); expect(broker.writes).toEqual([]);
});
