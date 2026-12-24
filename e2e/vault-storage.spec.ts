import { expect, test } from '@playwright/test';
import { hasEncryptedStorageShape } from './support/vault-storage';

function snapshot() {
  // Synthetic format fixtures, not encrypted application data. The ticker-like
  // bytes deliberately reproduce the old assertion's false positive.
  const token = Buffer.alloc(32, 7).toString('base64');
  const sealed = { iv: 'SPYAAAAAAAAAAAAA', ciphertext: 'SPY' + 'A'.repeat(61) };
  return {
    records: [{ key: `${token}:${token}`, scope: token, active: token, ...sealed }],
    local: {
      'paca.vault.1': JSON.stringify({ version: 1, salt: token, check: sealed }),
      'paca.vault.1.workspace': JSON.stringify(sealed),
      'paca.vault.1.credentials': JSON.stringify(sealed),
      'paca.vault.1.unlock': '00000000-0000-4000-8000-000000000001',
    },
  };
}

test('storage format checks permit ticker-like text in encoded IVs and payloads', () => {
  const { records, local } = snapshot();
  expect(hasEncryptedStorageShape(records, local, {})).toBe(true);
});

test('storage format checks still reject plaintext preferences, credentials and extra record fields', () => {
  const { records, local } = snapshot();
  for (const raw of ['SPY', JSON.stringify(['SPY']), JSON.stringify({ keyId: 'synthetic-key', secretKey: 'synthetic-secret' })]) {
    expect(hasEncryptedStorageShape(records, { ...local, 'paca.vault.1.workspace': raw }, {})).toBe(false);
    expect(hasEncryptedStorageShape(records, { ...local, 'paca.vault.1.credentials': raw }, {})).toBe(false);
  }
  expect(hasEncryptedStorageShape([{ ...records[0], symbol: 'SPY' }], local, {})).toBe(false);
  expect(hasEncryptedStorageShape([{ ...records[0], scope: 'synthetic-account' }], local, {})).toBe(false);
  expect(hasEncryptedStorageShape(records, { ...local, plaintext: 'SPY' }, {})).toBe(false);
  expect(hasEncryptedStorageShape(records, local, { plaintext: 'SPY' })).toBe(false);
});

test('storage format checks reject missing or malformed envelopes', () => {
  const { records, local } = snapshot();
  expect(hasEncryptedStorageShape(records, {}, {})).toBe(false);
  expect(hasEncryptedStorageShape(records, { ...local, 'paca.vault.1': '{}' }, {})).toBe(false);
  expect(hasEncryptedStorageShape([{ ...records[0], iv: 'SPY' }], local, {})).toBe(false);
  expect(hasEncryptedStorageShape([{ ...records[0], ciphertext: 'SPY' }], local, {})).toBe(false);
});
