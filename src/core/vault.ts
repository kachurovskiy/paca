import { deleteUnlock, readUnlock, saveUnlock, UNLOCK_DURATION, UNLOCK_MARKER, type RememberedUnlock } from './unlock-session';

const HEADER_KEY = 'paca.vault.1';
const PREFIX = `${HEADER_KEY}.`;
const ITERATIONS = 600_000;
const encoder = new TextEncoder(), decoder = new TextDecoder();
export interface Sealed { iv: string; ciphertext: string }
interface Header { version: 1; salt: string; check: Sealed }
const encode = (bytes: Uint8Array): string => {
  let result = '';
  for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(result);
};
const decode = (value: string): Uint8Array => Uint8Array.from(atob(value), character => character.charCodeAt(0));

/** Non-extractable keys; remembered unlocks store CryptoKeys in IndexedDB. */
export class VaultCipher {
  private constructor(private readonly encryption: CryptoKey, private readonly indexing: CryptoKey) {}
  static async derive(password: string, salt: Uint8Array): Promise<VaultCipher> {
    if (!globalThis.crypto?.subtle) throw new Error('Password protection requires HTTPS or localhost and Web Crypto support.');
    const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' }, material, 512));
    try {
      const encryption = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
      const indexing = await crypto.subtle.importKey('raw', bits.slice(32), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      return new VaultCipher(encryption, indexing);
    } finally { bits.fill(0); }
  }
  async seal(value: unknown, context: string): Promise<Sealed> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, this.encryption, encoder.encode(JSON.stringify(value)));
    return { iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext)) };
  }
  async open(value: Sealed, context: string): Promise<unknown> {
    try {
      if (!value || typeof value.iv !== 'string' || typeof value.ciphertext !== 'string' || decode(value.iv).length !== 12) throw new Error();
      const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(value.iv), additionalData: encoder.encode(context) }, this.encryption, decode(value.ciphertext));
      return JSON.parse(decoder.decode(clear));
    } catch { throw new Error('Encrypted data could not be authenticated. The password is incorrect or the stored data is damaged.'); }
  }
  async index(value: unknown): Promise<string> {
    return encode(new Uint8Array(await crypto.subtle.sign('HMAC', this.indexing, encoder.encode(JSON.stringify(value)))));
  }
  keys(): Pick<RememberedUnlock, 'encryption' | 'indexing'> { return { encryption: this.encryption, indexing: this.indexing }; }
  static restore(value: RememberedUnlock): VaultCipher {
    const { encryption, indexing } = value;
    if (!(encryption instanceof CryptoKey) || encryption.extractable || encryption.type !== 'secret' || encryption.algorithm.name !== 'AES-GCM'
      || !encryption.usages.includes('encrypt') || !encryption.usages.includes('decrypt')
      || !(indexing instanceof CryptoKey) || indexing.extractable || indexing.type !== 'secret' || indexing.algorithm.name !== 'HMAC'
      || !indexing.usages.includes('sign')) throw new Error('Saved unlock is invalid. Enter your password again.');
    return new VaultCipher(encryption, indexing);
  }
}

export function hasVault(): boolean { return localStorage.getItem(HEADER_KEY) !== null; }

