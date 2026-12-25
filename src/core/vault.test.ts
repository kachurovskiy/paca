import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vault, VaultCipher } from './vault';
import { IDBFactory } from 'fake-indexeddb';
import { deleteUnlock, readUnlock, saveUnlock, UNLOCK_DURATION, UNLOCK_MARKER } from './unlock-session';
import { testCipher } from './vault-test-fixtures';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function storage() {
  vi.stubGlobal('indexedDB', new IDBFactory());
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } });
  vi.stubGlobal('navigator', { locks: { request: (_key: string, work: () => Promise<unknown>) => work() } });
  return values;
}
describe('password vault', () => {
  it('authenticates ciphertext and context and uses a fresh nonce on each save', async () => {
    const cipher = await testCipher(), data = { secretKey: 'private API secret' };
    const first = await cipher.seal(data, 'credentials'), second = await cipher.seal(data, 'credentials');
    expect(first.iv).not.toBe(second.iv); expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(JSON.stringify(first)).not.toContain(data.secretKey);
    expect(await cipher.open(first, 'credentials')).toEqual(data);
    await expect(cipher.open(first, 'watchlist')).rejects.toThrow('authenticated');
    await expect(cipher.open({ ...first, ciphertext: (first.ciphertext[0] === 'A' ? 'B' : 'A') + first.ciphertext.slice(1) }, 'credentials')).rejects.toThrow('authenticated');
    const other = await VaultCipher.derive('different password', new Uint8Array(32));
    await expect(other.open(first, 'credentials')).rejects.toThrow('password');
  });
  it('round-trips encrypted preferences without persisting passwords or plaintext', async () => {
    const raw = storage(), password = 'correct horse private password';
    const created = await Vault.unlock(password, true);
    await created.set('credentials', { keyId: 'sensitive-key', secretKey: 'sensitive-secret' });
    await created.set('watchlist', ['PRIVATE']); await created.set('workspace', { enabled: false });
    await created.set('taxes', { 'private-tax-account': { approach: 'germany', year: 2026 } });
    await created.set('openrouter', { apiKey: 'private-openrouter-key', model: 'test/vision', count: 10 });
    const persisted = JSON.stringify([...raw]);
    for (const secret of [password, 'sensitive-key', 'sensitive-secret', 'PRIVATE', 'private-tax-account', 'private-openrouter-key']) expect(persisted).not.toContain(secret);
    await expect(Vault.unlock('wrong password')).rejects.toThrow('password');
    expect(JSON.stringify([...raw])).toBe(persisted);
    const reopened = await Vault.unlock(password);
    expect(reopened.databaseName).toBe(created.databaseName);
    expect(reopened.get('credentials')).toEqual(created.get('credentials'));
    expect(reopened.get('watchlist')).toEqual(['PRIVATE']); expect(reopened.get('workspace')).toEqual({ enabled: false });
    expect(reopened.get('taxes')).toEqual({ 'private-tax-account': { approach: 'germany', year: 2026 } });
    expect(reopened.get('openrouter')).toEqual(created.get('openrouter'));
    await Promise.all([reopened.set('credentials', { secretKey: 'replacement' }), reopened.set('credentials', undefined)]);
    expect((await Vault.unlock(password)).get('credentials')).toBeUndefined();
  });
  it('does not replace existing or damaged password settings and fails closed on corrupt preferences', async () => {
    const raw = storage(), password = 'synthetic long password';
    await expect(Vault.unlock('short', true)).rejects.toThrow('12'); expect(raw.size).toBe(0);
    const vault = await Vault.unlock(password, true);
    await expect(Vault.unlock(password, true)).rejects.toThrow('already created');
    await vault.set('watchlist', ['SPY']); raw.set('paca.vault.1.watchlist', '{}');
    await expect(Vault.unlock(password)).rejects.toThrow('authenticated');
    raw.set('paca.vault.1', '{');
    await expect(Vault.unlock(password)).rejects.toThrow('damaged'); expect(raw.get('paca.vault.1')).toBe('{');
  });
  it('restores non-extractable keys across instances without deriving a password or extending the three-day deadline', async () => {
    storage(); const start = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const created = await Vault.unlock('synthetic long password', true);
    await created.set('credentials', { keyId: 'private-key', secretKey: 'private-secret' });
    const saved = (await readUnlock())!;
    expect(saved.expiresAt - saved.createdAt).toBe(3 * 24 * 60 * 60 * 1000);
    for (const key of [saved.encryption, saved.indexing]) {
      expect(key).toBeInstanceOf(CryptoKey); expect(key.extractable).toBe(false);
      await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
    }
    const derive = vi.spyOn(VaultCipher, 'derive');
    clock.mockReturnValue(start + UNLOCK_DURATION - 1);
    const resumed = await Vault.resume();
    expect(resumed?.get('credentials')).toEqual(created.get('credentials'));
    expect(resumed?.expiresAt).toBe(start + UNLOCK_DURATION);
    expect(resumed?.databaseName).toBe(created.databaseName);
    expect(derive).not.toHaveBeenCalled();
    clock.mockReturnValue(start + UNLOCK_DURATION);
    expect(created.isUnlocked()).toBe(false); expect(resumed?.isUnlocked()).toBe(false);
    await expect(created.set('watchlist', [])).rejects.toThrow('locked');
    expect(await Vault.resume()).toBeNull(); expect(await readUnlock()).toBeUndefined();
    expect(localStorage.getItem(UNLOCK_MARKER)).toBeNull();
  });
  it('keeps existing 14-hour unlocks until their original deadline, then grants three days after password entry', async () => {
    storage(); const start = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    await Vault.unlock('synthetic long password', true);
    const saved = (await readUnlock())!; saved.expiresAt = start + 14 * 60 * 60 * 1000;
    await saveUnlock(saved);
    clock.mockReturnValue(saved.expiresAt - 1);
    const resumed = await Vault.resume();
    expect(resumed?.isUnlocked()).toBe(true); expect(resumed?.expiresAt).toBe(saved.expiresAt);
    expect((await readUnlock())?.expiresAt).toBe(saved.expiresAt);
    clock.mockReturnValue(saved.expiresAt);
    expect(resumed?.isUnlocked()).toBe(false); expect(await Vault.resume()).toBeNull();
    const unlocked = await Vault.unlock('synthetic long password');
    expect(unlocked.expiresAt).toBe(saved.expiresAt + 3 * 24 * 60 * 60 * 1000);
  });
  it('manual locking revokes the remembered unlock and every resumed instance immediately', async () => {
    storage(); const created = await Vault.unlock('synthetic long password', true), resumed = (await Vault.resume())!;
    const locking = created.lock();
    expect(created.isUnlocked()).toBe(false); expect(resumed.isUnlocked()).toBe(false);
    await locking; expect(await Vault.resume()).toBeNull(); expect(await readUnlock()).toBeUndefined();
    expect((await Vault.unlock('synthetic long password')).isUnlocked()).toBe(true);
  });
  it.each(['expired', 'future', 'extended deadline', 'wrong header', 'wrong id', 'missing keys'])('rejects a %s remembered unlock', async reason => {
    const raw = storage(); await Vault.unlock('synthetic long password', true);
    const saved = (await readUnlock())!;
    if (reason === 'expired') { saved.createdAt -= UNLOCK_DURATION; saved.expiresAt -= UNLOCK_DURATION; }
    if (reason === 'future') { saved.createdAt += UNLOCK_DURATION; saved.expiresAt += UNLOCK_DURATION; }
    if (reason === 'extended deadline') saved.expiresAt++;
    if (reason === 'wrong header') saved.header += ' ';
    if (reason === 'wrong id') saved.id = 'wrong';
    if (reason === 'missing keys') saved.encryption = {} as CryptoKey;
    await saveUnlock(saved);
    expect(await Vault.resume()).toBeNull(); expect(await readUnlock()).toBeUndefined();
    expect(raw.has('paca.vault.1')).toBe(true);
  });
  it('damaged preferences fail closed on automatic resume without replacing encrypted data', async () => {
    const raw = storage(); const created = await Vault.unlock('synthetic long password', true);
    await created.set('credentials', { keyId: 'private' }); raw.set('paca.vault.1.credentials', '{}');
    expect(await Vault.resume()).toBeNull(); expect(raw.get('paca.vault.1.credentials')).toBe('{}');
    await expect(Vault.unlock('synthetic long password')).rejects.toThrow('authenticated');
  });
  it('still permits password entry when remembered-unlock storage is unavailable', async () => {
    storage(); vi.stubGlobal('indexedDB', { open() { throw new Error('Storage unavailable'); } });
    const created = await Vault.unlock('synthetic long password', true);
    expect(created.isUnlocked()).toBe(true); expect(created.rememberError).toContain('could not remember');
    await created.set('watchlist', ['SPY']);
    expect(await Vault.resume()).toBeNull();
  });
  it('does not restore keys without the matching revocation marker', async () => {
    storage(); await Vault.unlock('synthetic long password', true);
    localStorage.removeItem(UNLOCK_MARKER);
    expect(await Vault.resume()).toBeNull(); expect(await readUnlock()).toBeUndefined();
    await deleteUnlock();
  });
});
