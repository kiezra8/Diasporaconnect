// Diaspora Connect — one shared database (Supabase Postgres), with a copy kept in this browser.
//
// Every record is saved twice: in this browser (instant, works without internet) and in Supabase.
// Changes made by anyone else arrive through Supabase Realtime and update the open page at once,
// so e.g. a deposit approved by the Admin shows on the member's page immediately.

import { getSession, setSession, clearSession } from './api';
import { supabase, accessToken } from './supabase';
import { API_BASE_URL } from './api';
import { forgetMedia } from './mediaStore';
import { SaccoFarmStore, STORAGE_KEYS, SmsMessage } from './saccoFarmStore';

type Row = Record<string, any>;
interface TableCfg {
  key: string;                 // browser storage key
  table: string;               // Supabase table
  idOf: (r: Row) => string | undefined;
  order: 'asc' | 'desc';       // how the app orders the list (new items appended or put first)
  appendOnly?: boolean;        // never updated or deleted (audit trail)
  limit?: number;              // only the newest N are kept in the browser
  clean?: (r: Row) => Row;
}

const byId = (r: Row) => (r && (r.id ?? r.memberId)) || undefined;
const TABLES: TableCfg[] = [
  { key: STORAGE_KEYS.MEMBERS, table: 'members', idOf: byId, order: 'asc' },
  { key: 'dc_member_registrations', table: 'member_applications', idOf: r => r?.id, order: 'desc', clean: ({ password, ...r }) => r },
  { key: STORAGE_KEYS.PAYMENT_REQUESTS, table: 'payment_requests', idOf: r => r?.id, order: 'desc' },
  { key: STORAGE_KEYS.CHAT, table: 'chat_messages', idOf: r => r?.id, order: 'desc', appendOnly: true, limit: 2000 },
  { key: STORAGE_KEYS.SHARE_CONVERSIONS, table: 'share_conversions', idOf: r => r?.id, order: 'desc' },
  { key: STORAGE_KEYS.LOANS, table: 'loans', idOf: r => r?.id, order: 'desc' },
  { key: STORAGE_KEYS.TRANSACTIONS, table: 'transactions', idOf: r => r?.id, order: 'desc' },
  { key: STORAGE_KEYS.INVESTORS, table: 'investors', idOf: r => r?.id, order: 'asc' },
  { key: STORAGE_KEYS.DIVIDENDS, table: 'dividends', idOf: r => r?.id, order: 'desc' },
  { key: STORAGE_KEYS.PERIODS, table: 'period_closes', idOf: r => r?.month, order: 'desc' },
  { key: STORAGE_KEYS.SMS_LOG, table: 'sms_messages', idOf: r => r?.id, order: 'desc', limit: 2000 },
  { key: STORAGE_KEYS.AUDIT, table: 'audit_log', idOf: r => r?.id, order: 'desc', appendOnly: true, limit: 5000 },
  { key: STORAGE_KEYS.STAFF, table: 'staff', idOf: r => r?.id, order: 'asc' },
  { key: STORAGE_KEYS.TASKS, table: 'task_assignments', idOf: r => r?.taskId, order: 'asc' },
  { key: STORAGE_KEYS.CATTLE, table: 'cattle', idOf: r => r?.id, order: 'desc' },
  { key: STORAGE_KEYS.MILK, table: 'milk_logs', idOf: r => r?.id, order: 'desc' },
  { key: STORAGE_KEYS.COW_MILK, table: 'cow_milk_records', idOf: r => r?.id, order: 'desc' },
  { key: STORAGE_KEYS.HEALTH, table: 'health_records', idOf: r => r?.id, order: 'desc' },
  { key: STORAGE_KEYS.BREEDING, table: 'breeding_records', idOf: r => r?.id, order: 'desc' },
  { key: STORAGE_KEYS.FEEDS, table: 'feed_inventory', idOf: r => r?.id, order: 'desc' },
];
// single values kept in app_settings
const SETTINGS: Record<string, string> = {
  [STORAGE_KEYS.SHARE_PAR]: 'share_par_value',
  [STORAGE_KEYS.MILK_PRICE]: 'milk_price',
  [STORAGE_KEYS.LOAN_RATE]: 'loan_interest_rate',
  [STORAGE_KEYS.WITHDRAW_PCT]: 'withdrawable_percent',
  [STORAGE_KEYS.SMS_SETTINGS]: 'sms_settings',
  [STORAGE_KEYS.LAST_MEMBER_NO]: 'last_member_no', // kept by the database
};
const BY_KEY = new Map(TABLES.map(t => [t.key, t]));
const BY_TABLE = new Map(TABLES.map(t => [t.table, t]));
const SETTING_KEY_BY_NAME = new Map(Object.entries(SETTINGS).map(([k, v]) => [v, k]));
const WRITER_ROLES = ['ADMIN', 'ACCOUNTANT', 'SECRETARY', 'FARM_WORKER'];
// The only lists a member's portal uses; members never download the rest
const MEMBER_KEYS = new Set<string>([
  STORAGE_KEYS.MEMBERS, STORAGE_KEYS.TRANSACTIONS, STORAGE_KEYS.PAYMENT_REQUESTS,
  STORAGE_KEYS.SHARE_CONVERSIONS, STORAGE_KEYS.CHAT, STORAGE_KEYS.LOANS,
]);
const isHidden = (cfg: TableCfg) => role === 'MEMBER' && !MEMBER_KEYS.has(cfg.key);

