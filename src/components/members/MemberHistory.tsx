import React, { useEffect, useState } from 'react';
import { PettyCashTransaction, SaccoFarmStore } from '../../services/saccoFarmStore';

/** A member's transactions. The member and every staff portal show this same list. */
export default function MemberHistory({ memberId, title = 'Transaction History' }: { memberId: string; title?: string }) {
  const [, refresh] = useState(0);
  const [shown, setShown] = useState(50);
  useEffect(() => {
    const r = () => refresh(n => n + 1);
    window.addEventListener('dc_storage_update', r);
    return () => window.removeEventListener('dc_storage_update', r);
  }, []);
  const list = memberId ? SaccoFarmStore.getMemberHistory(memberId) : [];
  return (
    <div className="space-y-2">
      <h4 className="font-extrabold text-slate-900 dark:text-white text-sm">{title}</h4>
      {list.length === 0 && <p className="text-xs text-slate-500">No transactions yet.</p>}
      {list.slice(0, shown).map((t, i) => <HistoryRow key={t.id} t={t} n={i + 1} />)}
      {list.length > shown && <button type="button" onClick={() => setShown(s => s + 50)} className="text-xs font-bold text-emerald-700 dark:text-emerald-400">Show more</button>}
    </div>
  );
}

export function HistoryRow({ t, n }: { t: PettyCashTransaction; n: number }) {
  const sign = SaccoFarmStore.memberSign(t);
  return (
    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs text-left">
      <span className="font-mono text-[11px] text-slate-400">{n}</span>
      <div className="min-w-0 flex-1">
        <p className="font-bold text-slate-900 dark:text-white break-words">{(t.category || t.description || '').replace(/: .*$/, '')}</p>
        {t.description && <p className="text-[11px] text-slate-600 dark:text-slate-400 break-words">{t.description}</p>}
        <p className="text-[11px] text-slate-500 font-mono">{t.date} &middot; {t.reference || t.id}</p>
      </div>
      <span className={`font-mono font-black whitespace-nowrap ${sign > 0 ? 'text-emerald-700 dark:text-emerald-400' : sign < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-700 dark:text-slate-300'}`}>
        {sign > 0 ? '+ ' : sign < 0 ? '- ' : ''}UGX {Number(t.amount || 0).toLocaleString()}
      </span>
    </div>
  );
}
