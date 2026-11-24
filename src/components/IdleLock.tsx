import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { clearSession, getSession } from '../services/api';
import { canUnlock, unlock } from '../services/lock';
import PasswordInput from './PasswordInput';

// Management side (all staff): closed after 3 minutes without touching the PC or phone.
// With internet they are signed out; without it the screen is locked with their password.
const LIMIT = 3 * 60 * 1000;
const KEY = 'dc_last_activity';
const EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll', 'dc_activity'];
const last = () => Number(localStorage.getItem(KEY)) || 0;
const touch = () => { try { localStorage.setItem(KEY, String(Date.now())); } catch { /* ignore */ } };

export default function IdleLock() {
  const navigate = useNavigate();
  const [locked, setLocked] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const isStaff = () => { const s = getSession(); return !!s && s.role !== 'MEMBER'; };
    let written = 0;
    let wasStaff = isStaff();
    const check = () => {
      if (!isStaff()) { setLocked(false); return false; }
      if (!last()) { touch(); return false; }
      if (Date.now() - last() < LIMIT) return false;
      if (navigator.onLine === false) { setLocked(true); return true; }
      localStorage.removeItem(KEY);
      setLocked(false);
      clearSession();
      navigate('/signin', { replace: true });
      return true;
    };
    // the app was left open, the device slept, or it was closed and reopened later
    if (!check() && isStaff()) touch();
    const onActivity = () => {
      const now = Date.now();
      if (now - written < 2000 || !isStaff()) return;
      written = now;
      if (!check()) touch(); // after sleeping, the first touch must not revive the session
    };
    const onAuth = () => {
      const now = isStaff();
      if (now && !wasStaff) touch();              // just signed in
      if (!now) { localStorage.removeItem(KEY); setLocked(false); }
      wasStaff = now;
    };
    EVENTS.forEach(e => window.addEventListener(e, onActivity, { passive: true, capture: true }));
    window.addEventListener('dc_auth_change', onAuth);
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    const t = setInterval(check, 5000);
    return () => {
      EVENTS.forEach(e => window.removeEventListener(e, onActivity, { capture: true } as any));
      window.removeEventListener('dc_auth_change', onAuth);
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', check);
      clearInterval(t);
    };
  }, [navigate]);

  if (!locked) return null;
  const open = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    const ok = await unlock(password);
    setBusy(false); setPassword('');
    if (!ok) return setError('Wrong password.');
    touch();
    setLocked(false);
  };
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-950">
      <form onSubmit={open} className="w-full max-w-xs space-y-4 text-center">
        <img src="/images/logo.jpg" alt="" className="w-14 h-14 rounded-2xl mx-auto object-cover" />
        <p className="text-white font-extrabold">{getSession()?.fullName}</p>
        {canUnlock() ? (
          <>
            <PasswordInput value={password} onChange={(e: any) => setPassword(e.target.value)} autoFocus required placeholder="Password" aria-label="Password"
              className="w-full px-4 py-3 rounded-xl bg-slate-900 border border-slate-700 text-white text-sm focus:outline-none focus:border-emerald-500" />
            {error && <p className="text-rose-400 text-xs font-semibold">{error}</p>}
            <button type="submit" disabled={busy} className="w-full py-3 rounded-xl bg-emerald-600 text-white font-bold text-sm disabled:opacity-60">{busy ? 'Please wait…' : 'Open'}</button>
          </>
        ) : <p className="text-slate-400 text-sm">Connect to the internet and sign in again.</p>}
      </form>
    </div>
  );
}