// ── helpers ─────────────────────────────────────────────────────────────────
const stable = (v: any): string => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  return `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
};
const hashOf = (v: any): string => {
  const s = stable(v);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36) + s.length.toString(36);
};

// Writes coming from this module go straight to storage without being sent back to the server
const rawSetItem = Storage.prototype.setItem;
let applying = false;
const writeLocal = (key: string, value: unknown) => {
  applying = true;
  try { rawSetItem.call(localStorage, key, JSON.stringify(value)); } finally { applying = false; }
};
const readLocal = (key: string): any => {
  try { const raw = localStorage.getItem(key); return raw === null ? undefined : JSON.parse(raw); } catch { return undefined; }
};

// What was last saved to / received from the server, per record (survives page reloads)
const META_KEY = 'dc_db_state_v1';
interface Meta { owner: string; rows: Record<string, Record<string, string>>; settings: Record<string, string> }
let meta: Meta = { owner: '', rows: {}, settings: {} };
const loadMeta = () => { meta = readLocal(META_KEY) || { owner: '', rows: {}, settings: {} }; };
const saveMeta = () => writeLocal(META_KEY, meta);

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
const announce = () => {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; window.dispatchEvent(new Event('dc_storage_update')); }, 60);
};

// ── state ───────────────────────────────────────────────────────────────────
let active = false;
let connected = false;
let role = '';
let memberId = '';
let channel: ReturnType<typeof supabase.channel> | null = null;
const ready = new Set<string>();              // keys loaded from the server for this user
const pushTimers: Record<string, ReturnType<typeof setTimeout>> = {};
const running: Record<string, Promise<void> | undefined> = {};
const again = new Set<string>();
let retryTimer: ReturnType<typeof setInterval> | null = null;

// Refused by the database's access rules or business rules (not a network problem)
const isDenied = (err: any) => {
  const refused = err && (['42501', 'PGRST301', 'P0001', '23514', '22P02'].includes(err.code)
    || /row-level security|permission denied/i.test(err.message || ''));
  if (refused) {
    const msg = err.code === 'P0001' ? err.message : 'You are not allowed to make this change.';
    window.dispatchEvent(new CustomEvent('dc_db_rejected', { detail: { message: msg } }));
  }
  return refused;
};

// ── reading from the server ─────────────────────────────────────────────────
async function fetchRows(cfg: TableCfg): Promise<Row[]> {
  const out: Row[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const take = cfg.limit ? Math.min(page, cfg.limit - out.length) : page;
    if (take <= 0) break;
    // newest first for capped lists, otherwise in the app's own order
    const asc = cfg.limit ? false : cfg.order === 'asc';
    const { data, error } = await supabase.from(cfg.table).select('id,data').order('seq', { ascending: asc }).range(from, from + take - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < take) break;
  }
  if (cfg.limit && cfg.order === 'asc') out.reverse();
  return out.map(r => r.data);
}

/** Replace this browser's copy of a list with the server's, keeping local changes not yet saved. */
async function pullTable(cfg: TableCfg, keepLocalChanges: boolean, prefetched?: Row[]) {
  if (isHidden(cfg)) return;
  const remote = prefetched ?? await fetchRows(cfg);
  const local: Row[] = Array.isArray(readLocal(cfg.key)) ? readLocal(cfg.key) : [];
  const known = meta.rows[cfg.key] || {};
  const nextMeta: Record<string, string> = {};
  const remoteIds = new Set<string>();
  remote.forEach(r => { const id = cfg.idOf(r); if (id) { remoteIds.add(id); nextMeta[id] = hashOf(r); } });

  let merged: Row[] = remote;
  if (keepLocalChanges) {
    const pending = new Map<string, Row>();
    local.forEach(r => { const id = cfg.idOf(r); if (id && known[id] !== hashOf(r)) pending.set(id, r); });
    merged = remote.map(r => pending.get(cfg.idOf(r)!) ?? r);
    const fresh = [...pending.entries()].filter(([id]) => !remoteIds.has(id) && !(id in known)).map(([, r]) => r);
    merged = cfg.order === 'desc' ? [...fresh, ...merged] : [...merged, ...fresh];
    pending.forEach((_, id) => { if (id in known) nextMeta[id] = known[id]; else delete nextMeta[id]; });
  }
  local.filter(r => !cfg.idOf(r)).forEach(r => merged.push(r)); // records without an id stay local
  meta.rows[cfg.key] = nextMeta;
  if (stable(merged) !== stable(local)) { writeLocal(cfg.key, merged); announce(); }
  saveMeta();
}

async function pullSettings() {
  const { data, error } = await supabase.from('app_settings').select('key,value');
  if (error) throw error;
  const found = new Set<string>();
  (data || []).forEach(r => {
    const key = SETTING_KEY_BY_NAME.get(r.key);
    if (!key) return;
    found.add(key);
    meta.settings[key] = hashOf(r.value);
    if (stable(readLocal(key)) !== stable(r.value)) { writeLocal(key, r.value); announce(); }
  });
  return found;
}

// ── saving to the server ────────────────────────────────────────────────────
function onLocalWrite(key: string) {
  if (!active || applying) return;
  if (!BY_KEY.has(key) && !(key in SETTINGS)) return;
  clearTimeout(pushTimers[key]);
  pushTimers[key] = setTimeout(() => { schedulePush(key); }, 250);
}

function schedulePush(key: string): Promise<void> {
  if (running[key]) { again.add(key); return running[key]!; }
  const p = (async () => {
    try { await pushKey(key); } finally {
      running[key] = undefined;
      if (again.delete(key)) schedulePush(key);
    }
  })();
  running[key] = p;
  return p;
}

async function pushKey(key: string) {
  if (!active || !ready.has(key)) return;
  // no internet, or the sign-in could not be renewed yet: kept on this device and sent later
  if (typeof navigator !== 'undefined' && navigator.onLine === false) { connected = false; return; }
  const { data: auth } = await supabase.auth.getSession();
  if (!auth.session) { connected = false; return; }
  if (key in SETTINGS) return pushSetting(key);
  const cfg = BY_KEY.get(key)!;
  const list: Row[] = Array.isArray(readLocal(key)) ? readLocal(key) : [];
  const known = (meta.rows[key] ||= {});
  const seen = new Set<string>();
  const changed: { id: string; data: Row; h: string }[] = [];
  for (const r of list) {
    const id = cfg.idOf(r);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const h = hashOf(r);
    if (known[id] !== h) changed.push({ id, data: cfg.clean ? cfg.clean(r) : r, h });
  }
  let removed = cfg.appendOnly || cfg.limit ? [] : Object.keys(known).filter(id => !seen.has(id));
  // safety: a list that suddenly lost most of its records is reloaded instead of wiped on the server
  const knownCount = Object.keys(known).length;
  if (removed.length > 10 && removed.length > knownCount / 2) { removed = []; await pullTable(cfg, false).catch(() => {}); return; }
  if (!changed.length && !removed.length) return;
  if (cfg.order === 'desc') changed.reverse(); // oldest first so the server numbering follows creation order

  const writer = WRITER_ROLES.includes(role);
  let denied = false;
  try {
    // Changes to existing records are plain updates and new records plain inserts. (Never "insert or
    // update": the database would check the rules for NEW records first and refuse approvals.)
    const refused = () => { denied = true; isDenied({ code: '42501' }); };
    const saveOne = async (c: { id: string; data: Row; h: string }) => {
      const { data, error } = await supabase.from(cfg.table).update({ data: c.data }).eq('id', c.id).select('id');
      if (error) { if (isDenied(error)) { denied = true; return; } throw error; }
      if (!data?.length) { refused(); return; } // the access rules hid it, or it was deleted by someone else
      known[c.id] = c.h;
    };
    const fresh = changed.filter(c => cfg.appendOnly || !(c.id in known));
    for (let i = 0; i < fresh.length; i += 100) {
      const chunk = fresh.slice(i, i + 100);
      const rows = chunk.map(c => ({ id: c.id, data: c.data }));
      const { error } = cfg.appendOnly
        ? await supabase.from(cfg.table).upsert(rows, { onConflict: 'id', ignoreDuplicates: true })
        : await supabase.from(cfg.table).insert(rows);
      if (error?.code === '23505' && !cfg.appendOnly) {
        // some of them already exist: one by one
        for (const c of chunk) {
          const one = await supabase.from(cfg.table).insert({ id: c.id, data: c.data });
          if (!one.error) known[c.id] = c.h;
          else if (one.error.code === '23505') {
            // the number is already taken. Saved earlier by this device (the answer was lost)? Then nothing to do.
            const { data: there } = await supabase.from(cfg.table).select('data').eq('id', c.id).maybeSingle();
            const same = there?.data && stable(pick(there.data, c.data)) === stable(c.data);
            if (same) known[c.id] = c.h;
            // a member added without internet got a number someone else used meanwhile: give a new one
            else if (cfg.table === 'members' && writer) await renumberMember(c.id);
            else denied = true;
          }
          else if (isDenied(one.error)) denied = true;
          else throw one.error;
        }
        continue;
      }
      if (error) { if (isDenied(error)) { denied = true; break; } throw error; }
      chunk.forEach(c => { known[c.id] = c.h; });
    }
    if (!cfg.appendOnly) await mapLimit(changed.filter(c => c.id in known && known[c.id] !== c.h), 6, saveOne);
    if (!denied && removed.length) {
      for (let i = 0; i < removed.length; i += 100) {
        const ids = removed.slice(i, i + 100);
        const { data, error } = await supabase.from(cfg.table).delete().in('id', ids).select('id');
        if (error) { if (isDenied(error)) { denied = true; break; } throw error; }
        if ((data || []).length < ids.length) { refused(); break; }
        ids.forEach(id => { delete known[id]; });
      }
    }
    connected = true;
  } catch {
    connected = false; // no internet — kept in this browser and sent when back online
  }
  saveMeta();
  // not allowed (e.g. a Board member editing): put back what the database has
  if (denied) await pullTable(cfg, false).catch(() => {});
}

/** The fields of `full` that `part` has (the database adds some of its own). */
const pick = (full: Row, part: Row): Row => Object.fromEntries(Object.keys(part).map(k => [k, full[k]]));

async function renumberMember(oldId: string) {
  const { data: no, error } = await supabase.rpc('reserve_member_no');
  if (error || !no) throw error || new Error('no number');
  const list: Row[] = readLocal(STORAGE_KEYS.MEMBERS) || [];
  writeLocal(STORAGE_KEYS.MEMBERS, list.map(m => (m.id === oldId ? { ...m, id: no, memberId: no } : m)));
  // money entered for this person, not sent yet, follows the new number
  const sent = meta.rows[STORAGE_KEYS.TRANSACTIONS] || {};
  const txs: Row[] = readLocal(STORAGE_KEYS.TRANSACTIONS) || [];
  const moved = (v: any) => (typeof v === 'string' ? v.split(oldId).join(no) : v);
  writeLocal(STORAGE_KEYS.TRANSACTIONS, txs.map(t => (t.memberId === oldId && !(t.id in sent) ? { ...t, memberId: no, category: moved(t.category), description: moved(t.description) } : t)));
  again.add(STORAGE_KEYS.MEMBERS); // send it under its new number, and fetch the record that owns the old one
  setTimeout(() => { pullTable(BY_KEY.get(STORAGE_KEYS.MEMBERS)!, true).catch(() => {}); }, 1500);
  announce();
}

async function pushSetting(key: string) {
  if (key === STORAGE_KEYS.LAST_MEMBER_NO) return;
  const value = readLocal(key);
  if (value === undefined) return;
  const h = hashOf(value);
  if (meta.settings[key] === h) return;
  try {
    const { error } = await supabase.from('app_settings').upsert({ key: SETTINGS[key], value }, { onConflict: 'key' });
    if (error) {
      if (isDenied(error)) await pullSettings().catch(() => {});
      else throw error;
    } else meta.settings[key] = h;
    connected = true;
  } catch { connected = false; }
  saveMeta();
}

// ── changes made by others (Supabase Realtime) ──────────────────────────────
async function onRemoteChange(payload: any) {
  const table: string = payload.table;
  if (table === 'app_settings') {
    const rec = payload.new && Object.keys(payload.new).length ? payload.new : null;
    const key = rec && SETTING_KEY_BY_NAME.get(rec.key);
    if (!key) return;
    meta.settings[key] = hashOf(rec.value);
    if (stable(readLocal(key)) !== stable(rec.value)) { writeLocal(key, rec.value); announce(); }
    saveMeta();
    return;
  }
  const cfg = BY_TABLE.get(table);
  if (!cfg || !ready.has(cfg.key)) return;
  const known = (meta.rows[cfg.key] ||= {});
  const list: Row[] = Array.isArray(readLocal(cfg.key)) ? readLocal(cfg.key) : [];

  if (payload.eventType === 'DELETE') {
    const id = payload.old?.id;
    if (!id) return;
    const next = list.filter(r => cfg.idOf(r) !== id);
    delete known[id];
    if (next.length !== list.length) { writeLocal(cfg.key, next); announce(); }
    saveMeta();
    return;
  }

  const id: string = payload.new?.id;
  if (!id) return;
  let data = payload.new?.data;
  if (data === undefined) {
    // very large records (e.g. photos) arrive without their body — fetch it
    const { data: row } = await supabase.from(cfg.table).select('data').eq('id', id).maybeSingle();
    data = row?.data;
    if (data === undefined) return;
  }
  const idx = list.findIndex(r => cfg.idOf(r) === id);
  if (idx >= 0 && known[id] !== hashOf(list[idx])) return; // edited here and not saved yet — ours goes up next
  const h = hashOf(data);
  known[id] = h;
  if (idx >= 0) {
    if (hashOf(list[idx]) === h) { saveMeta(); return; }
    list[idx] = data;
  } else if (cfg.order === 'desc') list.unshift(data);
  else list.push(data);
  writeLocal(cfg.key, cfg.limit ? list.slice(0, cfg.limit) : list);
  saveMeta();
  announce();
}

let missed = false;
let lastCatchUp = Date.now();
/** Fetches the newest records (a member's own few lists, or everything for staff). */
function catchUp(everyMs: number) {
  if (!active || returning || navigator.onLine === false || Date.now() - lastCatchUp < everyMs) return;
  lastCatchUp = Date.now();
  setTimeout(() => comeBack(false), Math.random() * 2000);
}

function subscribe() {
  if (channel) { const old = channel; channel = null; supabase.removeChannel(old); }
  let ch = supabase.channel(`dc-database-${memberId || 'staff'}`);
  if (role === 'MEMBER' && memberId) {
    // a member listens only to changes to their own records (keeps the system fast with thousands online)
    for (const cfg of TABLES) {
      if (isHidden(cfg)) continue;
      ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: cfg.table, filter: `member_id=eq.${memberId}` },
        payload => { onRemoteChange(payload).catch(() => {}); });
    }
    ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: 'app_settings' }, payload => { onRemoteChange(payload).catch(() => {}); });
  } else {
    ch = ch.on('postgres_changes', { event: '*', schema: 'public' }, payload => { onRemoteChange(payload).catch(() => {}); });
  }
  const mine = ch;
  channel = ch.subscribe(status => {
    if (channel && channel !== mine) return; // an older connection closing
    // the live connection dropped and came back: fetch whatever was missed
    if (status === 'SUBSCRIBED') { connected = true; if (missed) { missed = false; catchUp(0); } }
    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') { connected = false; missed = true; }
  });
}

// Runs at most `limit` requests at a time
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

// ── start / stop ────────────────────────────────────────────────────────────
// Work not sent yet when someone else signs in on this device is put aside and returns with its owner
const UNSENT = 'dc_unsent_';
function keepUnsent() {
  if (!meta.owner) return;
  const bag: Record<string, Row[]> = {};
  for (const cfg of TABLES) {
    const known = meta.rows[cfg.key] || {};
    const list = readLocal(cfg.key);
    const mine = Array.isArray(list) ? list.filter((r: Row) => { const id = cfg.idOf(r); return id && known[id] !== hashOf(r); }) : [];
    if (mine.length) bag[cfg.key] = mine;
  }
  if (!Object.keys(bag).length) return;
  try { writeLocal(UNSENT + meta.owner, { rows: bag }); } catch { /* device is full */ }
}
/** Puts this person's put-aside work back into a list that was just loaded. */
function restoreUnsent(uid: string, cfg: TableCfg) {
  const mine: Row[] | undefined = readLocal(UNSENT + uid)?.rows?.[cfg.key];
  if (!mine?.length) return;
  const list: Row[] = readLocal(cfg.key) || [];
  for (const row of mine) {
    const i = list.findIndex(x => cfg.idOf(x) === cfg.idOf(row));
    if (i >= 0) list[i] = row; else if (cfg.order === 'desc') list.unshift(row); else list.push(row);
  }
  writeLocal(cfg.key, list);
  announce();
}

async function loadEverything(uid: string) {
  const sameUser = meta.owner === uid;
  if (!sameUser) {
    keepUnsent();
    forgetMedia(uid);
    meta = { owner: uid, rows: {}, settings: {} };
  }

  // settings
  const foundSettings = await pullSettings();
  for (const key of Object.keys(SETTINGS)) {
    ready.add(key);
    if (!foundSettings.has(key) && role === 'ADMIN' && readLocal(key) !== undefined) await pushSetting(key);
  }

  // lists this user never sees (members): nothing to download
  for (const cfg of TABLES.filter(isHidden)) {
    ready.add(cfg.key);
    meta.rows[cfg.key] ||= {};
    if (!cfg.appendOnly || !sameUser) writeLocal(cfg.key, []); // nothing from a previous user stays on this device
    else await schedulePush(cfg.key); // a member's own audit entries are still sent
  }
  const visible = TABLES.filter(cfg => !isHidden(cfg));

  // returning device: send what was changed here while away, then download everything in parallel
  for (const cfg of visible) {
    if (sameUser && cfg.key in meta.rows) { ready.add(cfg.key); await schedulePush(cfg.key); }
  }
  const remotes = await mapLimit(visible, 6, cfg => fetchRows(cfg));

  for (let vi = 0; vi < visible.length; vi++) {
    const cfg = visible[vi];
    const firstTime = !sameUser || !(cfg.key in meta.rows);
    if (firstTime) {
      const remote = remotes[vi];
      const local: Row[] = Array.isArray(readLocal(cfg.key)) ? readLocal(cfg.key) : [];
      if (!remote.length && role === 'ADMIN' && local.length) {
        // empty database: the Admin's records become the starting data
        meta.rows[cfg.key] = {};
        ready.add(cfg.key);
        await schedulePush(cfg.key);
        continue;
      }
      meta.rows[cfg.key] = {};
      ready.add(cfg.key);
      const nextMeta: Record<string, string> = {};
      remote.forEach(r => { const id = cfg.idOf(r); if (id) nextMeta[id] = hashOf(r); });
      meta.rows[cfg.key] = nextMeta;
      if (stable(remote) !== stable(local)) { writeLocal(cfg.key, remote); announce(); }
      saveMeta();
      if (!sameUser) { restoreUnsent(uid, cfg); await schedulePush(cfg.key); }
    } else {
      await pullTable(cfg, true, remotes[vi]);
    }
  }
  if (!sameUser) localStorage.removeItem(UNSENT + uid);
  saveMeta();
}

async function flushAll() {
  for (const key of [...ready]) await schedulePush(key);
}

let needsReload = false;
let returning = false;
/** Internet is back: renew the sign-in, send what was done here, then fetch what others did. */
async function comeBack(reconnect = true) {
  if (!active || returning) return;
  returning = true;
  try {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return;
    await flushAll();
    await pullSettings();
    await mapLimit(TABLES.filter(t => !isHidden(t)), 4, t => pullTable(t, true));
    if (reconnect) subscribe();
    needsReload = false;
    connected = true;
    database.flushSms();
  } catch { /* tried again in 30 seconds */ } finally { returning = false; }
}

/** Supabase keeps the sign-in here; it is still there when it only could not be renewed without internet. */
export function savedSignIn(): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || '';
      if (/^sb-.*-auth-token$/.test(k) && localStorage.getItem(k)) return true;
    }
  } catch { /* ignore */ }
  return false;
}

export const database = {
  isConnected: () => active && connected,
  enabled: () => active,

  /** Called after sign-in and on page load. */
  async start() {
    const s: any = getSession();
    const { data } = await supabase.auth.getSession();
    let uid = data.session?.user?.id;
    // opened without internet: work from this device's copy, for the person it belongs to
    if (!uid && s?.backend && (s.offline || savedSignIn())) { loadMeta(); if (meta.owner === s.id) uid = s.id; }
    if (!s?.backend || !uid) { database.stop(); return; }
    const offline = !data.session;
    if (active && meta.owner === uid) { if (!offline && needsReload) comeBack(); return; }

    // The role saved in this browser could have been edited; the database's record is the truth
    const { data: profile, error: profileError } = offline ? { data: null, error: { message: 'no internet' } as any } : await supabase.from('profiles').select('role, member_id, active, full_name, email').eq('id', uid).maybeSingle();
    if (!profileError) {
      if (!profile || !profile.active || (profile.role === 'MEMBER' && !profile.member_id)) { clearSession(!!profile && !profile.active); return; }
      // staff sessions must have passed two-step login; members' too once they turned it on
      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.currentLevel !== 'aal2' && (profile.role !== 'MEMBER' || aal?.nextLevel === 'aal2')) { clearSession(); return; }
      if (profile.role !== s.role || (profile.member_id || undefined) !== (s.memberNumber || undefined)) {
        setSession({ ...s, role: profile.role, memberNumber: profile.member_id || undefined });
        window.location.reload();
        return;
      }
    }

    active = true;
    role = s.role;
    memberId = role === 'MEMBER' ? (s.memberNumber || '') : '';
    ready.clear();
    loadMeta();
    const mine = meta.owner === uid;
    try {
      if (offline) throw new Error('no internet');
      await loadEverything(uid);
      connected = true;
    } catch {
      connected = false;
      if (mine) {
        TABLES.forEach(t => ready.add(t.key));
        Object.keys(SETTINGS).forEach(k => ready.add(k));
      } else {
        // first sign-in on this device and the internet dropped: nothing is sent until everything has loaded
        active = false;
        ready.clear();
        setTimeout(() => { database.start(); }, 10000);
        return;
      }
    }
    needsReload = !connected;
    subscribe();
    database.flushSms();
    if (!retryTimer) {
      retryTimer = setInterval(() => { if (active && navigator.onLine !== false) { if (needsReload) comeBack(); else flushAll(); } }, 30000);
      // the internet is back: wait a random few seconds so thousands of devices don't reload at the same moment
      window.addEventListener('online', () => setTimeout(() => comeBack(), Math.random() * 8000));
      // the app is opened again after being in the background (phones pause it)
      document.addEventListener('visibilitychange', () => { if (!document.hidden) catchUp(role === 'MEMBER' ? 20000 : 120000); });
      window.addEventListener('dc_sms_queued', (e: any) => { if (active) sendSms(e.detail); });
    }
  },

  stop() {
    active = false;
    connected = false;
    ready.clear();
    if (channel) { supabase.removeChannel(channel); channel = null; }
  },

  /** Signed in without internet: puts this person's locked copy back. */
  restoreLocal(uid: string, bag: Record<string, string>) {
    loadMeta();
    const here = meta.owner === uid; // newer work of the same person was left here
    if (!here) {
      if (meta.owner) keepUnsent();
      for (const t of TABLES) localStorage.removeItem(t.key);
    }
    for (const [k, v] of Object.entries(bag)) if (!here || k.startsWith('sb-')) rawSetItem.call(localStorage, k, v);
    loadMeta();
    if (!here) { TABLES.forEach(t => restoreUnsent(uid, t)); localStorage.removeItem(UNSENT + uid); }
  },

  /**
   * After sign-out: remove the SACCO records kept in this browser so the next person using
   * this computer cannot see them. Changes not yet saved to the database are kept.
   */
  forgetLocalData(): boolean {
    forgetMedia();
    loadMeta();
    if (!meta.owner) return false;
    for (const cfg of TABLES) {
      if (cfg.key === STORAGE_KEYS.AUDIT) continue;
      const list = readLocal(cfg.key);
      const known = meta.rows[cfg.key] || {};
      if (Array.isArray(list) && list.some(r => { const id = cfg.idOf(r); return id && known[id] !== hashOf(r); })) return false;
    }
    [...TABLES.map(t => t.key), ...Object.keys(SETTINGS), 'dc_member_photos', 'dc_kin_cache', META_KEY].forEach(k => localStorage.removeItem(k));
    meta = { owner: '', rows: {}, settings: {} };
    return true;
  },

  /** The database checks the order, credits the member and posts the ledger in one step. */
  rowsOf: (table: string): Row[] => { const cfg = BY_TABLE.get(table); const l = cfg && readLocal(cfg.key); return Array.isArray(l) ? l : []; },
  /** Admin edits or deletes one record; the database saves it together with the reason. */
  async adminChange(table: string, id: string, action: 'edit' | 'delete', patch: Row, reason: string): Promise<{ success: boolean; msg: string }> {
    if (!active) return { success: false, msg: 'This needs an internet connection.' };
    try {
      await flushAll();
      const { data, error } = await supabase.rpc('admin_change', { p_table: table, p_id: id, p_action: action, p_patch: patch, p_reason: reason });
      if (error) return { success: false, msg: error.code === 'PGRST202' ? 'Run the latest supabase/schema.sql in Supabase first.' : error.message };
      for (const k of new Set([BY_TABLE.get(table)!.key, ...(table === 'members' ? [STORAGE_KEYS.TRANSACTIONS] : table === 'transactions' ? [STORAGE_KEYS.MEMBERS, STORAGE_KEYS.LOANS] : []), STORAGE_KEYS.AUDIT])) await pullTable(BY_KEY.get(k)!, true).catch(() => {});
      announce();
      return { success: true, msg: String(data || 'Saved.') };
    } catch { return { success: false, msg: 'No internet. Nothing was changed.' }; }
  },
  /** Admin: what was deleted, newest first. */
  async binList(): Promise<{ id: number; tbl: string; row_id: string; data: Row; reason: string | null; deleted_at: string }[]> {
    const { data, error } = await supabase.from('deleted_records').select('id,tbl,row_id,data,reason,deleted_at').order('id', { ascending: false }).limit(500);
    if (error) throw new Error(error.code === '42P01' || error.code === 'PGRST205' ? 'Run the latest supabase/schema.sql in Supabase first.' : error.message);
    return data || [];
  },
  /** Admin: puts a deleted record back, or deletes it for good. */
  async binAction(id: number, table: string, restore: boolean, reason: string): Promise<{ success: boolean; msg: string }> {
    if (!active) return { success: false, msg: 'This needs an internet connection.' };
    try {
      const { data, error } = await supabase.rpc(restore ? 'restore_deleted' : 'purge_deleted', { p_id: id, p_reason: reason });
      if (error) return { success: false, msg: error.code === 'PGRST202' ? 'Run the latest supabase/schema.sql in Supabase first.' : error.message };
      if (restore) {
        const keys = [BY_TABLE.get(table)?.key, ...(table === 'transactions' ? [STORAGE_KEYS.MEMBERS, STORAGE_KEYS.LOANS] : table === 'members' ? [STORAGE_KEYS.TRANSACTIONS] : []), STORAGE_KEYS.AUDIT];
        for (const k of keys) if (k && BY_KEY.get(k)) await pullTable(BY_KEY.get(k)!, true).catch(() => {});
        announce();
      }
      return { success: true, msg: String(data) };
    } catch { return { success: false, msg: 'No internet. Nothing was changed.' }; }
  },
  /** null = not added yet. */
  async nextOfKin(owner: string): Promise<Row | null> {
    const { data, error } = await supabase.from('next_of_kin').select('data').eq('owner', owner).maybeSingle();
    if (error) throw error;
    return data?.data || null;
  },
  async saveNextOfKin(owner: string, kin: object, reason: string): Promise<{ success: boolean; msg: string }> {
    if (!active) return { success: false, msg: 'This needs an internet connection.' };
    try {
      await flushAll();
      const { error } = await supabase.rpc('save_next_of_kin', { p_owner: owner, p_data: kin, p_reason: reason });
      if (error) return { success: false, msg: error.code === 'PGRST202' ? 'Run the latest supabase/schema.sql in Supabase first.' : error.message };
      return { success: true, msg: 'Next of kin saved.' };
    } catch { return { success: false, msg: 'No internet. The next of kin was not saved.' }; }
  },
  /** Admin: the member record and the login are made in one step. */
  async approveApplication(id: string, reason: string): Promise<{ success: boolean; msg: string }> {
    if (!active) return { success: false, msg: 'This needs an internet connection.' };
    try {
      await flushAll();
      const { data, error } = await supabase.rpc('approve_application', { p_id: id, p_reason: reason });
      if (error) return { success: false, msg: error.code === 'PGRST202' ? 'Run the latest supabase/schema.sql in Supabase first.' : error.message };
      for (const k of ['dc_member_registrations', STORAGE_KEYS.MEMBERS, STORAGE_KEYS.AUDIT]) await pullTable(BY_KEY.get(k)!, true).catch(() => {});
      announce();
      return { success: true, msg: String(data) };
    } catch { return { success: false, msg: 'No internet. Nothing was approved.' }; }
  },
  /** Admin or Secretary: monthly savings, shares, admin fee. */
  async setMemberMoney(memberNo: string, patch: Record<string, number>, reason: string): Promise<{ success: boolean; msg: string }> {
    if (!active) return { success: false, msg: 'This needs an internet connection.' };
    try {
      await flushAll();
      const { data, error } = await supabase.rpc('set_member_money', { p_member_id: memberNo, p_patch: patch, p_reason: reason });
      if (error) return { success: false, msg: error.code === 'PGRST202' ? 'Run the latest supabase/schema.sql in Supabase first.' : error.message };
      for (const k of [STORAGE_KEYS.MEMBERS, STORAGE_KEYS.TRANSACTIONS, STORAGE_KEYS.AUDIT]) await pullTable(BY_KEY.get(k)!, true).catch(() => {});
      announce();
      return { success: true, msg: String(data || 'Saved.') };
    } catch { return { success: false, msg: 'No internet. Nothing was changed.' }; }
  },
  // a loan payment has its own step in the database, so it can never be posted without changing the loan
  approvePayment: (id: string) => SaccoFarmStore.getPaymentRequests().find(r => r.id === id)?.purpose === 'loan'
    ? approveRpc('approve_loan_payment', id, [STORAGE_KEYS.PAYMENT_REQUESTS, STORAGE_KEYS.LOANS, STORAGE_KEYS.TRANSACTIONS])
    : approveRpc('approve_payment', id, [STORAGE_KEYS.PAYMENT_REQUESTS, STORAGE_KEYS.MEMBERS, STORAGE_KEYS.TRANSACTIONS]),
  /** Member: apply for a loan. The database gives it its number and posts it in the chat. */
  applyForLoan: (a: { amount: number; months: number; purpose: string; collateral: string; guarantor: string }) =>
    approveRpc('apply_for_loan', '', [STORAGE_KEYS.LOANS, STORAGE_KEYS.CHAT],
      { p_amount: a.amount, p_months: a.months, p_purpose: a.purpose, p_collateral: a.collateral, p_guarantor: a.guarantor }),
  /** Admin: approve (and pay out) or refuse a loan application. */
  decideLoan: (id: string, approve: boolean, paidFrom: string, reason: string) =>
    approveRpc('decide_loan', id, [STORAGE_KEYS.LOANS, STORAGE_KEYS.TRANSACTIONS, STORAGE_KEYS.CHAT],
      { p_id: id, p_approve: approve, p_paid_from: paidFrom, p_reason: reason }),
  /** Report a message, block or unblock someone in the chat, close a report. */
  async chatSafety(fn: 'report_message' | 'close_report' | 'block_sender' | 'unblock_sender' | 'block_member_chat', args: Record<string, unknown>): Promise<{ success: boolean; msg: string }> {
    if (!active) return { success: false, msg: 'This needs an internet connection.' };
    try {
      await flushAll();
      const { data, error } = await supabase.rpc(fn, args);
      return error ? { success: false, msg: error.code === 'PGRST202' ? 'This is not available yet. Call the office.' : error.message } : { success: true, msg: String(data) };
    } catch { return { success: false, msg: 'No internet. Try again.' }; }
  },
  /** Member: may their name, phone and email be sent to the AI advisor? */
  async setAiChoice(allow: boolean): Promise<{ success: boolean; msg: string }> {
    if (!active) return { success: false, msg: 'This needs an internet connection.' };
    try {
      await flushAll();
      const { error } = await supabase.rpc('set_ai_choice', { p_allow: allow });
      if (error) return { success: false, msg: error.code === 'PGRST202' ? 'This is not available yet. Try again later.' : error.message };
      await pullTable(BY_KEY.get(STORAGE_KEYS.MEMBERS)!, true).catch(() => {});
      announce();
      return { success: true, msg: 'Saved.' };
    } catch { return { success: false, msg: 'No internet. Nothing was changed.' }; }
  },
  approveShareConversion: (id: string) => approveRpc('approve_share_conversion', id, [STORAGE_KEYS.SHARE_CONVERSIONS, STORAGE_KEYS.MEMBERS, STORAGE_KEYS.TRANSACTIONS]),

  async flushSms(): Promise<number> {
    let sent = 0;
    const since = new Date(Date.now() - 7 * 86400000).toISOString();
    for (const m of SaccoFarmStore.getSmsLog().filter(x => x.status !== 'SENT' && x.createdAt >= since).reverse()) {
      if (await sendSms(m)) sent++;
    }
    return sent;
  },

  // ── Mobile money (MTN MoMo / Airtel Money) through the API server ──
  async startMobileMoney(req: { provider: 'MTN' | 'AIRTEL'; phone: string; amount: number; memberId: string; purpose: string; month?: string; otherLabel?: string }): Promise<{ id: string; status: string; message?: string }> {
    if (!active) throw new Error('Mobile money needs an internet connection. Sign in again, or pay and enter the reference manually.');
    const res = await api('/payments/mobile-money/collect', { method: 'POST', body: JSON.stringify(req) }, 30000);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `Payment could not be started (${res.status})`);
    return data;
  },

  async checkMobileMoney(id: string): Promise<{ id: string; status: 'PENDING' | 'SUCCESSFUL' | 'FAILED'; reason?: string; requestId?: string }> {
    const res = await api(`/payments/mobile-money/${encodeURIComponent(id)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `Status check failed (${res.status})`);
    if (data.status === 'SUCCESSFUL') { const cfg = BY_KEY.get(STORAGE_KEYS.PAYMENT_REQUESTS)!; await pullTable(cfg, true).catch(() => {}); }
    return data;
  },
};

