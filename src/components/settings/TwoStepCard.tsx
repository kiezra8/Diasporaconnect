import React, { useEffect, useState } from 'react';
import { api } from '../../services/api';

/** A member turns the authenticator app on or off for their own login. Staff always have it. */
export default function TwoStepCard() {
  const [on, setOn] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<{ factorId: string; qrCode: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [turningOff, setTurningOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { api.twoStepOn().then(setOn).catch(() => setOn(null)); }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e: any) { setError(e?.message || 'Try again.'); }
    setBusy(false);
  };
  const start = () => run(async () => { setCode(''); setSetup(await api.startMfaEnrollment()); });
  const cancel = () => { setSetup(null); setTurningOff(false); setCode(''); setError(''); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => {
      if (setup) { await api.confirmTwoStep(setup.factorId, code); setOn(true); } else { await api.turnOffTwoStep(code); setOn(false); }
      cancel();
    });
  };

  const btn = 'px-4 py-2 rounded-xl text-xs font-bold disabled:opacity-50';
  if (on === null) return null;
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-sm space-y-4 max-w-2xl">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="font-extrabold text-slate-900 dark:text-white">Two-step login</h3>
          <p className="text-xs text-slate-500">{on ? 'On. Your authenticator code is asked at every sign-in.' : 'Add a code from an authenticator app.'}</p>
        </div>
        {!setup && !turningOff && (on
          ? <button type="button" onClick={() => setTurningOff(true)} className={`${btn} border border-rose-400 text-rose-600`}>Turn off</button>
          : <button type="button" disabled={busy} onClick={start} className={`${btn} bg-emerald-600 text-white`}>Turn on</button>)}
      </div>
      {(setup || turningOff) && (
        <form onSubmit={submit} className="space-y-3 text-xs">
          {setup && (
            <>
              <p className="text-slate-600 dark:text-slate-300">Scan with Google Authenticator or any authenticator app.</p>
              <img src={setup.qrCode} alt="QR code" className="w-44 h-44 bg-white p-2 rounded-xl border border-slate-200" />
              <p className="font-mono break-all text-slate-600 dark:text-slate-300">{setup.secret}</p>
            </>
          )}
          <input value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="6-digit code"
            className="w-40 text-center tracking-[0.3em] bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm font-mono font-bold text-slate-900 dark:text-white" />
          <div className="flex gap-2">
            <button type="submit" disabled={busy || code.length !== 6} className={`${btn} bg-emerald-600 text-white`}>{setup ? 'Turn on' : 'Turn off'}</button>
            <button type="button" onClick={cancel} className={`${btn} text-slate-500`}>Cancel</button>
          </div>
        </form>
      )}
      {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
    </div>
  );
}
