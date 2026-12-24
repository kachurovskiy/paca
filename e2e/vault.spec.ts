import { test, expect } from '@playwright/test';
import { BrokerFixture, PASSWORD, rawStored, saveRaw, stored, unlock } from './support/broker';
import { hasEncryptedStorageShape } from './support/vault-storage';

for (const standalone of [false, true]) {
  test(`${standalone ? 'standalone' : 'development'} remembers the password unlock across reloads and tabs, with immediate manual revocation`, async ({ page, context }) => {
    // Allow for four page loads across two tabs while keeping each lock and unlock assertion bounded.
    test.setTimeout(60_000);
    const broker = new BrokerFixture(); await broker.install(page, standalone, true);
    await expect(page.getByRole('heading', { name: 'Protect your workspace' })).toBeVisible();
    await expect(page.locator('.unlock-note')).toContainText('3 days');
    await expect(page.getByRole('navigation')).toHaveCount(0);
    expect(broker.requests).toEqual([]); expect(broker.socketUrls).toEqual([]);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Confirm password', { exact: true }).fill('mismatched password');
    await page.getByRole('button', { name: 'Create password', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('Passwords do not match.');
    expect(await page.evaluate(() => localStorage.getItem('paca.vault.1'))).toBeNull();
    await unlock(page); await broker.connected(page);
    await page.getByLabel('Add ticker').fill('STEADY'); await page.getByRole('button', { name: 'Add symbol' }).click();
    await page.getByRole('button', { name: /Buy \/ Long/ }).click();
    await expect(page.locator('.trade-feedback')).toContainText('SPY: Buy 1');
    const records = await stored(page, 'manualCommands'); expect(records).toHaveLength(1);
    const raw = await rawStored(page, 'manualCommands');
    const storage = await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }));
    expect(hasEncryptedStorageShape(raw, storage.local, storage.session), 'Only encrypted records and expected metadata may be persisted').toBe(true);
    const disk = JSON.stringify({ raw, ...storage });
    // These markers contain spaces/hyphens, so they cannot occur in Base64.
    // Short tickers such as SPY can occur by chance; the format check covers them.
    for (const secret of [PASSWORD, 'synthetic-key', 'synthetic-secret', broker.accountId]) {
      expect(disk.includes(secret), 'A synthetic private value was stored in plaintext').toBe(false);
    }
    await page.reload();
    await broker.ready(page);
    await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0);
    await expect(page.locator('.watchlist-items button').filter({ hasText: 'STEADY' })).toBeVisible();
    expect((await stored(page, 'manualCommands'))[0].id).toBe(records[0].id);
    const other = await context.newPage(); await broker.install(other, standalone, true);
    await expect(other.getByRole('navigation')).toBeVisible();
    await expect(other.getByLabel('Password', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Lock app', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Unlock your workspace' })).toBeVisible();
    await expect(other.getByRole('heading', { name: 'Unlock your workspace' })).toBeVisible();
    await other.close();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Unlock your workspace' })).toBeVisible();
    const requests = broker.requests.length, sockets = broker.socketUrls.length;
    await page.getByLabel('Password', { exact: true }).fill('incorrect password');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('password is incorrect');
    expect(broker.requests).toHaveLength(requests); expect(broker.socketUrls).toHaveLength(sockets);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await unlock(page); await broker.ready(page);
    await expect(page.locator('.watchlist-items button').filter({ hasText: 'STEADY' })).toBeVisible();
    expect((await stored(page, 'manualCommands'))[0].id).toBe(records[0].id);
    await page.getByRole('button', { name: 'Lock app', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Unlock your workspace' })).toBeVisible();
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
    await unlock(page); await broker.ready(page);
    expect(broker.writes).toHaveLength(1); expect(broker.errors).toEqual([]);
  });
}

const HOUR = 60 * 60 * 1000;
async function remembered(page: import('@playwright/test').Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('paca-unlock-session-1'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    try {
      const value = await new Promise<{ createdAt: number; expiresAt: number; encryption: CryptoKey; indexing: CryptoKey } | undefined>((resolve, reject) => {
        const request = db.transaction('session').objectStore('session').get('current'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      });
      return value ? { createdAt: value.createdAt, expiresAt: value.expiresAt,
        extractable: [value.encryption.extractable, value.indexing.extractable] } : null;
    } finally { db.close(); }
  });
}

