import { openDB } from 'idb';

export const UNLOCK_DURATION = 3 * 24 * 60 * 60 * 1000;
export const UNLOCK_MARKER = 'paca.vault.1.unlock';

export interface RememberedUnlock {
  id: string;
  header: string;
  createdAt: number;
  expiresAt: number;
  encryption: CryptoKey;
  indexing: CryptoKey;
}

/** CryptoKey structured cloning keeps key material out of string storage. */
async function sessionDatabase() {
  let abandoned = false, rejectOpen!: (error: Error) => void;
  const unavailable = new Promise<never>((_resolve, reject) => { rejectOpen = reject; });
  const fail = () => { abandoned = true; rejectOpen(new Error('Saved unlock storage is unavailable.')); };
  const timeout = setTimeout(fail, 5000);
  const opening = Promise.resolve().then(() => openDB('paca-unlock-session-1', 1, {
    upgrade(db) { db.createObjectStore('session'); },
    blocked: fail,
    blocking() { void opening.then(db => db.close()); },
  }));
  void opening.then(db => { if (abandoned) db.close(); }).catch(() => {});
  try { return await Promise.race([opening, unavailable]); }
  finally { clearTimeout(timeout); }
}

export async function readUnlock(): Promise<RememberedUnlock | undefined> {
  const db = await sessionDatabase();
  try { return await db.get('session', 'current'); }
  finally { db.close(); }
}

export async function saveUnlock(value: RememberedUnlock): Promise<void> {
  const db = await sessionDatabase();
  try {
    const tx = db.transaction('session', 'readwrite', { durability: 'strict' });
    await Promise.all([tx.store.put(value, 'current'), tx.done]);
  } finally { db.close(); }
}

export async function deleteUnlock(): Promise<void> {
  const db = await sessionDatabase();
  try { await db.delete('session', 'current'); }
  finally { db.close(); }
}
