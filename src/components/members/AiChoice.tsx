import React, { useState } from 'react';
import { database } from '../../services/database';
import { SaccoMember } from '../../services/saccoFarmStore';

/** The member decides if their name, phone and email may be sent to the AI (Google Gemini). Nothing is sent until they allow it. */
export default function AiChoice({ member, onNotify }: { member: SaccoMember; onNotify: (msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choose = async (allow: boolean) => {
    if (busy) return;
    setBusy(true); setError('');
    const res = await database.setAiChoice(allow);
    setBusy(false);
    if (!res.success) return setError(res.msg);
    onNotify(allow ? 'Allowed.' : 'Not allowed.');
  };
  const now = member.aiAllowed;
  return (
    <div className="max-w-2xl rounded-2xl border border-emerald-500/40 bg-white dark:bg-slate-900 p-4 space-y-3 text-xs text-slate-600 dark:text-slate-300">
      <h4 className="font-extrabold text-slate-900 dark:text-white text-sm">AI advisor</h4>
      <p>The Admin uses an AI advisor made with Google Gemini. May your name, phone and email be sent to Google with your SACCO records, so it can answer the Admin?</p>
      <p>If you do not allow it, Google gets only your member number with the figures. You can change this in Settings. <a href="https://diasporaconnectt.com/privacy.html" target="_blank" rel="noopener noreferrer" className="font-bold text-emerald-700 dark:text-emerald-400 hover:underline">Privacy policy</a></p>
      {error && <p className="font-semibold text-rose-600">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {now !== false && <button type="button" disabled={busy} onClick={() => choose(false)} className="px-4 py-2 rounded-xl font-bold border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 disabled:opacity-60">Don't allow</button>}
        {now !== true && <button type="button" disabled={busy} onClick={() => choose(true)} className="px-4 py-2 rounded-xl font-bold text-white bg-emerald-600 disabled:opacity-60">Allow</button>}
        {now !== undefined && <span className="font-bold text-slate-900 dark:text-white">Now: {now ? 'allowed' : 'not allowed'}</span>}
      </div>
    </div>
  );
}
