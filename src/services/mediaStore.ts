// Chat photos and voice notes stay on the device of the person signed in, so they open without internet.
// Removed when they sign out or someone else signs in.
import { supabase } from './supabase';
import { sealed } from './offlineLogin';
import { getSession } from './api';

const BUCKET = 'chat';
const PREFIX = 'dc-media-';
const KEEP = 300;
const urls = new Map<string, string>();
const loading = new Map<string, Promise<Blob>>();
let generation = 0;

const keyOf = (path: string) => `/__chat/${path}`;
async function store(): Promise<Cache | null> {
  const uid = (getSession() as any)?.id;
  if (!uid || typeof caches === 'undefined') return null;
  try { return await caches.open(PREFIX + uid); } catch { return null; }
}

export async function keepBlob(path: string, blob: Blob): Promise<void> {
  try { await (await store())?.put(keyOf(path), new Response(blob, { headers: { 'Content-Type': blob.type } })); } catch { /* device is full */ }
}

async function blobOf(path: string): Promise<Blob> {
  const hit = await (await store())?.match(keyOf(path));
  if (hit) return hit.blob();
  const busy = loading.get(path);
  if (busy) return busy;
  const started = generation;
  const p = (async () => {
    const { data, error } = await supabase.storage.from(BUCKET).download(path);
    if (error || !data) throw new Error('Not available');
    if (started !== generation) throw new Error('Not available'); // signed out meanwhile
    await keepBlob(path, data);
    return data;
  })().finally(() => loading.delete(path));
  loading.set(path, p);
  return p;
}

export async function localUrl(path: string): Promise<string> {
  const ready = urls.get(path);
  if (ready) return ready;
  const started = generation;
  const blob = await blobOf(path);
  if (started !== generation) throw new Error('Not available');
  const url = urls.get(path) || URL.createObjectURL(blob);
  urls.set(path, url);
  return url;
}

let keeping = false;
/** Downloads the newest photos and voice notes before they are opened. */
export async function keepMedia(paths: string[]): Promise<void> {
  if (keeping || !navigator.onLine) return;
  keeping = true;
  const started = generation;
  try {
    const c = await store();
    if (!c) return;
    const newest = paths.slice(0, KEEP);
    const have = new Set((await c.keys()).map(r => new URL(r.url).pathname));
    for (const path of newest) {
      if (started !== generation || !navigator.onLine) return;
      if (!have.has(new URL(keyOf(path), location.origin).pathname)) await blobOf(path).catch(() => {});
    }
    const wanted = new Set(paths.slice(0, KEEP * 2).map(p => new URL(keyOf(p), location.origin).pathname));
    for (const r of await c.keys()) if (!wanted.has(new URL(r.url).pathname)) await c.delete(r);
  } catch { /* tried again later */ } finally { keeping = false; }
}

/** Removes what is kept here; with a person given, only what belongs to others. */
export function forgetMedia(exceptUid?: string): void {
  generation++;
  urls.forEach(u => URL.revokeObjectURL(u));
  urls.clear();
  loading.clear();
  if (typeof caches === 'undefined') return;
  sealed().then(() => caches.keys()).then(ks => Promise.all(ks.filter(k => k.startsWith(PREFIX) && k !== PREFIX + (exceptUid || (getSession() as any)?.id)).map(k => caches.delete(k)))).catch(() => {});
}
