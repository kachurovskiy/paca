const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fields = (value: unknown, names: string[]): value is Record<string, unknown> => object(value)
  && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const bytes = (value: unknown): number => {
  if (typeof value !== 'string' || !value || Buffer.from(value, 'base64').toString('base64') !== value) return -1;
  return Buffer.from(value, 'base64').length;
};
const envelope = (value: Record<string, unknown>) => bytes(value.iv) === 12 && bytes(value.ciphertext) >= 16;
const sealed = (value: unknown) => fields(value, ['iv', 'ciphertext']) && envelope(value);

/** Check the persisted format, not substrings of random encoded bytes. Returning
 * only a boolean keeps storage values out of Playwright assertion diagnostics.
 * Encryption/decryption behavior is exercised separately by the vault tests.
 */
export function hasEncryptedStorageShape(records: unknown[], local: Record<string, string>, session: Record<string, string>): boolean {
  if (Object.keys(session).length || !Object.hasOwn(local, 'paca.vault.1')) return false;
  if (!records.every(row => fields(row, ['key', 'scope', 'active', 'iv', 'ciphertext']) && envelope(row)
    && bytes(row.scope) === 32 && bytes(row.active) === 32 && typeof row.key === 'string'
    && row.key.split(':').length === 2 && row.key.split(':').every(part => bytes(part) === 32))) return false;
  return Object.entries(local).every(([key, raw]) => {
    if (key === 'paca.vault.1.unlock') return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(raw);
    if (!key.startsWith('paca.vault.1.')) {
      if (key !== 'paca.vault.1') return false;
      try {
        const header: unknown = JSON.parse(raw);
        return fields(header, ['version', 'salt', 'check']) && header.version === 1 && bytes(header.salt) === 32 && sealed(header.check);
      } catch { return false; }
    }
    try { return sealed(JSON.parse(raw)); } catch { return false; }
  });
}