export class Vault {
  readonly databaseName: string;
  private values = new Map<string, unknown>();
  private pending: Promise<void> = Promise.resolve();
  private unlockId: string | null = null;
  private locked = false;
  private unlockedAt = Date.now();
  expiresAt = this.unlockedAt + UNLOCK_DURATION;
  rememberError = '';
  private constructor(readonly cipher: VaultCipher, private readonly header: string, salt: string) {
    this.databaseName = `paca-vault-1-${salt}`;
  }
  static async unlock(password: string, create = false): Promise<Vault> {
    if (!navigator.locks) throw new Error('Password protection requires browser Web Locks support.');
    return navigator.locks.request('paca-vault-setup', async () => {
      let raw = localStorage.getItem(HEADER_KEY);
      if (create && raw !== null) throw new Error('A password was already created in another tab. Reload to unlock.');
      if (!create && raw === null) throw new Error('Saved password settings are missing. Reload to create a password.');
      let header: Header;
      if (create) {
        if (password.length < 12) throw new Error('Use at least 12 characters for your password.');
        const salt = crypto.getRandomValues(new Uint8Array(32)), cipher = await VaultCipher.derive(password, salt);
        header = { version: 1, salt: encode(salt), check: await cipher.seal('paca-vault-1', HEADER_KEY) };
        raw = JSON.stringify(header);
        localStorage.setItem(HEADER_KEY, raw);
        const vault = new Vault(cipher, raw, header.salt);
        await vault.remember(); return vault;
      }
      try {
        header = JSON.parse(raw!);
        if (header.version !== 1 || typeof header.salt !== 'string' || decode(header.salt).length !== 32) throw new Error();
      } catch { throw new Error('Saved password settings are damaged or incompatible. Stored data has not been changed.'); }
      const cipher = await VaultCipher.derive(password, decode(header.salt));
      const vault = await Vault.open(cipher, raw!, header);
      await vault.remember(); return vault;
    });
  }
  private static async open(cipher: VaultCipher, raw: string, header: Header): Promise<Vault> {
    if (await cipher.open(header.check, HEADER_KEY) !== 'paca-vault-1') throw new Error('Saved password settings are damaged.');
    const vault = new Vault(cipher, raw, header.salt);
    for (const name of ['credentials', 'watchlist', 'workspace', 'taxes', 'openrouter']) {
      const value = localStorage.getItem(PREFIX + name);
      if (value !== null) {
        let sealed: Sealed;
        try { sealed = JSON.parse(value); } catch { throw new Error('Encrypted preferences are damaged. Stored data has not been changed.'); }
        vault.values.set(name, await cipher.open(sealed, PREFIX + name));
      }
    }
    return vault;
  }
  private async remember(): Promise<void> {
    const id = crypto.randomUUID();
    try {
      // The marker also revokes existing tabs when a new unlock replaces them.
      localStorage.setItem(UNLOCK_MARKER, id); this.unlockId = id;
      await saveUnlock({ id, header: this.header, createdAt: this.unlockedAt, expiresAt: this.expiresAt, ...this.cipher.keys() });
    } catch {
      this.rememberError = 'This browser could not remember your unlock. You may need your password again after reopening.';
    }
  }
  static async resume(): Promise<Vault | null> {
    if (!navigator.locks) return null;
    return navigator.locks.request('paca-vault-setup', async () => {
      try {
        const raw = localStorage.getItem(HEADER_KEY), id = localStorage.getItem(UNLOCK_MARKER);
        if (!raw || !id) { await deleteUnlock(); return null; }
        const saved = await readUnlock(), now = Date.now();
        if (!saved || saved.id !== id || saved.header !== raw || !Number.isFinite(saved.createdAt)
          || !Number.isFinite(saved.expiresAt) || saved.createdAt > now
          // Existing 14-hour sessions retain their original deadline after upgrading.
          || ![UNLOCK_DURATION, 14 * 60 * 60 * 1000].includes(saved.expiresAt - saved.createdAt)
          || now >= saved.expiresAt) {
          localStorage.removeItem(UNLOCK_MARKER); await deleteUnlock(); return null;
        }
        const vault = await Vault.open(VaultCipher.restore(saved), raw, JSON.parse(raw));
        vault.unlockId = id; vault.unlockedAt = saved.createdAt; vault.expiresAt = saved.expiresAt;
        // Restoring a session never extends the original password deadline.
        vault.assertUnlocked(); return vault;
      } catch {
        localStorage.removeItem(UNLOCK_MARKER);
        await deleteUnlock().catch(() => {});
        return null;
      }
    });
  }
  isUnlocked(): boolean {
    try { return !this.locked && Date.now() >= this.unlockedAt && Date.now() < this.expiresAt
      && localStorage.getItem(HEADER_KEY) === this.header && (this.unlockId === null || localStorage.getItem(UNLOCK_MARKER) === this.unlockId); }
    catch { return false; }
  }
  assertUnlocked(): void { if (!this.isUnlocked()) throw new Error('Your workspace is locked. Enter your password again.'); }
  async lock(): Promise<void> {
    this.locked = true;
    // Revoke the marker before waiting for IndexedDB or another tab's setup.
    localStorage.removeItem(UNLOCK_MARKER);
    await navigator.locks.request('paca-vault-setup', async () => {
      localStorage.removeItem(UNLOCK_MARKER); await deleteUnlock().catch(() => {});
    });
  }
  get(name: string): unknown { return this.values.get(name); }
  set(name: string, value: unknown): Promise<void> {
    // Serialize writes, including Forget, so a late encryption cannot restore deleted keys.
    const task = this.pending.then(async () => {
      this.assertUnlocked();
      const sealed = value === undefined ? null : await this.cipher.seal(value, PREFIX + name);
      this.assertUnlocked();
      if (localStorage.getItem(HEADER_KEY) !== this.header) throw new Error('Password settings changed. Reload to unlock again.');
      if (sealed) localStorage.setItem(PREFIX + name, JSON.stringify(sealed)); else localStorage.removeItem(PREFIX + name);
      if (value === undefined) this.values.delete(name); else this.values.set(name, structuredClone(value));
    });
    this.pending = task.catch(() => {});
    return task;
  }
}