for (const standalone of [false, true]) test(`${standalone ? 'standalone' : 'development'} reopening remembers the original deadline and requires a password at exactly 3 days`, async ({ page, context }) => {
  const broker = new BrokerFixture(); await broker.install(page, standalone);
  const initial = (await remembered(page))!;
  expect(initial.expiresAt - initial.createdAt).toBe(72 * HOUR);
  expect(initial.extractable).toEqual([false, false]);
  await page.close();
  const reopened = await context.newPage(); broker.now += 71 * HOUR;
  await broker.install(reopened, standalone, true);
  await expect(reopened.getByRole('navigation')).toBeVisible();
  await expect(reopened.getByLabel('Password', { exact: true })).toHaveCount(0);
  expect(await remembered(reopened)).toEqual(initial);
  await reopened.clock.setFixedTime(new Date(initial.expiresAt));
  await reopened.reload();
  await expect(reopened.getByRole('heading', { name: 'Unlock your workspace' })).toBeVisible();
  await expect(reopened.getByRole('navigation')).toHaveCount(0);
  expect(await remembered(reopened)).toBeNull();
  expect(broker.requests).toEqual([]); expect(broker.socketUrls).toEqual([]);
  await unlock(reopened);
  expect((await remembered(reopened))?.expiresAt).toBe(initial.expiresAt + 72 * HOUR);
});

test('an open workspace locks at the deadline and checks expiry after waking', async ({ page }) => {
  const broker = new BrokerFixture(true); await broker.install(page);
  await page.clock.fastForward(72 * HOUR);
  await expect(page.getByRole('heading', { name: 'Unlock your workspace' })).toBeVisible();
  await unlock(page);
  const next = (await remembered(page))!;
  await page.clock.setSystemTime(new Date(next.expiresAt));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading', { name: 'Unlock your workspace' })).toBeVisible();
  expect(broker.requests).toEqual([]);
});

test('unlocking one waiting tab also unlocks another without a second password', async ({ page, context }) => {
  const broker = new BrokerFixture(); await broker.install(page);
  await page.getByRole('button', { name: 'Lock app', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Unlock your workspace' })).toBeVisible();
  const other = await context.newPage(); await broker.install(other, false, true);
  await expect(other.getByRole('heading', { name: 'Unlock your workspace' })).toBeVisible();
  await unlock(page);
  await expect(other.getByRole('navigation')).toBeVisible();
  await expect(other.getByLabel('Password', { exact: true })).toHaveCount(0);
  expect(broker.requests).toEqual([]);
});

test('tampered encrypted execution records block trading and retain the ciphertext', async ({ page }) => {
  const broker = new BrokerFixture(); await broker.install(page); await broker.connected(page);
  await page.getByRole('button', { name: /Buy \/ Long/ }).click();
  await expect(page.locator('.trade-feedback')).toContainText('SPY: Buy 1');
  const [row] = await rawStored(page, 'manualCommands');
  const damaged = { ...row, ciphertext: (row.ciphertext[0] === 'A' ? 'B' : 'A') + row.ciphertext.slice(1) };
  await saveRaw(page, 'manualCommands', damaged);
  await page.reload(); await unlock(page); await broker.ready(page);
  await expect(page.locator('.notice')).toContainText('could not be authenticated');
  await expect(page.locator('.buy-button')).toBeDisabled();
  expect(await rawStored(page, 'manualCommands')).toEqual([damaged]);
  expect(broker.writes).toHaveLength(1); expect(broker.errors).toEqual([]);
});

test('unavailable storage prevents password setup and any broker access', async ({ page }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'paca.vault.1') throw new DOMException('Storage unavailable', 'QuotaExceededError');
      original.call(this, key, value);
    };
  });
  const broker = new BrokerFixture(); await broker.install(page, false, true);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create password', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Storage unavailable');
  await expect(page.getByRole('navigation')).toHaveCount(0);
  expect(broker.requests).toEqual([]); expect(broker.socketUrls).toEqual([]);
});

test('damaged encrypted preferences cannot silently reset or unlock the app', async ({ page }) => {
  const broker = new BrokerFixture(); await broker.install(page); await broker.connected(page);
  await page.evaluate(() => localStorage.setItem('paca.vault.1.credentials', '{}'));
  await page.reload();
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('could not be authenticated');
  await expect(page.getByRole('navigation')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('paca.vault.1.credentials'))).toBe('{}');
  expect(broker.socketUrls).toHaveLength(1); expect(broker.errors).toEqual([]);
});
