import React, { useEffect, useRef, useState } from 'react';
import { BellRing, MessageSquare, X } from 'lucide-react';
import { SaccoFarmStore, ChatMessage } from '../../services/saccoFarmStore';
import { isNativeApp } from '../../services/native';
import { chatPreview, isUnread, openThread } from './ChatPanel';

const ASKED_KEY = 'dc_chat_alerts_asked';
const canNotify = () => !isNativeApp && typeof window !== 'undefined' && 'Notification' in window;

// ── Sound: a loud three-note chime, played twice. Browsers allow sound only after the person
// has touched the page once, so the sound is made ready on the first tap or key press.
let audio: AudioContext | null = null;
const readyAudio = () => {
  try {
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    if (!audio) audio = new AC();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  } catch { /* no sound on this device */ }
};
function chime() {
  try {
    readyAudio();
    const ctx = audio;
    if (!ctx) return;
    const t0 = ctx.currentTime + 0.05;
    [0, 0.9].forEach(round => [880, 1175, 1568].forEach((f, i) => {
      const t = t0 + round + i * 0.16;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.9, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.5);
    }));
  } catch { /* no sound on this device */ }
}

const buzz = () => { try { navigator.vibrate?.([400, 150, 400, 150, 400]); } catch { /* no vibration */ } };

/** A phone or computer notification, for when the page is in the background. */
async function systemNotice(title: string, body: string, url: string, onOpen: () => void) {
  if (!canNotify() || Notification.permission !== 'granted') return;
  const options: any = { body, tag: 'dc-chat', renotify: true, requireInteraction: true, icon: '/images/logo.jpg', badge: '/favicon.ico', vibrate: [400, 150, 400, 150, 400], data: { url } };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) { await reg.showNotification(title, options); return; }
  } catch { /* use the plain notification below */ }
  try {
    const n = new Notification(title, options);
    n.onclick = () => { window.focus(); onOpen(); n.close(); };
  } catch { /* not allowed here */ }
}

type Alert = { count: number; last: ChatMessage };

/**
 * A new chat message is hard to miss: a chime, vibration, a banner that stays until it is opened or closed,
 * a blinking page title, and a phone/computer notification when the page is in the background.
 * memberId given = the member's side; otherwise the SACCO office (Admin).
 */
