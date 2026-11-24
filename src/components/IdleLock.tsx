import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { clearSession, getSession } from '../services/api';

// Management side (all staff): signed out after 3 minutes without touching the PC or phone.
const LIMIT = 3 * 60 * 1000;
const KEY = 'dc_last_activity';
const EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll', 'dc_activity'];
const last = () => Number(localStorage.getItem(KEY)) || 0;

export default function IdleLock() {
  const navigate = useNavigate();
  useEffect(() => {
    const isStaff = () => { const s = getSession(); return !!s && s.role !== 'MEMBER'; };
    const touch = () => { try { localStorage.setItem(KEY, String(Date.now())); } catch {} };
    let written = 0;
    let wasStaff = isStaff();
    const check = () => {
      if (!isStaff()) return false;
      if (!last()) { touch(); return false; }
      if (Date.now() - last() < LIMIT) return false;
      localStorage.removeItem(KEY);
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
      if (!now) localStorage.removeItem(KEY);
      wasStaff = now;
    };
    EVENTS.forEach(e => window.addEventListener(e, onActivity, { passive: true, capture: true }));
    window.addEventListener('dc_auth_change', onAuth);
    document.addEventListener('visibilitychange', check);
    const t = setInterval(check, 5000);
    return () => {
      EVENTS.forEach(e => window.removeEventListener(e, onActivity, { capture: true } as any));
      window.removeEventListener('dc_auth_change', onAuth);
      document.removeEventListener('visibilitychange', check);
      clearInterval(t);
    };
  }, [navigate]);
  return null;
}
