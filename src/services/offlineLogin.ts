// Signing in without internet, on a device where the person signed in before with their password.
// At sign-out their records are locked with a key made from that password; nothing readable is left behind,
// and the password itself is never kept. The database still decides everything once the internet is back.
import type { UserSession } from './api';

const DAYS = 30;
const ROUNDS = 600000;
const MEDIA = 100;
const SKIP = /^dc_(user_session|lock|last_activity|unsent_.*|theme.*)$/;
type Rec = Record<string, any>;

// ── small store on this device ──
let opening: Promise<IDBDatabase> | null = null;
const open = () => (opening ||= new Promise((res, rej) => {
  const r = indexedDB.open('dc-offline', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('kv'); };
  r.onsuccess = () => res(r.result);
  r.onerror = () => { opening = null; rej(r.error); };
}));
async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const store = (await open()).transaction('kv', mode).objectStore('kv');
  return new Promise((res, rej) => { const r = fn(store); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
const get = (k: string) => run<any>('readonly', s => s.get(k));
const put = (k: string, v: any) => run('readwrite', s => s.put(v, k));
const del = (k: string | IDBKeyRange) => run('readwrite', s => s.delete(k));
const under = (prefix: string) => IDBKeyRange.bound(prefix, prefix + '￿');
const clean = (email: string) => (email || '').toLowerCase().trim();

async function derive(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: ROUNDS }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function lock(key: CryptoKey, data: BufferSource) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data) };
}

/** Signed in with a password: the key is made now and kept, unreadable, until sign-out. */
export async function prepareOffline(email: string, password: string): Promise<void> {
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    await put('current', { email: clean(email), salt, key: await derive(password, salt) });
  } catch { /* this device then needs internet to sign in */ }
}

let sealing: Promise<void> = Promise.resolve();
/** Finished locking away what the last person left. */
export const sealed = () => sealing;

/** At sign-out. Reads what is here at once; locking it finishes in the background. */
export function sealForOffline(session: UserSession, offline: boolean): void {
  if (typeof indexedDB === 'undefined' || !session.backend) return;
  const bag: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!;
    // a member signing out without internet keeps their sign-in (locked), so their work can be sent later
    const signIn = offline && session.role === 'MEMBER' && /^sb-.*-auth-token$/.test(k);
    if ((k.startsWith('dc_') && !SKIP.test(k)) || signIn) bag[k] = localStorage.getItem(k) || '';
  }
  if (!bag.dc_db_state_v1) return; // nothing was loaded
  try { if (JSON.parse(bag.dc_db_state_v1).owner !== session.id) return; } catch { return; }
  const { token: _token, ...who } = session as Rec;
  sealing = (async () => {
    const cur = await get('current');
    if (!cur || cur.email !== clean(session.email)) return;
    await del('current');
    const main = await lock(cur.key, new TextEncoder().encode(JSON.stringify({ session: who, bag })));
    await del(under(`media|${session.id}|`));
    await put(`vault|${cur.email}`, { salt: cur.salt, uid: session.id, at: session.offlineSince || Date.now(), ...main });
    if (typeof caches === 'undefined') return;
    const c = await caches.open(`dc-media-${session.id}`);
    for (const r of (await c.keys()).slice(0, MEDIA)) {
      const blob = await (await c.match(r))?.blob();
      if (blob) await put(`media|${session.id}|${new URL(r.url).pathname}`, { type: blob.type, ...(await lock(cur.key, await blob.arrayBuffer())) });
    }
  })().catch(() => {});
}

/** No internet: opens this person's records on this device. */
export async function openOffline(email: string, password: string): Promise<UserSession> {
  await sealing;
  let v: any;
  try { v = await get(`vault|${clean(email)}`); } catch { /* none */ }
  if (!v) throw new Error('No internet. Sign in once with internet on this device first.');
  if (Date.now() - v.at > DAYS * 86400000) throw new Error('Connect to the internet to sign in.');
  const key = await derive(password, v.salt);
  let opened: { session: Rec; bag: Record<string, string> };
  try { opened = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: v.iv }, key, v.data))); }
  catch { throw new Error('Incorrect email or password.'); }
  const { database } = await import('./database');
  database.restoreLocal(v.uid, opened.bag);
  try {
    await put('current', { email: clean(email), salt: v.salt, key });
    const keys = await run<IDBValidKey[]>('readonly', s => s.getAllKeys(under(`media|${v.uid}|`)));
    if (typeof caches !== 'undefined') {
      const c = await caches.open(`dc-media-${v.uid}`);
      for (const k of keys) {
        const m = await get(String(k));
        const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: m.iv }, key, m.data);
        await c.put(String(k).slice(`media|${v.uid}|`.length), new Response(data, { headers: { 'Content-Type': m.type } }));
      }
    }
  } catch { /* photos come back with the internet */ }
  const kept = Object.keys(opened.bag).some(k => k.startsWith('sb-'));
  return { ...(opened.session as any), token: '', ...(kept ? {} : { offline: true }), offlineSince: v.at } as UserSession;
}

/** The account was closed or the password changed: it no longer opens here. */
export async function forgetOffline(match: { email?: string; uid?: string }): Promise<void> {
  try {
    const keys = await run<IDBValidKey[]>('readonly', s => s.getAllKeys(under('vault|')));
    for (const k of keys) {
      const v = await get(String(k));
      if ((match.email && k === `vault|${clean(match.email)}`) || (match.uid && v?.uid === match.uid)) {
        await del(String(k));
        await del(under(`media|${v.uid}|`));
      }
    }
    await del('current');
  } catch { /* nothing kept */ }
}