export default function ChatAlert({ memberId, onOpen }: { memberId?: string; onOpen: (memberId: string) => void }) {
  const side: 'MEMBER' | 'STAFF' = memberId ? 'MEMBER' : 'STAFF';
  const mine = (m: ChatMessage) => (side === 'MEMBER' ? m.memberId === memberId : true) && isUnread(m, side);
  const seen = useRef<Set<string> | null>(null);
  const [alert, setAlert] = useState<Alert | null>(null);
  const [ask, setAsk] = useState(false);
  const openRef = useRef(onOpen);
  openRef.current = onOpen;

  const nameOf = (id: string) => SaccoFarmStore.getMembers().find(m => m.memberId === id)?.name || id;
  const titleOf = (m: ChatMessage) => side === 'MEMBER' ? 'New message from Diaspora Connect' : `New message from ${m.senderName || nameOf(m.memberId)}`;
  const urlOf = (m: ChatMessage) => side === 'MEMBER' ? '/member?tab=chat' : `/admin?tab=chat&chat=${encodeURIComponent(m.memberId)}`;

  const open = (id?: string) => { setAlert(null); openRef.current(id || ''); };

  // the sound is made ready on the first touch
  useEffect(() => {
    window.addEventListener('pointerdown', readyAudio, { once: true });
    window.addEventListener('keydown', readyAudio, { once: true });
    return () => { window.removeEventListener('pointerdown', readyAudio); window.removeEventListener('keydown', readyAudio); };
  }, []);

  // watch for new messages
  useEffect(() => {
    if (side === 'MEMBER' && (!memberId || memberId === '-')) return;
    const since = new Date(Date.now() - 5 * 60000).toISOString();
    const check = (first: boolean) => {
      const list = SaccoFarmStore.getChat();
      if (!seen.current) {
        // when the page opens: no sound for older messages, only a quiet banner if some are unread
        seen.current = new Set(list.map(m => m.id));
        const unread = list.filter(mine).sort((a, b) => b.at.localeCompare(a.at));
        if (first && unread.length) setAlert({ count: unread.length, last: unread[0] });
        return;
      }
      const fresh = list.filter(m => !seen.current!.has(m.id));
      fresh.forEach(m => seen.current!.add(m.id));
      const unread = fresh.filter(mine).sort((a, b) => b.at.localeCompare(a.at));
      // older messages that only now arrived on this device (first sign-in): a quiet banner, no sound
      const incoming = unread.filter(m => m.at > since);
      if (!incoming.length) {
        if (unread.length) setAlert(a => a || { count: unread.length, last: unread[0] });
        return;
      }
      const last = incoming[0];
      const watching = !document.hidden && openThread === `${side}:${last.memberId}`;
      chime();
      if (watching) return; // already on screen: the chime is enough
      buzz();
      setAlert(a => ({ count: (a?.count || 0) + incoming.length, last }));
      if (document.hidden || !document.hasFocus()) systemNotice(titleOf(last), chatPreview(last), urlOf(last), () => open(side === 'STAFF' ? last.memberId : undefined));
    };
    check(true);
    const r = () => check(false);
    window.addEventListener('dc_storage_update', r);
    return () => window.removeEventListener('dc_storage_update', r);
  }, [memberId]);

  // once read in the chat, the banner goes away
  useEffect(() => {
    const r = () => setAlert(a => (a && !SaccoFarmStore.getChat().some(mine) ? null : a));
    window.addEventListener('dc_chat_read', r);
    return () => window.removeEventListener('dc_chat_read', r);
  }, [memberId]);

  // a tap on the phone/computer notification opens the chat
  useEffect(() => {
    const r = (e: MessageEvent) => { if (e.data?.type === 'dc-open-chat') open(side === 'STAFF' ? e.data.memberId : undefined); };
    navigator.serviceWorker?.addEventListener('message', r);
    return () => navigator.serviceWorker?.removeEventListener('message', r);
  }, []);

  // the page title blinks while a message waits and the page is in the background
  useEffect(() => {
    if (!alert) return;
    const original = document.title;
    let on = false;
    const timer = setInterval(() => {
      on = document.hidden && !on;
      document.title = on ? `(${alert.count}) New message` : original;
    }, 1000);
    // remind once more after a minute if it is still not opened
    const again = setTimeout(() => { chime(); buzz(); }, 60000);
    return () => { clearInterval(timer); clearTimeout(again); document.title = original; };
  }, [alert?.count, alert?.last.id]);

  // offer phone/computer notifications once
  useEffect(() => {
    if (!canNotify() || Notification.permission !== 'default') return;
    try { if (localStorage.getItem(ASKED_KEY)) return; } catch { /* ask */ }
    setAsk(true);
  }, []);
  const answerAsk = (allow: boolean) => {
    setAsk(false);
    try { localStorage.setItem(ASKED_KEY, '1'); } catch { /* fine */ }
    if (allow) { readyAudio(); Notification.requestPermission().catch(() => {}); }
  };

  if (!alert && !ask) return null;
  return (
    <div className="fixed top-3 inset-x-0 z-[100] flex flex-col items-center gap-2 px-4 pointer-events-none">
      {alert && (
        <div role="alert" className="pointer-events-auto w-full max-w-md rounded-2xl bg-emerald-600 text-white shadow-2xl ring-4 ring-emerald-400/50 p-4 flex items-start gap-3 animate-fade-in">
          <span className="relative shrink-0 mt-0.5">
            <MessageSquare className="w-7 h-7" />
            <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-amber-300 animate-ping" />
          </span>
          <button type="button" onClick={() => open(side === 'STAFF' ? alert.last.memberId : undefined)} className="flex-1 min-w-0 text-left">
            <span className="block font-extrabold text-base">
              {alert.count > 1 ? `${alert.count} new messages` : titleOf(alert.last)}
            </span>
            {alert.count > 1 && side === 'STAFF' && <span className="block text-xs font-bold opacity-90">Last from {alert.last.senderName || nameOf(alert.last.memberId)}</span>}
            <span className="block text-sm opacity-95 truncate">{chatPreview(alert.last)}</span>
            <span className="inline-block mt-2 px-3 py-1 rounded-full bg-white text-emerald-700 text-xs font-extrabold">Open chat</span>
          </button>
          <button type="button" onClick={() => setAlert(null)} aria-label="Close" className="shrink-0 p-1 rounded-full hover:bg-white/20"><X className="w-5 h-5" /></button>
        </div>
      )}
      {ask && !alert && (
        <div className="pointer-events-auto w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl p-4 flex items-start gap-3 text-slate-800 dark:text-slate-100">
          <BellRing className="w-6 h-6 text-emerald-600 shrink-0" />
          <div className="flex-1 text-sm">
            <p className="font-bold">Get an alert on this device when a chat message comes, even when this page is in the background?</p>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => answerAsk(true)} className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold">Turn on</button>
              <button type="button" onClick={() => answerAsk(false)} className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold">Not now</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