async function approveRpc(fn: string, id: string, keys: string[], args: Record<string, unknown> = { p_id: id }): Promise<{ success: boolean; msg: string }> {
  if (!active) return { success: false, msg: 'Approving needs an internet connection.' };
  try {
    await flushAll();
    const { data, error } = await supabase.rpc(fn, args);
    if (error) return { success: false, msg: error.code === 'PGRST202' ? 'Run the latest supabase/schema.sql in Supabase first.' : error.message };
    for (const k of keys) { const cfg = BY_KEY.get(k)!; await pullTable(cfg, true).catch(() => {}); }
    return { success: true, msg: String(data || 'Approved.') };
  } catch { return { success: false, msg: 'No internet. Nothing was approved.' }; }
}

async function api(path: string, init: RequestInit = {}, timeoutMs = 20000): Promise<Response> {
  const t = await accessToken();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}), ...(init.headers || {}) },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function sendSms(m: SmsMessage): Promise<boolean> {
  if (!active || !WRITER_ROLES.includes(role)) return false;
  try {
    const res = await api('/notifications/sms', {
      method: 'POST',
      body: JSON.stringify({ id: m.id, to: m.to, message: m.message, event: m.event, senderId: SaccoFarmStore.getSmsSettings().senderId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.status === 'SENT') {
      SaccoFarmStore.updateSms(m.id, { status: 'SENT', providerRef: data.providerRef, error: undefined });
      return true;
    }
    SaccoFarmStore.updateSms(m.id, { status: 'FAILED', error: data.error || data.message || `HTTP ${res.status}` });
  } catch {
    SaccoFarmStore.updateSms(m.id, { status: 'QUEUED', error: 'Waiting for network' });
  }
  return false;
}

// Every save anywhere in the app (store, portals, sign-up) goes through localStorage.setItem
Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
  rawSetItem.call(this, key, value);
  if (this === window.localStorage) onLocalWrite(key);
};
