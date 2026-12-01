import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../services/supabase';
import { clearSession } from '../../services/api';

/** A member deletes their own account (Google Play and the App Store require this in the app). */
export default function DeleteAccount() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const remove = async () => {
    if (typed.trim().toUpperCase() !== 'DELETE' || busy) return;
    if (navigator.onLine === false) return setError('Connect to the internet first.');
    setBusy(true); setError('');
    const { error: e } = await supabase.rpc('delete_my_account', { p_reason: reason.trim() });
    if (e) { setBusy(false); return setError(e.code === 'PGRST202' ? 'This is not available yet. Contact the SACCO office.' : e.message); }
    await supabase.auth.signOut().catch(() => {});
    clearSession();
    window.alert('Your account is deleted.');
    navigate('/signin', { replace: true });
  };

  const input = 'w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-rose-500';
  return (
    <div className="max-w-2xl my-6 rounded-2xl border border-rose-500/30 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-extrabold text-slate-900 dark:text-white text-sm">Delete my account</h4>
        {!open && <button type="button" onClick={() => setOpen(true)} className="px-3 py-1.5 rounded-xl border border-rose-500/40 text-rose-600 font-bold text-xs">Delete</button>}
      </div>
      <p className="text-xs"><a href="https://diasporaconnectt.com/privacy.html" target="_blank" rel="noopener noreferrer" className="font-bold text-emerald-700 dark:text-emerald-400 hover:underline">Privacy policy</a></p>
      {open && (
        <div className="space-y-3 text-xs text-slate-600 dark:text-slate-300">
          <p>Your login, photo and next of kin are deleted now, and you are signed out. Your savings, shares, loans and payments stay in the SACCO's records, as the law requires; the Admin is told and contacts you about your money.</p>
          <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="Why are you leaving? (optional)" className={input} />
          <input value={typed} onChange={e => setTyped(e.target.value)} placeholder="Type DELETE" aria-label="Type DELETE to confirm" className={input} />
          {error && <p className="font-semibold text-rose-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={() => { setOpen(false); setTyped(''); setError(''); }} className="px-4 py-2 rounded-xl font-bold text-slate-500">Cancel</button>
            <button type="button" disabled={busy || typed.trim().toUpperCase() !== 'DELETE'} onClick={remove} className="px-4 py-2 rounded-xl font-bold text-white bg-rose-600 disabled:opacity-50">{busy ? 'Deleting…' : 'Delete my account'}</button>
          </div>
        </div>
      )}
    </div>
  );
}
